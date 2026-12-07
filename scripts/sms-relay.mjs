#!/usr/bin/env node
// Standalone SMS/OTP relay for the Azure deployment.
//
// Why this exists
// ---------------
// The backend's `webhook` SMS provider POSTs `{ to, message }` to
// `SMS_WEBHOOK_URL`. Pointing that at a public third party (for example
// httpbin.org) leaks every one-time code to that third party, so the URL must
// point at a relay *we* control.
//
// This relay is that relay. It is deliberately dependency-free (node:http
// only) so it can be deployed on its own without an npm install, and it is
// deployed as a second App Service **on the same Basic plan** as the main app
// (`twine-rg/twine-plan`). App Service bills the *plan*, not the app, so a
// second app on that plan costs no additional money — while still getting
// Always On, which the Free tier refuses.
//
// It does not deliver SMS to a handset — there is no free, reliable hosted SMS
// provider. It stores the code and logs it, so an operator can read the code
// and pass it to the person signing in. That is the same contract as the
// repository's local `webhook-server.mjs`, except that it never leaves our
// own Azure resource.
//
// Environment
//   PORT              listen port (App Service sets this; default 8080)
//   SMS_RELAY_TOKEN   bearer token required on every request
//   SMS_RELAY_HMAC_SECRET  optional shared secret; when set the relay also
//                     verifies the backend's `X-Signature: sha256=<hex>`
//                     HMAC-SHA256 over the raw request body
//
// Endpoints
//   POST /otp            body { to, message } — records the code
//   GET  /otp/latest?phone=...  the last code for that phone number
//   GET  /health         liveness, no token needed

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 8080);
const TOKEN = process.env.SMS_RELAY_TOKEN || '';
const HMAC_SECRET = process.env.SMS_RELAY_HMAC_SECRET || '';

// phone -> { code, message, receivedAt }
const latest = new Map();
const MAX_TRACKED_PHONES = 1000;

if (!TOKEN) {
    console.error('[sms-relay] FATAL: SMS_RELAY_TOKEN is not set — refusing to start');
    process.exit(1);
}

function sendJson(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
    });
    res.end(payload);
}

function isAuthorized(req) {
    const header = req.headers.authorization || '';
    const expected = `Bearer ${TOKEN}`;
    // Length-safe comparison: do not leak the token length through timing.
    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function extractCode(message) {
    if (typeof message !== 'string') return null;
    const match = message.match(/\b(\d{6})\b/);
    return match ? match[1] : null;
}

/**
 * Verify the backend's HMAC signature over the raw body.
 * The backend sends `X-Signature: sha256=<hex>` where <hex> is
 * HMAC-SHA256(SMS_WEBHOOK_HMAC_SECRET, rawBody).
 */
function hasValidSignature(rawBody, signatureHeader) {
    if (!HMAC_SECRET) return true; // HMAC is optional.
    if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
    const expected = crypto.createHmac('sha256', HMAC_SECRET).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(signatureHeader.slice('sha256='.length));
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function readBody(req, limitBytes = 64 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limitBytes) {
                reject(new Error('request body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok', trackedPhones: latest.size });
        return;
    }

    if (!isAuthorized(req)) {
        console.warn(`[sms-relay] refused ${req.method} ${url.pathname} — bad or missing bearer token`);
        sendJson(res, 401, { success: false, error: 'unauthorized' });
        return;
    }

    if (req.method === 'POST' && url.pathname === '/otp') {
        let raw = '';
        try {
            raw = await readBody(req);
        } catch (err) {
            sendJson(res, 413, { success: false, error: err.message });
            return;
        }

        // The signature covers the raw bytes, so it is checked before parsing.
        if (!hasValidSignature(raw, req.headers['x-signature'])) {
            console.warn(`[sms-relay] refused POST /otp — bad or missing X-Signature`);
            sendJson(res, 401, { success: false, error: 'bad signature' });
            return;
        }

        let payload = {};
        try {
            payload = raw ? JSON.parse(raw) : {};
        } catch {
            // Form-encoded fallback, matching the backend's non-JSON content type.
            try {
                payload = Object.fromEntries(new URLSearchParams(raw));
            } catch {
                sendJson(res, 400, { success: false, error: 'unparseable body' });
                return;
            }
        }

        const to = typeof payload.to === 'string' ? payload.to : '';
        const message = typeof payload.message === 'string' ? payload.message : '';
        if (!to || !message) {
            sendJson(res, 400, { success: false, error: 'to and message are required' });
            return;
        }

        const code = extractCode(message);
        latest.set(to, { code, message, receivedAt: new Date().toISOString() });
        if (latest.size > MAX_TRACKED_PHONES) {
            const oldest = latest.keys().next().value;
            latest.delete(oldest);
        }

        // The code goes to the operator through stdout (App Service log stream).
        console.log(`[sms-relay] OTP for ${to}: ${code ?? '(no 6-digit code in message)'}`);
        sendJson(res, 200, { success: true, accepted: true });
        return;
    }

    if (req.method === 'GET' && url.pathname === '/otp/latest') {
        const phone = url.searchParams.get('phone') || '';
        const entry = latest.get(phone);
        if (!entry) {
            sendJson(res, 404, { success: false, error: 'no code recorded for that number' });
            return;
        }
        sendJson(res, 200, { success: true, phone, ...entry });
        return;
    }

    sendJson(res, 404, { success: false, error: 'not found' });
});

server.listen(PORT, () => {
    console.log(`[sms-relay] listening on http://localhost:${PORT} (POST /otp, GET /otp/latest, GET /health)`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
        console.log(`[sms-relay] ${signal} received, closing`);
        server.close(() => process.exit(0));
    });
}
