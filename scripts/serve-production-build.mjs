#!/usr/bin/env node
/**
 * A standalone static host that serves the **production** client build and
 * proxies the backend's routes to a running API server.
 *
 * This exists so the browser can be exercised against the real production
 * bundle — the same `vite build` output Azure serves — instead of the Vite
 * dev server. The dev server injects a HMR client and unbundled modules, so
 * a test that passes against it proves less than a test against the bundle
 * that actually ships.
 *
 * Routes:
 *   /api/*     -> http://127.0.0.1:4000/api/*      (REST)
 *   /uploads/* -> http://127.0.0.1:4000/uploads/*  (media files)
 *   /ws        -> ws://127.0.0.1:4000/ws            (WebSocket, incl. upgrade)
 *   /*         -> the static build, with an SPA fallback to index.html
 *
 * The SPA fallback is the important part: a client-side route like /chats/abc
 * has no file behind it, so the host serves index.html and lets the app's own
 * router take over — exactly what the Azure deployment does.
 *
 * Usage:
 *   node scripts/serve-production-build.mjs [--port 3001] [--dist <dir>] [--api <url>]
 *
 * Defaults:
 *   --port 3001
 *   --dist client/dist
 *   --api  http://127.0.0.1:4000
 *
 * No dependencies: node:http and node:fs only.
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function parseArgs(argv) {
    const out = {
        port: 3001,
        dist: path.join(REPO_ROOT, 'client', 'dist'),
        api: 'http://127.0.0.1:4000',
        host: '127.0.0.1',
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => {
            const v = argv[++i];
            if (v === undefined) {
                throw new Error(`Missing value for ${arg}`);
            }
            return v;
        };
        switch (arg) {
            case '--port':
                out.port = Number(next());
                break;
            case '--dist':
                out.dist = path.resolve(next());
                break;
            case '--api':
                out.api = next().replace(/\/$/, '');
                break;
            case '--host':
                out.host = next();
                break;
            case '--help':
            case '-h':
                console.log(
                    'Usage: node scripts/serve-production-build.mjs [--port 3001] [--dist client/dist] [--api http://127.0.0.1:4000]'
                );
                process.exit(0);
                break;
            default:
                throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return out;
}

const args = parseArgs(process.argv.slice(2));

if (!fs.existsSync(args.dist)) {
    console.error(
        `[prod-host] No build at ${args.dist}\n` +
            `[prod-host] Build it first: npm --prefix client run build`
    );
    process.exit(1);
}

const INDEX_FILE = path.join(args.dist, 'index.html');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.txt': 'text/plain; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
};

function contentType(filePath) {
    return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

/** Resolve a URL path inside the build directory, refusing to escape it. */
function resolveStatic(urlPath) {
    const decoded = decodeURIComponent(urlPath.split('?')[0]);
    const relative = decoded.replace(/^\/+/, '');
    const resolved = path.resolve(args.dist, relative);
    const root = path.resolve(args.dist);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        return null;
    }
    return resolved;
}

async function serveStatic(req, res) {
    const urlPath = (req.url || '/').split('?')[0];
    let filePath = resolveStatic(urlPath);

    if (!filePath) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
    }

    let stat = await fsp.stat(filePath).catch(() => null);

    // A directory request, or a path with no file behind it: fall back to the
    // SPA entry point and let the app's router decide what the route means.
    if (!stat || stat.isDirectory()) {
        if (stat && stat.isDirectory()) {
            const indexCandidate = path.join(filePath, 'index.html');
            const candidateStat = await fsp.stat(indexCandidate).catch(() => null);
            if (candidateStat?.isFile()) {
                filePath = indexCandidate;
                stat = candidateStat;
            } else {
                filePath = INDEX_FILE;
                stat = await fsp.stat(INDEX_FILE);
            }
        } else {
            filePath = INDEX_FILE;
            stat = await fsp.stat(INDEX_FILE).catch(() => null);
            if (!stat) {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('Not found');
                return;
            }
        }
    }

    const isImmutable = /\/assets\//.test(filePath.replace(/\\/g, '/'));
    const headers = {
        'Content-Type': contentType(filePath),
        'Content-Length': stat.size,
        'Cache-Control': isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    };

    if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        res.end();
        return;
    }

    res.writeHead(200, headers);
    fs.createReadStream(filePath)
        .on('error', () => res.end())
        .pipe(res);
}

/** Proxy an HTTP request (not an upgrade) to the API server. */
function proxyHttp(req, res) {
    const target = new URL(req.url || '/', args.api);
    const headers = { ...req.headers };
    delete headers.host;
    delete headers.connection;

    const upstream = http.request(
        {
            hostname: target.hostname,
            port: target.port || 80,
            path: target.pathname + target.search,
            method: req.method,
            // Avoid reusing a closing idle socket for a non-replayable sign-in.
            agent: target.pathname === '/api/auth/login' ? false : undefined,
            headers: { ...headers, host: target.host },
        },
        (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
            upstreamRes.pipe(res);
            // A response that dies mid-stream (the client hung up, the
            // upstream reset) must not become an unhandled 'error' event —
            // that is an uncaught exception and it takes the whole host down.
            upstreamRes.on('error', (err) => {
                console.error(`[prod-host] upstream response error: ${err.message}`);
                res.destroy();
            });
        }
    );

    upstream.on('error', (err) => {
        console.error(`[prod-host] upstream request failed: ${err.message}`);
        if (res.headersSent) {
            // The response already started; there is no status code left to
            // change, so just cut the body short.
            res.destroy();
            return;
        }
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(
            JSON.stringify({
                error: 'The API server could not be reached',
                detail: err.message,
            })
        );
    });

    // The *client* hanging up (a browser closing a fetch, Playwright tearing
    // a context down) resets the socket. Without this handler Node turns it
    // into an uncaught exception and the host dies mid-test.
    req.on('error', (err) => {
        console.error(`[prod-host] client request aborted: ${err.message}`);
        upstream.destroy();
    });
    res.on('error', () => {
        upstream.destroy();
    });

    req.pipe(upstream);
}

/** Proxy a WebSocket upgrade to the API server. */
function proxyUpgrade(req, socket, head) {
    const target = new URL(args.api);
    const headers = { ...req.headers };
    // The upgrade handshake *requires* these two headers. Stripping
    // `connection` (as a plain HTTP proxy would) leaves the upstream server
    // with a normal GET it will never answer, and the browser waits forever.
    headers.connection = 'Upgrade';
    headers.upgrade = req.headers.upgrade || 'websocket';

    const upstream = http.request({
        hostname: target.hostname,
        port: target.port || 80,
        path: req.url || '/',
        method: req.method,
        headers: { ...headers, host: target.host },
    });

    upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
        const responseHeaders = Object.entries(upstreamRes.headers)
            .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
            .join('\r\n');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\n${responseHeaders}\r\n\r\n`);
        if (upstreamHead && upstreamHead.length) {
            socket.write(upstreamHead);
        }

        // Both halves can be reset at any moment (the browser navigates away,
        // the backend closes an idle socket). Neither side may let that
        // become an uncaught exception.
        socket.on('error', (err) => console.error(`[prod-host] ws client error: ${err.message}`));
        upstreamSocket.on('error', (err) =>
            console.error(`[prod-host] ws upstream error: ${err.message}`)
        );
        socket.on('close', () => upstreamSocket.destroy());
        upstreamSocket.on('close', () => socket.destroy());

        upstreamSocket.pipe(socket);
        socket.pipe(upstreamSocket);
    });

    upstream.on('error', (err) => {
        console.error(`[prod-host] upgrade failed: ${err.message}`);
        socket.destroy();
    });

    socket.on('error', (err) => console.error(`[prod-host] ws socket error: ${err.message}`));

    upstream.end();
    if (head && head.length) {
        upstream.write(head);
    }
}

const server = http.createServer((req, res) => {
    // A malformed request target (a bad percent-encoding, a control
    // character) makes `new URL` throw. The request must still get an
    // answer, and the host must keep serving.
    try {
        const urlPath = (req.url || '/').split('?')[0];

        if (urlPath === '/api' || urlPath.startsWith('/api/')) {
            proxyHttp(req, res);
            return;
        }
        if (urlPath === '/uploads' || urlPath.startsWith('/uploads/')) {
            proxyHttp(req, res);
            return;
        }

        serveStatic(req, res).catch((err) => {
            console.error(`[prod-host] static failed: ${err.message}`);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
            }
            res.end('Internal error');
        });
    } catch (err) {
        console.error(`[prod-host] bad request: ${err.message}`);
        if (!res.headersSent) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
        }
        res.end('Bad request');
    }
});

server.on('upgrade', (req, socket, head) => {
    const urlPath = (req.url || '/').split('?')[0];
    socket.on('error', (err) => console.error(`[prod-host] upgrade socket error: ${err.message}`));
    if (urlPath === '/ws' || urlPath.startsWith('/ws')) {
        proxyUpgrade(req, socket, head);
        return;
    }
    socket.destroy();
});

// A malformed request (a bad HTTP line, a TLS client hitting a plain port)
// arrives here. Without a handler Node's default is to destroy the socket —
// which is the right outcome, but it must not be an uncaught exception.
server.on('clientError', (err, socket) => {
    console.error(`[prod-host] client error: ${err.message}`);
    if (socket.writable) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } else {
        socket.destroy();
    }
});

server.listen(args.port, args.host, () => {
    console.log(`[prod-host] serving ${args.dist}`);
    console.log(`[prod-host]   static  http://${args.host}:${args.port}/`);
    console.log(`[prod-host]   api     ${args.api}/api`);
    console.log(`[prod-host]   ws      ws://${args.host}:${args.port}/ws -> ${args.api.replace(/^http/, 'ws')}/ws`);
});

server.on('error', (err) => {
    console.error(`[prod-host] ${err.message}`);
    process.exit(1);
});

// A test host that dies mid-suite costs an hour. A socket that is reset by a
// browser, a proxy or the operating system is **normal** traffic, not a
// reason to stop serving. Log it and keep going.
process.on('uncaughtException', (err) => {
    console.error(`[prod-host] uncaught exception (ignored): ${err?.message ?? err}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        server.close(() => process.exit(0));
    });
}
