import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config/index.js';
import { getLogger } from './logger.service.js';

const logger = getLogger();

const cwd = process.cwd();

/**
 * Where uploads live when the **local** backend is in use.
 *
 * The local disk is the default because it is free: a container's volume, a
 * VM's disk, a NAS. No bucket, no account, no bill. The S3-compatible
 * backend exists for the deployments that need the bytes to outlive one
 * machine (or to be served from a CDN) — and it can be a **self-hosted
 * MinIO**, which is also free, or Cloudflare R2's free tier.
 */
export const UPLOADS_DIR = process.env.UPLOADS_DIR
    ? path.resolve(process.env.UPLOADS_DIR)
    : cwd.endsWith('backend')
      ? path.resolve(cwd, 'uploads')
      : path.resolve(cwd, 'backend', 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

/** A stored object: its bytes and the type they were stored with. */
export interface StoredObject {
    buffer: Buffer;
    contentType: string;
}

/**
 * Where uploaded media is kept.
 *
 * The interface is deliberately small — put a key, get a key — because the
 * two backends that matter (a directory and an S3 bucket) have nothing else
 * in common. Everything above it (validation, naming, authorisation) is
 * backend-independent.
 */
export interface MediaStorage {
    /** The backend's name, for logs and for `/api/health`. */
    readonly backend: string;
    /** Store the bytes under `key`. */
    save(key: string, buffer: Buffer, contentType: string): Promise<void>;
    /** Read the bytes, or `null` when there is no such object. */
    read(key: string): Promise<StoredObject | null>;
    open?(key: string, range?: string, head?: boolean): Promise<Response>;
    /** Is there an object under this key? */
    exists(key: string): Promise<boolean>;
    /**
     * The on-disk path of the object, when there is one.
     *
     * The local backend has one, and the server hands it to `res.sendFile`,
     * which streams the file (and supports range requests). The S3 backend
     * has none and streams through open().
     */
    localPath?(key: string): string | null;
}

/** The free default: a directory on the server's own disk. */
export class LocalMediaStorage implements MediaStorage {
    readonly backend = 'local';

    constructor(private readonly directory: string = UPLOADS_DIR) {}

    async save(key: string, buffer: Buffer, _contentType: string): Promise<void> {
        if (!fs.existsSync(this.directory)) {
            fs.mkdirSync(this.directory, { recursive: true });
        }
        fs.writeFileSync(path.join(this.directory, key), buffer);
    }

    async read(key: string): Promise<StoredObject | null> {
        const filePath = path.join(this.directory, key);
        if (!fs.existsSync(filePath)) return null;
        return { buffer: fs.readFileSync(filePath), contentType: '' };
    }

    async exists(key: string): Promise<boolean> {
        return fs.existsSync(path.join(this.directory, key));
    }

    localPath(key: string): string | null {
        return path.join(this.directory, key);
    }
}

export interface S3Options {
    multipart?: boolean;
    /** The endpoint, e.g. `https://s3.example.com` or an R2 endpoint. */
    endpoint: string;
    bucket: string;
    /** `auto` for Cloudflare R2, the real region elsewhere. */
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    /** Path-style (`endpoint/bucket/key`) is the default: it works everywhere. */
    forcePathStyle: boolean;
}

/**
 * A minimal S3 client (SigV4, `PUT` / `GET` / `HEAD`).
 *
 * It exists so the deployment can point at **any** S3-compatible endpoint
 * without a paid SDK and without a paid account: a self-hosted MinIO (free,
 * and it runs on the same host as the app) or Cloudflare R2's free tier.
 *
 * Only three operations are implemented, because only three are needed: put
 * an object, get an object, and ask whether it is there. Everything else
 * (multipart uploads, lifecycle rules, ACLs) is not this server's business.
 */
export class S3MediaStorage implements MediaStorage {
    readonly backend = 's3';

    constructor(private readonly options: S3Options) {}

    async open(key: string, range?: string, head = false) {
        // Ignore malformed and multipart ranges. Never sign an arbitrary header.
        const single = !head && range && /^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range)
            ? range : undefined;
        return this.request(head ? 'HEAD' : 'GET', key, undefined, undefined, single);
    }

    async save(key: string, buffer: Buffer, contentType: string): Promise<void> {
        const size = 8 * 1024 * 1024;
        if (!this.options.multipart || buffer.length <= size) {
            await this.request('PUT', key, buffer, contentType);
            return;
        }
        const start = await this.request('POST', key, undefined, contentType, undefined, 'uploads=');
        const id = (await start.text()).match(/<UploadId>([^<&]+)<\/UploadId>/)?.[1];
        if (!id) throw Error('Missing multipart upload ID');
        const query = 'uploadId=' + encodeURIComponent(id).replace(/[!'()*]/g, c =>
            '%' + c.charCodeAt(0).toString(16).toUpperCase());
        try {
            const parts: string[] = [];
            for (let i = 0; i < buffer.length; i += size) {
                const number = parts.length + 1;
                const response = await this.request('PUT', key, buffer.subarray(i, i + size),
                    undefined, undefined, 'partNumber=' + number + '&' + query);
                const tag = response.headers.get('etag');
                if (!tag || /[<>&]/.test(tag)) throw Error('Invalid multipart ETag');
                parts.push('<Part><PartNumber>' + number + '</PartNumber><ETag>' + tag + '</ETag></Part>');
            }
            const manifest = Buffer.from('<CompleteMultipartUpload>' + parts.join('') + '</CompleteMultipartUpload>');
            const done = await this.request('POST', key, manifest, 'application/xml', undefined, query);
            // Completion can return HTTP 200 with an error document.
            const xml = await done.text();
            if (!/<CompleteMultipartUploadResult[\s>]/.test(xml) || !xml.includes('</CompleteMultipartUploadResult>') ||
                /<Error[\s>]/.test(xml)) throw Error('Multipart completion failed');
        } catch (error) {
            await this.request('DELETE', key, undefined, undefined, undefined, query)
                .catch(() => console.warn('Multipart abort failed. Check the bucket cleanup policy.'));
            throw error;
        }
    }

    async read(key: string): Promise<StoredObject | null> {
        const response = await this.request('GET', key);
        if (response.status === 404) return null;
        if (!response.ok) {
            throw new Error(`The object store refused the read: ${response.status} ${await response.text()}`);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        return { buffer: bytes, contentType: response.headers.get('content-type') ?? '' };
    }

    async exists(key: string): Promise<boolean> {
        const response = await this.request('HEAD', key);
        return response.ok;
    }

    /**
     * The signed request.
     *
     * AWS Signature Version 4, as every S3-compatible endpoint speaks it:
     * a canonical request is hashed, the hash is signed with a key derived
     * from the secret, and the signature travels in the `Authorization`
     * header.
     */
    private async request(
        method: 'PUT' | 'GET' | 'HEAD' | 'POST' | 'DELETE',
        key: string,
        body?: Buffer,
        contentType?: string,
        range?: string,
        query = ''
    ): Promise<Response> {
        const payload = body ?? Buffer.alloc(0);
        const payloadHash = crypto.createHash('sha256').update(payload).digest('hex');

        const endpoint = new URL(this.options.endpoint);
        const encodedKey = key.split('/').map(encodeURIComponent).join('/');
        const host = this.options.forcePathStyle
            ? endpoint.host
            : `${this.options.bucket}.${endpoint.host}`;

        const canonicalUri = this.options.forcePathStyle
            ? `${endpoint.pathname.replace(/\/$/, '')}/${encodeURIComponent(this.options.bucket)}/${encodedKey}`
            : `${endpoint.pathname.replace(/\/$/, '')}/${encodedKey}`;

        const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
        const dateStamp = amzDate.slice(0, 8);
        const region = this.options.region || 'us-east-1';

        const canonicalHeaders: Record<string, string> = {
            host,
            'x-amz-content-sha256': payloadHash,
            'x-amz-date': amzDate,
        };
        if (contentType) canonicalHeaders['content-type'] = contentType;
        if (range) canonicalHeaders.range = range;

        const signedHeaderNames = Object.keys(canonicalHeaders).sort();
        const canonicalHeaderBlock = signedHeaderNames
            .map((name) => `${name}:${canonicalHeaders[name]}\n`)
            .join('');
        const signedHeaders = signedHeaderNames.join(';');

        const canonicalRequest = [
            method,
            canonicalUri,
            query,
            canonicalHeaderBlock,
            signedHeaders,
            payloadHash,
        ].join('\n');

        const scope = `${dateStamp}/${region}/s3/aws4_request`;
        const stringToSign = [
            'AWS4-HMAC-SHA256',
            amzDate,
            scope,
            crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
        ].join('\n');

        const hmac = (key: Buffer | string, data: string): Buffer =>
            crypto.createHmac('sha256', key).update(data, 'utf8').digest();

        const signingKey = hmac(
            hmac(
                hmac(
                    hmac(`AWS4${this.options.secretAccessKey}`, dateStamp),
                    region
                ),
                's3'
            ),
            'aws4_request'
        );

        const signature = crypto
            .createHmac('sha256', signingKey)
            .update(stringToSign, 'utf8')
            .digest('hex');

        const headers: Record<string, string> = {
            ...canonicalHeaders,
            Authorization:
                `AWS4-HMAC-SHA256 Credential=${this.options.accessKeyId}/${scope}, ` +
                `SignedHeaders=${signedHeaders}, Signature=${signature}`,
        };
        if (contentType) headers['content-type'] = contentType;

        const url = `${this.options.forcePathStyle ? endpoint.origin : `https://${host}`}${canonicalUri}`;

        const response = await fetch(query ? url + '?' + query : url, {
            method,
            headers,
            body: method === 'PUT' || method === 'POST' ? payload : undefined,
            redirect: 'error',
        });

        const missingRead = (method === 'GET' || method === 'HEAD') && response.status === 404;
        if (!response.ok && !missingRead && !(range && response.status === 416)) {
            const detail = await response.text().catch(() => '');
            throw new Error(
                `The object store refused the ${method}: ${response.status} ${detail}`.trim()
            );
        }

        return response;
    }
}

let storage: MediaStorage | null = null;

/**
 * The configured storage backend.
 *
 * `MEDIA_BACKEND=local` (the default) keeps the bytes on the server's own
 * disk. `MEDIA_BACKEND=s3` uses any S3-compatible endpoint — a self-hosted
 * MinIO or Cloudflare R2's free tier — and needs the endpoint, the bucket
 * and the credentials.
 */
export function getMediaStorage(): MediaStorage {
    if (storage) return storage;

    const backend = (config.mediaBackend || 'local').toLowerCase();

    if (backend === 'local' || backend === 'disk') {
        storage = new LocalMediaStorage();
        return storage;
    }

    if (backend === 's3') {
        const { mediaS3Endpoint, mediaS3Bucket, mediaS3Region, mediaS3AccessKeyId, mediaS3SecretAccessKey } =
            config;
        if (!mediaS3Endpoint || !mediaS3Bucket || !mediaS3AccessKeyId || !mediaS3SecretAccessKey) {
            throw new Error(
                'MEDIA_BACKEND=s3 needs MEDIA_S3_ENDPOINT, MEDIA_S3_BUCKET, MEDIA_S3_ACCESS_KEY_ID and MEDIA_S3_SECRET_ACCESS_KEY. ' +
                'Any S3-compatible endpoint works — a self-hosted MinIO or Cloudflare R2 (both free).'
            );
        }
        storage = new S3MediaStorage({
            endpoint: mediaS3Endpoint,
            bucket: mediaS3Bucket,
            region: mediaS3Region || 'auto',
            accessKeyId: mediaS3AccessKeyId,
            secretAccessKey: mediaS3SecretAccessKey,
            forcePathStyle: config.mediaS3ForcePathStyle !== false,
            multipart: process.env.TWINE_S3_MULTIPART === '1',
        });
        logger.info({ backend: 's3', bucket: mediaS3Bucket }, 'Media storage: S3-compatible endpoint');
        return storage;
    }

    throw new Error(`Unknown MEDIA_BACKEND: ${backend}. Supported: local (free, default), s3 (MinIO / R2)`);
}

/** Drop the cached backend (the test suite switches between them). */
export function resetMediaStorage(): void {
    storage = null;
}
