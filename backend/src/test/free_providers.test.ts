/**
 * The free alternatives, proved.
 *
 * Four things in this project used to depend on a paid account:
 *
 *  - the **login code** went out by SMS, and every commercial SMS gateway
 *    (Twilio, Vonage) charges per message,
 *  - the **push** was described as needing FCM/APNs, which are paid (the
 *    truth is that VAPID Web Push is free, and the real blocker is the
 *    mobile build, not the provider),
 *  - the **media** was described as needing an S3 bucket (paid egress),
 *  - the **TURN relay** was described as needing a managed provider (paid).
 *
 * Every one of them has a free replacement, and this suite drives the
 * replacements rather than asserting that they exist:
 *
 *  - **email over SMTP** — a stub SMTP server on `node:net` receives the real
 *    dialogue (`EHLO`, `AUTH LOGIN`, `MAIL FROM`, `RCPT TO`, `DATA`, `QUIT`),
 *  - **the identifier** — one field that is a phone number *or* an email
 *    address, classified once and used by every side,
 *  - **local disk** — the free default for media, with an S3-compatible
 *    backend (a self-hosted MinIO, or R2's free tier) behind it, and a stub
 *    S3 server that receives the SigV4-signed request,
 *  - **coturn** — the HMAC-SHA1 credential the server hands out is the one
 *    coturn verifies, so no managed relay is needed.
 *
 * What this suite does **not** claim: it does not reach a real mailbox, a
 * real bucket or a real relay. Those stay open until they are driven against
 * the real thing.
 *
 * Run: npm run test:free-providers
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-free-providers-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

// The TURN secret is pinned so the coturn credential can be recomputed here.
process.env.TURN_SHARED_SECRET = 'free-providers-turn-secret-32-chars';
process.env.TURN_URLS = 'turn:turn.example.com:3478,turns:turn.example.com:5349';
process.env.TURN_TTL = '600';

// The SMTP *settings* are read at import time; the host and port are
// pointed at the stub server below, so these are only placeholders.
process.env.EMAIL_SMTP_HOST = '127.0.0.1';
process.env.EMAIL_SMTP_PORT = '2525';
process.env.EMAIL_SMTP_FROM = 'twine@example.com';

const { initDatabase } = await import('../db/index.js');
const { config } = await import('../config/index.js');
const { classifyIdentifier, displayNameFor, normaliseEmail } = await import(
    '../services/identifier.service.js'
);
const {
    createEmailProvider,
    getEmailProvider,
    resetEmailProvider,
    ConsoleEmailProvider,
    SmtpEmailProvider,
} = await import('../services/email.service.js');
const { OTPService } = await import('../services/otp.service.js');
const { AuthService } = await import('../services/auth.service.js');
const { MediaService } = await import('../services/media.service.js');
const { getMediaStorage, resetMediaStorage, LocalMediaStorage, S3MediaStorage } = await import(
    '../services/media-storage.service.js'
);
const { TurnService } = await import('../services/turn.service.js');

initDatabase();

let passed = 0;
let failed = 0;

function check(name: string, ok: unknown, detail?: string): void {
    if (ok) {
        passed++;
        console.log(`PASS ${name}`);
    } else {
        failed++;
        console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    }
}

/** Run a function and report the message it threw, or null when it did not. */
async function failureOf(fn: () => Promise<unknown> | unknown): Promise<string | null> {
    try {
        await fn();
        return null;
    } catch (err: any) {
        return String(err?.message ?? err);
    }
}

// ── A stub SMTP server ─────────────────────────────────────────────────────
// It speaks enough of RFC 5321 to prove the client: the greeting, EHLO with
// a multi-line answer, AUTH LOGIN, MAIL FROM, RCPT TO, DATA and QUIT.
interface StubMessage {
    from: string;
    to: string;
    /** The body exactly as it arrived (dot-stuffing still applied). */
    raw: string;
    /** The body with the dot-stuffing undone (RFC 5321 §4.5.2). */
    body: string;
}

class SmtpStub {
    readonly transcript: string[] = [];
    readonly messages: StubMessage[] = [];
    /** `reject-recipient` answers 550 to RCPT TO. */
    mode: 'ok' | 'reject-recipient' = 'ok';
    port = 0;

    private readonly sockets = new Set<net.Socket>();
    private readonly server = net.createServer((socket) => this.handle(socket));

    async start(): Promise<number> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
        this.port = (this.server.address() as net.AddressInfo).port;
        return this.port;
    }

    async stop(): Promise<void> {
        for (const socket of this.sockets) socket.destroy();
        this.sockets.clear();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    private handle(socket: net.Socket): void {
        this.sockets.add(socket);
        socket.setEncoding('utf8');
        socket.on('error', () => undefined);

        let buffer = '';
        let inData = false;
        let raw = '';
        let body = '';
        let from = '';
        let to = '';
        let authStep = 0;

        socket.write('220 twine-stub ESMTP\r\n');

        socket.on('data', (chunk: string) => {
            buffer += chunk;
            let index: number;
            while ((index = buffer.indexOf('\r\n')) >= 0) {
                const line = buffer.slice(0, index);
                buffer = buffer.slice(index + 2);

                if (inData) {
                    if (line === '.') {
                        inData = false;
                        this.messages.push({ from, to, raw, body });
                        raw = '';
                        body = '';
                        from = '';
                        to = '';
                        socket.write('250 2.0.0 Ok: queued\r\n');
                    } else {
                        raw += line + '\r\n';
                        body += (line.startsWith('..') ? line.slice(1) : line) + '\n';
                    }
                    continue;
                }

                this.transcript.push(line);
                const upper = line.toUpperCase();

                if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
                    // A multi-line answer, so the client's continuation handling
                    // is exercised too.
                    socket.write('250-twine-stub\r\n250 AUTH LOGIN\r\n');
                } else if (upper === 'AUTH LOGIN') {
                    authStep = 1;
                    socket.write('334 VXNlcm5hbWU6\r\n');
                } else if (authStep === 1) {
                    authStep = 2;
                    socket.write('334 UGFzc3dvcmQ6\r\n');
                } else if (authStep === 2) {
                    authStep = 0;
                    socket.write('235 2.7.0 Authentication successful\r\n');
                } else if (upper.startsWith('MAIL FROM')) {
                    from = line.match(/<([^>]*)>/)?.[1] ?? '';
                    socket.write('250 2.1.0 Ok\r\n');
                } else if (upper.startsWith('RCPT TO')) {
                    if (this.mode === 'reject-recipient') {
                        socket.write('550 5.1.1 No such mailbox here\r\n');
                    } else {
                        to = line.match(/<([^>]*)>/)?.[1] ?? '';
                        socket.write('250 2.1.5 Ok\r\n');
                    }
                } else if (upper === 'DATA') {
                    inData = true;
                    socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
                } else if (upper === 'QUIT') {
                    socket.write('221 2.0.0 Bye\r\n');
                    socket.end();
                } else if (upper === 'RSET' || upper === 'NOOP') {
                    socket.write('250 2.0.0 Ok\r\n');
                } else {
                    socket.write('500 5.5.2 Unrecognized command\r\n');
                }
            }
        });
    }
}

// ── A stub S3-compatible endpoint ──────────────────────────────────────────
// It answers PUT / GET / HEAD, records the SigV4 header it was given, and
// keeps the objects so a round trip can be checked.
class S3Stub {
    readonly objects = new Map<string, Buffer>();
    readonly requests: Array<{
        method: string;
        url: string;
        authorization: string | undefined;
        body: Buffer;
    }> = [];
    port = 0;

    private readonly server = http.createServer((req, res) => this.handle(req, res));

    async start(): Promise<number> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
        this.port = (this.server.address() as net.AddressInfo).port;
        return this.port;
    }

    async stop(): Promise<void> {
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
            const body = Buffer.concat(chunks);
            this.requests.push({
                method: req.method ?? '',
                url: req.url ?? '',
                authorization: req.headers.authorization,
                body,
            });

            // Path-style addressing: /bucket/key
            const key = (req.url ?? '').split('/').slice(2).join('/');

            if (req.method === 'PUT') {
                this.objects.set(key, body);
                res.writeHead(200, { etag: '"stub-etag"' });
                res.end();
                return;
            }

            const object = this.objects.get(key);
            if (req.method === 'HEAD') {
                if (!object) {
                    res.writeHead(404);
                    res.end();
                    return;
                }
                res.writeHead(200, { 'content-length': String(object.length) });
                res.end();
                return;
            }

            if (req.method === 'GET') {
                if (!object) {
                    res.writeHead(404);
                    res.end('Not Found');
                    return;
                }
                res.writeHead(200, {
                    'content-type': 'application/octet-stream',
                    'content-length': String(object.length),
                });
                res.end(object);
                return;
            }

            res.writeHead(405);
            res.end();
        });
    }
}

const smtp = new SmtpStub();
const s3 = new S3Stub();
await smtp.start();
await s3.start();

/** Point the configured SMTP provider at the stub server. */
function useSmtpStub(overrides: Partial<typeof config> = {}): void {
    Object.assign(config, {
        emailSmtpHost: '127.0.0.1',
        emailSmtpPort: smtp.port,
        emailSmtpSecure: false,
        emailSmtpStartTls: false,
        emailSmtpUser: undefined,
        emailSmtpPassword: undefined,
        emailSmtpFrom: 'twine@example.com',
        ...overrides,
    });
    process.env.EMAIL_PROVIDER = 'smtp';
    resetEmailProvider();
}

try {
    // ══ 1. One identifier, two channels ═══════════════════════════════════
    console.log('\n1) The identifier decides the channel');
    check('an address with an @ is the email channel', classifyIdentifier('alice@example.com').channel === 'email');
    check('a number is the sms channel', classifyIdentifier('+15551234567').channel === 'sms');
    check(
        'an email is canonicalised to lower case',
        classifyIdentifier('Alice@Example.COM').value === 'alice@example.com',
        classifyIdentifier('Alice@Example.COM').value
    );
    check('normaliseEmail trims and lower-cases', normaliseEmail('  Bob@Example.com ') === 'bob@example.com');
    check(
        'a phone number keeps the punctuation it was typed with',
        classifyIdentifier('+1 (555) 123-4567').value === '+1 (555) 123-4567',
        classifyIdentifier('+1 (555) 123-4567').value
    );
    check('whitespace around an email is trimmed', classifyIdentifier('  alice@example.com  ').value === 'alice@example.com');

    const emptyRefusal = await failureOf(() => classifyIdentifier('   '));
    check('an empty identifier is refused in words', !!emptyRefusal && /phone number or email/i.test(emptyRefusal), emptyRefusal ?? '');
    const badEmail = await failureOf(() => classifyIdentifier('alice@example'));
    check('an address without a domain is refused', !!badEmail && /does not look like an email/i.test(badEmail), badEmail ?? '');
    const shortPhone = await failureOf(() => classifyIdentifier('123'));
    check('a number that is too short is refused', !!shortPhone && /valid phone number or email/i.test(shortPhone), shortPhone ?? '');
    const longPhone = await failureOf(() => classifyIdentifier('+1234567890123456'));
    check('a number that is too long is refused', !!longPhone && /valid phone number or email/i.test(longPhone), longPhone ?? '');

    check(
        'an email account is named after the part before the @',
        displayNameFor(classifyIdentifier('alice@example.com')) === 'alice',
        displayNameFor(classifyIdentifier('alice@example.com'))
    );
    check(
        'a phone account is named after the number',
        displayNameFor(classifyIdentifier('+15551234567')) === '+15551234567'
    );

    // ══ 2. Which email provider is built ═══════════════════════════════════
    console.log('\n2) The email provider');
    const savedProvider = process.env.EMAIL_PROVIDER;
    delete process.env.EMAIL_PROVIDER;
    resetEmailProvider();
    check(
        'outside production an unset provider logs the message (development)',
        createEmailProvider() instanceof ConsoleEmailProvider
    );

    process.env.EMAIL_PROVIDER = 'none';
    const noneRefusal = await failureOf(() => createEmailProvider());
    check(
        'EMAIL_PROVIDER=none is refused',
        !!noneRefusal && /none is not allowed/i.test(noneRefusal),
        noneRefusal ?? ''
    );

    process.env.EMAIL_PROVIDER = 'carrier-pigeon';
    const unknownRefusal = await failureOf(() => createEmailProvider());
    check(
        'an unknown provider is refused and names the supported ones',
        !!unknownRefusal && /smtp/.test(unknownRefusal) && /console/.test(unknownRefusal),
        unknownRefusal ?? ''
    );

    process.env.EMAIL_PROVIDER = 'smtp';
    const originalHost = config.emailSmtpHost;
    const originalFrom = config.emailSmtpFrom;
    config.emailSmtpHost = undefined;
    config.emailSmtpFrom = undefined;
    const incompleteRefusal = await failureOf(() => createEmailProvider());
    check(
        'SMTP without a host and a sender is refused',
        !!incompleteRefusal && /EMAIL_SMTP_HOST/.test(incompleteRefusal) && /EMAIL_SMTP_FROM/.test(incompleteRefusal),
        incompleteRefusal ?? ''
    );
    config.emailSmtpHost = originalHost;
    config.emailSmtpFrom = originalFrom;
    check('EMAIL_PROVIDER=smtp builds a real SMTP client', createEmailProvider() instanceof SmtpEmailProvider);

    const savedNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    delete process.env.EMAIL_PROVIDER;
    resetEmailProvider();
    const productionRefusal = await failureOf(() => createEmailProvider());
    check(
        'production refuses an unset provider (a login code must not be logged)',
        !!productionRefusal && /required in production/i.test(productionRefusal),
        productionRefusal ?? ''
    );
    process.env.NODE_ENV = savedNodeEnv;
    if (savedProvider === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = savedProvider;
    resetEmailProvider();

    // ══ 3. The SMTP conversation ═══════════════════════════════════════════
    console.log('\n3) The SMTP conversation');
    useSmtpStub();
    const provider = getEmailProvider();
    await provider.send('alice@example.com', 'Your Twine verification code', 'Your code is: 123456');
    const delivered = smtp.messages[smtp.messages.length - 1];
    check('the server was greeted and told who we are', smtp.transcript.some((l) => /^EHLO /i.test(l)));
    check('the sender was announced', !!delivered && delivered.from === 'twine@example.com', delivered?.from);
    check('the recipient was announced', !!delivered && delivered.to === 'alice@example.com', delivered?.to);
    check('the body carries the code', !!delivered && /123456/.test(delivered.body));
    check('the body carries the subject', !!delivered && /Subject: Your Twine verification code/.test(delivered.raw));
    check('the conversation was closed politely', smtp.transcript.includes('QUIT'));

    // Dot-stuffing: a line that is a single dot would end the message early.
    smtp.transcript.length = 0;
    await provider.send('bob@example.com', 'Subject', 'first line\n.\nlast line');
    const stuffed = smtp.messages[smtp.messages.length - 1];
    check(
        'a body line that is a single dot is dot-stuffed',
        !!stuffed && /^\.\.$/m.test(stuffed.raw),
        JSON.stringify(stuffed?.raw)
    );
    check(
        'the dot-stuffing is undone by the server (RFC 5321 §4.5.2)',
        !!stuffed && /^.$/m.test(stuffed.body) && /last line/.test(stuffed.body)
    );

    // AUTH LOGIN
    smtp.transcript.length = 0;
    useSmtpStub({ emailSmtpUser: 'mailer', emailSmtpPassword: 's3cret' });
    await getEmailProvider().send('carol@example.com', 'Subject', 'body');
    check(
        'the user name is sent base64-encoded',
        smtp.transcript.includes(Buffer.from('mailer', 'utf8').toString('base64')),
        smtp.transcript.join(' | ')
    );
    check(
        'the password is sent base64-encoded',
        smtp.transcript.includes(Buffer.from('s3cret', 'utf8').toString('base64')),
        smtp.transcript.join(' | ')
    );

    // A server that refuses the recipient fails the send, in the server's words.
    smtp.mode = 'reject-recipient';
    const refusal = await failureOf(() => getEmailProvider().send('nobody@example.com', 'Subject', 'body'));
    check(
        'a refused recipient fails the send with the server\'s own reason',
        !!refusal && /No such mailbox here/.test(refusal),
        refusal ?? ''
    );
    smtp.mode = 'ok';

    // A server that is not there at all fails with a clear error.
    Object.assign(config, { emailSmtpHost: '127.0.0.1', emailSmtpPort: 1 });
    resetEmailProvider();
    const unreachable = await failureOf(() => getEmailProvider().send('alice@example.com', 'S', 'b'));
    check('an unreachable mail server fails the send', !!unreachable, unreachable ?? '');

    // STARTTLS is asked for when the configuration asks for it.
    Object.assign(config, { emailSmtpHost: '127.0.0.1', emailSmtpPort: smtp.port, emailSmtpSecure: false, emailSmtpStartTls: true });
    resetEmailProvider();
    smtp.transcript.length = 0;
    const startTlsRefusal = await failureOf(() => getEmailProvider().send('alice@example.com', 'S', 'b'));
    check('the client asks for STARTTLS when it is configured for it', smtp.transcript.includes('STARTTLS'), smtp.transcript.join(' | '));
    check('a refused STARTTLS fails the send', !!startTlsRefusal, startTlsRefusal ?? '');

    // ══ 4. The code goes out by email, and the account is created ═══════════
    console.log('\n4) The email code path');
    useSmtpStub();
    const email = `free-providers-${Date.now()}@example.com`;
    const issued = await AuthService.requestOTP({ identifier: email.toUpperCase() });
    check('the answer names the email channel', issued.channel === 'email', issued.channel);
    check('the answer carries the canonical address', issued.email === email, issued.email);
    check('the answer carries the identifier', issued.identifier === email);
    check('the validity window is reported', issued.expiresInSeconds === 300, String(issued.expiresInSeconds));
    check('the resend cooldown is reported', issued.resendAfterSeconds === 30, String(issued.resendAfterSeconds));
    check(
        'the code arrived at the mail server',
        smtp.messages.some((m) => m.to === email && m.body.includes(issued.devCode ?? '@@none@@')),
        smtp.messages.map((m) => m.to).join(',')
    );

    const signedIn = await AuthService.verifyOTPAndSignIn({ identifier: email, otp: issued.devCode ?? '' });
    check('the code signs the account in', typeof signedIn.token === 'string' && signedIn.token.length > 20);
    check('the account owns the email address', signedIn.user.email === email, String(signedIn.user.email));
    check('the account owns no phone number', signedIn.user.phone_number === null, String(signedIn.user.phone_number));

    // A failed delivery must not leave a usable code or a cooldown behind.
    Object.assign(config, { emailSmtpHost: '127.0.0.1', emailSmtpPort: 1 });
    resetEmailProvider();
    const deadAddress = `dead-${Date.now()}@example.com`;
    OTPService.storeOTP(deadAddress, '123456');
    const failedSend = await failureOf(() => OTPService.sendOTP(deadAddress, '123456', 'email'));
    check('a failed email delivery fails the send', !!failedSend, failedSend ?? '');
    check('a failed email delivery leaves no usable code', OTPService.peekOTP(deadAddress) === null);
    check('a failed email delivery leaves no cooldown', OTPService.getResendCooldownSeconds(deadAddress) === 0);

    // ══ 5. The SMS providers that are free ═════════════════════════════════
    console.log('\n5) The SMS providers that are free');
    const savedSms = process.env.SMS_PROVIDER;
    process.env.SMS_PROVIDER = 'none';
    const smsNone = await failureOf(() => OTPService.sendOTP('+15550000001', '123456', 'sms'));
    check(
        'SMS_PROVIDER=none is refused',
        !!smsNone && /none is not allowed/i.test(smsNone),
        smsNone ?? ''
    );
    check(
        'the refusal names the free options',
        !!smsNone && /webhook/.test(smsNone) && /test/.test(smsNone) && /email/i.test(smsNone),
        smsNone ?? ''
    );

    process.env.SMS_PROVIDER = 'pigeon';
    const smsUnknown = await failureOf(() => OTPService.sendOTP('+15550000002', '123456', 'sms'));
    check(
        'an unknown SMS provider is refused and names the supported ones',
        !!smsUnknown && /webhook/.test(smsUnknown) && /twilio/.test(smsUnknown) && /vonage/.test(smsUnknown),
        smsUnknown ?? ''
    );

    process.env.NODE_ENV = 'production';
    delete process.env.SMS_PROVIDER;
    const smsProduction = await failureOf(() => OTPService.sendOTP('+15550000003', '123456', 'sms'));
    check(
        'production refuses an unset SMS provider and points at email',
        !!smsProduction && /required in production/i.test(smsProduction) && /EMAIL_PROVIDER=smtp/.test(smsProduction),
        smsProduction ?? ''
    );
    process.env.NODE_ENV = savedNodeEnv;

    process.env.SMS_PROVIDER = 'twilio';
    const savedTwilio = {
        sid: config.twilioAccountSid,
        token: config.twilioAuthToken,
        from: config.twilioFromNumber,
    };
    config.twilioAccountSid = undefined;
    config.twilioAuthToken = undefined;
    config.twilioFromNumber = undefined;
    const smsTwilio = await failureOf(() => OTPService.sendOTP('+15550000004', '123456', 'sms'));
    check(
        'the paid gateway is refused without credentials (it is optional, not the default)',
        !!smsTwilio && /Twilio config incomplete/.test(smsTwilio),
        smsTwilio ?? ''
    );
    config.twilioAccountSid = savedTwilio.sid;
    config.twilioAuthToken = savedTwilio.token;
    config.twilioFromNumber = savedTwilio.from;

    // A provider that cannot even be built must not leave a usable code.
    process.env.SMS_PROVIDER = 'none';
    OTPService.storeOTP('+15550000005', '654321');
    await failureOf(() => OTPService.sendOTP('+15550000005', '654321', 'sms'));
    check(
        'a provider that cannot be created leaves no usable code',
        OTPService.peekOTP('+15550000005') === null
    );

    // The free test provider still works.
    process.env.SMS_PROVIDER = 'test';
    const phone = `+1555${String(Date.now()).slice(-7)}`;
    const phoneIssued = await AuthService.requestOTP({ identifier: phone });
    check('a number is still served by SMS', phoneIssued.channel === 'sms', phoneIssued.channel);
    check('the answer carries the number', phoneIssued.phoneNumber === phone, String(phoneIssued.phoneNumber));
    if (savedSms === undefined) delete process.env.SMS_PROVIDER;
    else process.env.SMS_PROVIDER = savedSms;

    // ══ 6. Media on the local disk ═════════════════════════════════════════
    console.log('\n6) Media on the local disk');
    const originalBackend = config.mediaBackend;
    check('the default media backend is the local disk', originalBackend === 'local', originalBackend);
    resetMediaStorage();
    const local = getMediaStorage();
    check('the configured backend is the local one', local.backend === 'local', local.backend);
    check('the local backend is a LocalMediaStorage', local instanceof LocalMediaStorage);

    const key = 'free-providers-note.txt';
    await local.save(key, Buffer.from('hello from the free backend'), 'text/plain');
    check('the object is on disk', local.localPath?.(key) ? fs.existsSync(local.localPath(key) as string) : false);
    const readBack = await local.read(key);
    check('the bytes come back unchanged', readBack?.buffer.toString() === 'hello from the free backend');
    check('an existing object is found', await local.exists(key));
    check('a missing object is not found', !(await local.exists('nothing-here.txt')));
    check('a missing object reads as nothing', (await local.read('nothing-here.txt')) === null);

    // The media service writes through the storage abstraction.
    resetMediaStorage();
    const png = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from('twine-free-providers'),
    ]);
    const uploaded = await MediaService.saveBase64Media({
        base64Data: png.toString('base64'),
        fileName: 'probe.png',
        mimeType: 'image/png',
    });
    const uploadedName = uploaded.url.replace('/uploads/', '');
    check('the upload is named by the server', uploaded.fileName === 'probe.png', uploaded.fileName);
    check('the upload has the right size', uploaded.fileSize === png.length, String(uploaded.fileSize));
    check('the upload landed in the storage backend', await getMediaStorage().exists(uploadedName));
    check(
        'the upload is on the local disk',
        fs.existsSync(path.join(config.mediaBackend === 'local' ? process.env.UPLOADS_DIR! : '', uploadedName))
    );

    // ══ 7. Media in an S3-compatible bucket (MinIO / R2 — both free) ═══════
    console.log('\n7) Media in an S3-compatible bucket');
    config.mediaBackend = 's3';
    config.mediaS3Endpoint = `http://127.0.0.1:${s3.port}`;
    config.mediaS3Bucket = 'stub-bucket';
    config.mediaS3Region = 'auto';
    config.mediaS3AccessKeyId = 'stub-access-key';
    config.mediaS3SecretAccessKey = 'stub-secret-key';
    config.mediaS3ForcePathStyle = true;
    resetMediaStorage();
    const objectStore = getMediaStorage();
    check('the configured backend is the object store', objectStore.backend === 's3', objectStore.backend);
    check('the object store is an S3MediaStorage', objectStore instanceof S3MediaStorage);

    await objectStore.save('media/free.txt', Buffer.from('stored in the bucket'), 'text/plain');
    const put = s3.requests.find((r) => r.method === 'PUT');
    check('the object was PUT to the bucket', !!put && put.url.startsWith('/stub-bucket/'), put?.url);
    check(
        'the request was signed with AWS Signature Version 4',
        !!put && put.authorization?.startsWith('AWS4-HMAC-SHA256 Credential=') === true,
        put?.authorization
    );
    check(
        'the signature names the signed headers it used',
        !!put &&
            /SignedHeaders=[a-z0-9;-]+/.test(put.authorization ?? '') &&
            /host/.test(put.authorization ?? '') &&
            /x-amz-content-sha256/.test(put.authorization ?? '') &&
            /x-amz-date/.test(put.authorization ?? ''),
        put?.authorization
    );
    check('the bytes reached the bucket', put?.body.toString() === 'stored in the bucket');

    const fromBucket = await objectStore.read('media/free.txt');
    check('the bytes come back from the bucket', fromBucket?.buffer.toString() === 'stored in the bucket');
    check('the object is found in the bucket', await objectStore.exists('media/free.txt'));
    check('a missing object is not found in the bucket', !(await objectStore.exists('media/missing.txt')));
    check('a missing object reads as nothing from the bucket', (await objectStore.read('media/missing.txt')) === null);

    // The bucket needs its configuration, and the refusal says what is free.
    config.mediaS3AccessKeyId = undefined;
    config.mediaS3SecretAccessKey = undefined;
    resetMediaStorage();
    const s3Refusal = await failureOf(() => getMediaStorage());
    check(
        'the object store refuses to start without its configuration',
        !!s3Refusal && /MEDIA_S3_ENDPOINT/.test(s3Refusal),
        s3Refusal ?? ''
    );
    check(
        'the refusal names the free object stores',
        !!s3Refusal && /MinIO/.test(s3Refusal) && /R2/.test(s3Refusal),
        s3Refusal ?? ''
    );

    config.mediaBackend = 'carrier-pigeon';
    resetMediaStorage();
    const backendRefusal = await failureOf(() => getMediaStorage());
    check(
        'an unknown media backend is refused and names the supported ones',
        !!backendRefusal && /local/.test(backendRefusal) && /s3/.test(backendRefusal),
        backendRefusal ?? ''
    );

    config.mediaBackend = originalBackend;
    config.mediaS3Endpoint = undefined;
    config.mediaS3Bucket = undefined;
    config.mediaS3AccessKeyId = undefined;
    config.mediaS3SecretAccessKey = undefined;
    resetMediaStorage();

    // ══ 8. TURN without a managed relay ════════════════════════════════════
    console.log('\n8) TURN without a managed relay');
    const credential = await TurnService.generateCredentials('usr_free_providers');
    const [expiry, userId] = credential.username.split(':');
    check('the credential names the user', userId === 'usr_free_providers', credential.username);
    check('the credential carries an expiry', /^\d+$/.test(expiry), expiry);
    const expectedExpiry = Math.floor(Date.now() / 1000) + 600;
    check(
        'the expiry follows the configured TTL',
        Math.abs(Number(expiry) - expectedExpiry) <= 5,
        `${expiry} vs ${expectedExpiry}`
    );
    const expectedCredential = crypto
        .createHmac('sha1', config.turnSharedSecret)
        .update(credential.username)
        .digest('base64');
    check(
        'the credential is the coturn HMAC-SHA1 of the username',
        credential.credential === expectedCredential
    );
    check('the relay is the operator\'s own coturn', credential.urls.includes('turn:turn.example.com:3478'), credential.urls.join(','));
    check('the TTL is reported to the client', credential.ttl === 600, String(credential.ttl));

    // ══ 9. The suite itself ════════════════════════════════════════════════
    check('the suite ran a meaningful number of checks', passed + failed >= 60, String(passed + failed));
} finally {
    await smtp.stop();
    await s3.stop();
}

console.log(`\nFREE PROVIDERS AUDIT: ${passed} checks passed, ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
