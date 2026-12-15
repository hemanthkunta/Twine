/**
 * A voice note has to be able to reach the server.
 *
 * The browser records `audio/webm` and the phone records `audio/mp4` (the
 * `.m4a` container Expo's recorder writes). The server's allow-list knew the
 * browser's type and **not** the phone's, so every voice note the phone sent
 * was refused with *"File type not allowed: audio/mp4"* — the defect only a
 * real device could find, because the browser never sent that type.
 *
 * These checks drive the real route over HTTP with a byte-accurate `.m4a`:
 *
 *  - the phone's own MIME type is accepted and stored,
 *  - the stored file carries the `.m4a` extension (a `.bin` would not play),
 *  - the other MPEG-4 audio spelling (`audio/x-m4a`) is accepted too,
 *  - a file that only *claims* to be MPEG-4 audio is still refused — the
 *    signature check is not opened up along with the allow-list,
 *  - a type nobody produces (`audio/aac` raw) is still refused.
 *
 * Run: npm run test:media
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-media-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.TWINE_PARTS_DIR = path.join(directory, 'parts');
const { createHash } = await import('node:crypto');
const accountHash = createHash('sha256').update('usr_alice_001').digest('hex');
const checkpoint = { digest: 'a'.repeat(64), length: 2097160 };
fs.mkdirSync(process.env.TWINE_PARTS_DIR);
const torn = path.join(process.env.TWINE_PARTS_DIR, accountHash + '-' + checkpoint.digest + '-' + checkpoint.length + '.part');
fs.writeFileSync(torn, 'A'.repeat(2097155));
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');
const { MediaService } = await import('../services/media.service.js');
const { privateMediaUrl } = await import('../services/mediaCdn.js');

initDatabase();

const app = express();
app.use(express.json({ limit: '8mb' }));
app.use('/api', router);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;

let checks = 0;
function check(name: string, value: unknown): void {
    assert.ok(value, name);
    checks++;
    console.log(`PASS ${name}`);
}

/**
 * A real MPEG-4 audio file: an ISO base-media box list.
 *
 * The first box is `ftyp` (size, then the type, then the brand), the second
 * is `mdat` with a little payload — the shape Android's recorder writes.
 */
function m4aBytes(payload = 'voice-note-bytes'): Buffer {
    const brand = Buffer.from('M4A ', 'ascii');
    const ftypBody = Buffer.concat([brand, Buffer.from([0, 0, 0, 0]), Buffer.from('isom', 'ascii')]);
    const ftyp = Buffer.concat([Buffer.from([0, 0, 0, ftypBody.length + 8]), Buffer.from('ftyp', 'ascii'), ftypBody]);
    const data = Buffer.from(payload, 'ascii');
    const mdat = Buffer.concat([
        Buffer.from([0, 0, 0, data.length + 8]),
        Buffer.from('mdat', 'ascii'),
        data,
    ]);
    return Buffer.concat([ftyp, mdat]);
}

async function call(url: string, token?: string, body?: unknown, method = body ? 'POST' : 'GET') {
    const response = await fetch(base + url, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    return {
        status: response.status,
        body: (await response.json().catch(() => null)) as any,
    };
}

try {
    const login = await call('/auth/demo-login', undefined, { userId: 'usr_alice_001' });
    const token = login.body.accessToken ?? login.body.token;
    assert.ok(token, 'demo login returns a token');
    check('recovers the last complete chunk after a torn write',
        (await call('/media/part', token, checkpoint)).body.offset === 2097152 && fs.statSync(torn).size === 2097152);
    await call('/media/part', token, { ...checkpoint, cancel: true });
    check('cancelling removes the partial file', !fs.existsSync(torn));
    check('checksum mismatch never publishes media',
        (await call('/media/part', token, { digest: checkpoint.digest, length:4, offset:0, data:'AAAA' })).status === 400);
    check('no CDN by default', privateMediaUrl('example.png', {}) === null);
    const { generateKeyPairSync } = await import('node:crypto');
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const cdn = {
        MEDIA_CLOUDFRONT_DOMAIN: 'example.cloudfront.net',
        MEDIA_CLOUDFRONT_KEY_ID: 'TEST',
        MEDIA_CLOUDFRONT_PRIVATE_KEY: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    };
    const now = Date.now();
    const signed = new URL(privateMediaUrl('example.png', cdn, now)!);
    check('CDN uses the configured object path', signed.origin === 'https://example.cloudfront.net' && signed.pathname === '/example.png');
    check('CDN issues a short-lived URL', !!signed.searchParams.get('Signature') &&
        Math.abs(Number(signed.searchParams.get('Expires')) * 1000 - now - 60000) <= 1000);

    const body64 = m4aBytes('x'.repeat(1600000)).toString('base64');
    const mov = Buffer.from('0000001466747970717420200000000071742020000000086d646174','hex');
    const videoNote = (bytes:Buffer) => call('/media/upload',token,{
        base64Data:bytes.toString('base64'),fileName:'note.mov',mimeType:'video/quicktime',
    });
    check('QuickTime video notes keep their extension', (await videoNote(mov)).body.media?.url.endsWith('.mov'));
    check('QuickTime rejects a disguised document', !(await videoNote(Buffer.from('unrelated text'))).body.media);
    const digest = (await import('node:crypto')).createHash('sha256').update(body64).digest('hex');
    const info = { digest, length: body64.length, fileName: 'large.m4a', mimeType: 'audio/mp4' };
    const split = 2 * 1024 * 1024;
    const first = { ...info, offset: 0, data: body64.slice(0, split) };
    check('reject padding before the last chunk', (await call('/media/part', token, {
        ...first, data: first.data.slice(0,-1) + '=',
    })).status === 400);
    check('part saved', (await call('/media/part', token, first)).body.offset === split);
    const other = { ...info, digest:'e'.repeat(64) };
    check('another file reports its own empty checkpoint', (await call('/media/part', token, other)).body.offset === 0);
    check('another device probing does not erase the transfer', (await call('/media/part', token, info)).body.offset === split);
    check('invalid replacement refused', (await call('/media/part', token, {...other, offset:0, data:'AAAA'})).status === 400);
    check('invalid replacement preserves the transfer', (await call('/media/part', token, info)).body.offset === split);
    check('duplicate cannot append twice', (await call('/media/part', token, first)).status === 400);
    check('resume starts after first part', (await call('/media/part', token, info)).body.offset === split);
    const last = { ...info, offset: split, data: body64.slice(split) };
    const service = (await import('../services/media.service.js')).MediaService;
    const save = service.saveBase64Media;
    try {
        service.saveBase64Media = async () => { throw Error('Storage temporarily offline'); };
        check('failed storage does not acknowledge completion', (await call('/media/part', token, last)).status === 400);
    } finally {
        service.saveBase64Media = save;
    }
    check('storage retry preserves earlier chunks', (await call('/media/part', token, info)).body.offset === split);
    const completed = await call('/media/part', token, last);
    check('reassembled upload validated', completed.body.media?.fileSize === Buffer.from(body64, 'base64').length);
    check('completed upload cleared', (await call('/media/part', token, info)).body.offset === 0);
    const { S3MediaStorage } = await import('../services/media-storage.service.js');
    const fake = express();
    let signedRange = false;
    fake.get('/bucket/movie.mp4', (req,res) => {
        signedRange = !!req.headers.authorization?.includes('host;range;x-amz-content-sha256');
        if (req.headers.range === 'bytes=10-') return res.status(416).set('Content-Range','bytes */6').end();
        if (req.headers.range === 'bytes=1-3') return res.status(206).set('Content-Range','bytes 1-3/6').send('bcd');
        res.send('abcdef');
    });
    const sizes: number[] = [];
    let aborted = 0, failCompletion = false, ordered = false;
    fake.all('/bucket/large.bin', express.raw({type:()=>true,limit:'9mb'}), (req,res) => {
        if (!req.headers.authorization) return res.sendStatus(403);
        if (req.method === 'POST' && req.query.uploads === '') return res.send('<UploadId>a+/=</UploadId>');
        if (req.query.uploadId !== 'a+/=') return res.sendStatus(400);
        if (req.method === 'DELETE') {
            aborted++;
            return res.sendStatus(204);
        }
        if (req.method === 'PUT') {
            sizes.push(req.body.length);
            return res.set('ETag','"part' + req.query.partNumber + '"').end();
        }
        ordered = /<ETag>"part1"<\/ETag>.*<ETag>"part2"<\/ETag>/.test(req.body.toString());
        return res.send(failCompletion ? '<Error>Unavailable</Error>' :
            '<CompleteMultipartUploadResult><ETag>"ok"</ETag></CompleteMultipartUploadResult>');
    });
    const storeServer = fake.listen(0,'127.0.0.1');
    await new Promise<void>(resolve => storeServer.once('listening',resolve));
    try {
        const store = new S3MediaStorage({endpoint:'http://127.0.0.1:'+(storeServer.address() as any).port,
            bucket:'bucket',region:'local',accessKeyId:'test',secretAccessKey:'test',forcePathStyle:true,multipart:true});
        const large = Buffer.alloc(8 * 1024 * 1024 + 7, 42);
        await store.save('large.bin',large,'application/octet-stream');
        check('multipart stores ordered parts and completes', ordered && sizes.join(',') === '8388608,7' && !aborted);
        failCompletion = true;
        const refused = await store.save('large.bin',large,'application/octet-stream').then(()=>false,()=>true);
        check('multipart aborts on error inside HTTP 200', refused && Number(aborted) === 1);
        check('missing destination fails a write', await store.save('missing.bin',Buffer.from('a'),'text/plain')
            .then(()=>false,()=>true));
        const slice = await store.open('movie.mp4','bytes=1-3');
        check('signed range returns only requested bytes', signedRange && slice.status === 206 && await slice.text() === 'bcd');
        const invalid = await store.open('movie.mp4','bytes=10-');
        check('unsatisfiable range preserves object size', invalid.status === 416 && invalid.headers.get('content-range') === 'bytes */6');
        const multi = await store.open('movie.mp4','bytes=0-1,3-4');
        check('unsupported multipart ranges fall back to full content', !signedRange && await multi.text() === 'abcdef');
    } finally { storeServer.close(); }

    // ── the phone's own recording ────────────────────────────────────
    const voice = await call('/media/upload', token, {
        base64Data: m4aBytes().toString('base64'),
        fileName: 'voice_note_1700000000000.m4a',
        mimeType: 'audio/mp4',
        waveform: [0.1, 0.4, 0.9],
    });
    check('a phone voice note is accepted', voice.status === 200);
    check('the voice note carries a media url', typeof voice.body?.media?.url === 'string');
    check(
        'the stored voice note keeps the .m4a extension',
        typeof voice.body?.media?.url === 'string' && voice.body.media.url.endsWith('.m4a'),
    );
    check('the stored voice note reports the mime type it was given', voice.body?.media?.mimeType === 'audio/mp4');
    check('the waveform travels with the voice note', Array.isArray(voice.body?.media?.waveform) && voice.body.media.waveform.length === 3);

    // The bytes are on disk under that name, and they are the bytes we sent.
    const stored = path.join(directory, 'uploads', path.basename(voice.body.media.url));
    check('the voice note is on disk', fs.existsSync(stored));
    check(
        'the stored voice note is the recording, byte for byte',
        fs.existsSync(stored) && fs.readFileSync(stored).equals(m4aBytes()),
    );

    // ── the other spelling of the same container ─────────────────────
    const alternate = await call('/media/upload', token, {
        base64Data: m4aBytes('alternate').toString('base64'),
        fileName: 'voice_note_1700000000001.m4a',
        mimeType: 'audio/x-m4a',
    });
    check('audio/x-m4a is accepted as well', alternate.status === 200);
    check(
        'audio/x-m4a is stored with the .m4a extension',
        typeof alternate.body?.media?.url === 'string' && alternate.body.media.url.endsWith('.m4a'),
    );

    // ── the signature check is not opened up with the allow-list ──────
    const impostor = await call('/media/upload', token, {
        base64Data: Buffer.from('this is definitely not an mpeg-4 audio file at all').toString('base64'),
        fileName: 'fake.m4a',
        mimeType: 'audio/mp4',
    });
    check('a file that only claims to be MPEG-4 audio is refused', impostor.status !== 200);
    check(
        'the refusal says the content does not match the declared type',
        typeof impostor.body?.error === 'string' && impostor.body.error.includes('does not match declared MIME type'),
    );

    // ── a type nobody produces stays out ─────────────────────────────
    const rawAac = await call('/media/upload', token, {
        base64Data: Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f, 0xfc]).toString('base64'),
        fileName: 'raw.aac',
        mimeType: 'audio/aac',
    });
    check('a raw AAC stream is still refused', rawAac.status !== 200);
    check(
        'the refusal names the type it does not accept',
        typeof rawAac.body?.error === 'string' && rawAac.body.error.includes('audio/aac'),
    );

    // ── the service, directly ────────────────────────────────────────
    check(
        'the service accepts the phone type directly too',
        (await MediaService.saveBase64Media({
            base64Data: m4aBytes('direct').toString('base64'),
            fileName: 'voice_note_direct.m4a',
            mimeType: 'audio/mp4',
        })).url.endsWith('.m4a'),
    );

    console.log(`MEDIA VOICE NOTE: ${checks} checks passed.`);
    server.close();
    process.exit(0);
} catch (error) {
    console.error(error);
    server.close();
    process.exit(1);
}
