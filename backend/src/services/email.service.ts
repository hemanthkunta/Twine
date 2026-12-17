import net from 'node:net';
import tls from 'node:tls';
import { config } from '../config/index.js';
import { getLogger } from './logger.service.js';

const logger = getLogger();

/**
 * Sending a login code **without paying for it**.
 *
 * Every commercial SMS gateway charges per message, so "sign in with a code"
 * was a paid feature. A mailbox is not: every hosting account has one, every
 * free mailbox provider speaks SMTP, and a self-hosted mail server costs
 * nothing but a disk. This service is the free path — it sends the code over
 * SMTP to whatever mail server the operator already has.
 *
 * The SMTP client is written here, on top of `node:net` / `node:tls`, rather
 * than pulled in as a dependency:
 *
 *  - the dialogue it speaks is small and stable (RFC 5321: `EHLO`, optional
 *    `STARTTLS`, optional `AUTH LOGIN`, `MAIL FROM`, `RCPT TO`, `DATA`),
 *  - a dependency is a supply-chain surface and a Docker-build surface for
 *    one conversation, and
 *  - it can be driven by a local stub server in the test suite, which is how
 *    the delivery path is proved without a real mailbox.
 *
 * The provider is chosen from `EMAIL_PROVIDER`:
 *
 *  - `smtp`   — real delivery through `EMAIL_SMTP_*`,
 *  - `console` — the message is logged (development and self-hosted
 *    debugging),
 *  - unset — `console` outside production; **an explicit provider is
 *    mandatory in production**, because a production deployment that logs
 *    login codes to a log file has published them.
 */
export interface EmailProvider {
    send(to: string, subject: string, body: string): Promise<void>;
}

/**
 * The development provider: the message goes to the log.
 *
 * It is honest about what it is — the body is printed, so a developer can
 * read the code out of the console exactly as the SMS test provider does.
 */
export class ConsoleEmailProvider implements EmailProvider {
    async send(to: string, subject: string, body: string): Promise<void> {
        console.log(`[EMAIL] to=${to} subject=${subject}`);
        console.log(`[EMAIL] ${body}`);
    }
}

/** One reply from the SMTP server. */
interface SmtpReply {
    code: number;
    text: string;
}

/**
 * A line-oriented conversation with an SMTP server.
 *
 * The server speaks in lines; a multi-line reply is a `250-` line followed by
 * more `250-` lines and closed by a final `250 ` line. This reads exactly
 * that and hands back the final code with the whole text.
 */
class SmtpConversation {
    private socket: net.Socket | tls.TLSSocket;
    private buffer = '';
    private queued: string[] = [];
    private waiter: ((line: string) => void) | null = null;
    private failure: Error | null = null;

    constructor(socket: net.Socket | tls.TLSSocket) {
        this.socket = socket;
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => this.onData(chunk));
        socket.on('error', (err: Error) => {
            this.failure = err;
            this.wake();
        });
        socket.on('close', () => {
            if (!this.failure) {
                this.failure = new Error('The SMTP connection closed unexpectedly');
            }
            this.wake();
        });
    }

    private onData(chunk: string): void {
        this.buffer += chunk;
        let index = this.buffer.indexOf('\n');
        while (index >= 0) {
            const line = this.buffer.slice(0, index).replace(/\r$/, '');
            this.buffer = this.buffer.slice(index + 1);
            if (this.waiter) {
                const waiter = this.waiter;
                this.waiter = null;
                waiter(line);
            } else {
                this.queued.push(line);
            }
            index = this.buffer.indexOf('\n');
        }
    }

    private wake(): void {
        if (this.waiter) {
            const waiter = this.waiter;
            this.waiter = null;
            waiter('');
        }
    }

    async readLine(timeoutMs: number): Promise<string> {
        if (this.queued.length > 0) {
            return this.queued.shift() as string;
        }
        if (this.failure) {
            throw this.failure;
        }
        return new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiter = null;
                reject(new Error('The SMTP server did not answer in time'));
            }, timeoutMs);
            this.waiter = (line) => {
                clearTimeout(timer);
                if (line === '' && this.failure) {
                    reject(this.failure);
                    return;
                }
                resolve(line);
            };
        });
    }

    /** Read a complete reply (a single line, or a `code-` continuation block). */
    async readReply(timeoutMs: number): Promise<SmtpReply> {
        const first = await this.readLine(timeoutMs);
        const code = parseInt(first.slice(0, 3), 10);
        if (Number.isNaN(code)) {
            throw new Error(`Unexpected SMTP reply: ${first}`);
        }

        const parts: string[] = [];
        if (first.length > 4) parts.push(first.slice(4));

        if (first.length > 3 && first[3] === '-') {
            for (;;) {
                const line = await this.readLine(timeoutMs);
                const lineCode = parseInt(line.slice(0, 3), 10);
                if (line.length > 4) parts.push(line.slice(4));
                if (lineCode === code && line.length > 3 && line[3] === ' ') break;
                if (line.length === 3) break;
            }
        }

        return { code, text: parts.join('\n') };
    }

    write(line: string): void {
        this.socket.write(line + '\r\n');
    }

    writeRaw(chunk: string): void {
        this.socket.write(chunk);
    }

    end(): void {
        this.socket.destroy();
    }
}

export interface SmtpOptions {
    host: string;
    port: number;
    secure: boolean;
    startTls: boolean;
    user?: string;
    password?: string;
    from: string;
    /** The name the client introduces itself with (RFC 5321 `EHLO`). */
    hostname?: string;
    timeoutMs?: number;
}

/**
 * A real SMTP client.
 *
 * It speaks the dialogue a mail server expects and refuses to send anything
 * it has not been configured for: no host, no sender address, no recipient.
 */
export class SmtpEmailProvider implements EmailProvider {
    constructor(private readonly options: SmtpOptions) {}

    async send(to: string, subject: string, body: string): Promise<void> {
        const timeout = this.options.timeoutMs ?? 15000;
        const recipient = (to ?? '').trim();
        if (!recipient) {
            throw new Error('An email address is required');
        }

        const conversation = await this.connect(timeout);
        try {
            const greeting = await conversation.readReply(timeout);
            this.expect(greeting, 220, 'the greeting');

            const hostname = this.options.hostname ?? 'localhost';
            let ehlo = await this.command(conversation, `EHLO ${hostname}`, timeout);
            this.expect(ehlo, 250, 'EHLO');

            if (!this.options.secure && this.options.startTls) {
                const startTls = await this.command(conversation, 'STARTTLS', timeout);
                this.expect(startTls, 220, 'STARTTLS');
                const upgraded = await this.upgrade(conversation, timeout);
                ehlo = await this.command(upgraded, `EHLO ${hostname}`, timeout);
                this.expect(ehlo, 250, 'EHLO after STARTTLS');
            }

            if (this.options.user) {
                await this.authenticate(conversation, timeout);
            }

            const mailFrom = await this.command(conversation, `MAIL FROM:<${this.options.from}>`, timeout);
            this.expect(mailFrom, 250, 'MAIL FROM');

            const rcptTo = await this.command(conversation, `RCPT TO:<${recipient}>`, timeout);
            this.expect(rcptTo, 250, 'RCPT TO');

            const data = await this.command(conversation, 'DATA', timeout);
            this.expect(data, 354, 'DATA');

            conversation.writeRaw(this.message(recipient, subject, body));
            const accepted = await conversation.readReply(timeout);
            this.expect(accepted, 250, 'the message body');

            // QUIT is polite; a server that does not answer must not fail a
            // message that was already accepted.
            try {
                await this.command(conversation, 'QUIT', Math.min(timeout, 5000));
            } catch {
                // ignored on purpose — the message was accepted already
            }
        } finally {
            conversation.end();
        }
    }

    private async connect(timeout: number): Promise<SmtpConversation> {
        const socket = this.options.secure
            ? tls.connect({ host: this.options.host, port: this.options.port, servername: this.options.host })
            : net.connect({ host: this.options.host, port: this.options.port });

        await new Promise<void>((resolve, reject) => {
            const onError = (err: Error) => {
                socket.destroy();
                reject(err);
            };
            socket.once('error', onError);
            socket.once(this.options.secure ? 'secureConnect' : 'connect', () => {
                socket.removeListener('error', onError);
                socket.setTimeout(timeout, () => {
                    socket.destroy();
                    reject(new Error('The SMTP connection timed out'));
                });
                resolve();
            });
        });

        return new SmtpConversation(socket);
    }

    /**
     * Upgrade the connection to TLS after `STARTTLS`.
     *
     * The existing socket is handed to `tls.connect`, so the session is
     * continued rather than restarted — the server expects the same
     * connection.
     */
    private async upgrade(conversation: SmtpConversation, timeout: number): Promise<SmtpConversation> {
        const plain = (conversation as unknown as { socket: net.Socket }).socket;
        const secure = await new Promise<tls.TLSSocket>((resolve, reject) => {
            const upgraded = tls.connect(
                { socket: plain, servername: this.options.host },
                () => resolve(upgraded)
            );
            upgraded.once('error', reject);
        });
        secure.setTimeout(timeout, () => secure.destroy());
        return new SmtpConversation(secure);
    }

    private async authenticate(conversation: SmtpConversation, timeout: number): Promise<void> {
        const user = this.options.user as string;
        const password = this.options.password ?? '';

        const start = await this.command(conversation, 'AUTH LOGIN', timeout);
        this.expect(start, 334, 'AUTH LOGIN');

        const userReply = await this.command(
            conversation,
            Buffer.from(user, 'utf8').toString('base64'),
            timeout
        );
        this.expect(userReply, 334, 'the user name');

        const passwordReply = await this.command(
            conversation,
            Buffer.from(password, 'utf8').toString('base64'),
            timeout
        );
        this.expect(passwordReply, 235, 'the password');
    }

    private async command(
        conversation: SmtpConversation,
        line: string,
        timeout: number
    ): Promise<SmtpReply> {
        conversation.write(line);
        return conversation.readReply(timeout);
    }

    private expect(reply: SmtpReply, expected: number, what: string): void {
        if (reply.code !== expected) {
            throw new Error(`The SMTP server refused ${what}: ${reply.code} ${reply.text}`);
        }
    }

    /**
     * The message itself.
     *
     * The body is dot-stuffed: a line that is a single `.` would end the
     * message early, so every such line gets an extra dot (RFC 5321 §4.5.2).
     */
    private message(to: string, subject: string, body: string): string {
        const headers = [
            `From: ${this.options.from}`,
            `To: ${to}`,
            `Subject: ${subject}`,
            `Date: ${new Date().toUTCString()}`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=utf-8',
        ];
        const stuffed = (body ?? '').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
        return `${headers.join('\r\n')}\r\n\r\n${stuffed}\r\n.\r\n`;
    }
}

/**
 * Build the provider the environment asks for.
 *
 * `EMAIL_PROVIDER` is read from `process.env` at call time (not from the
 * config object) so a test can switch it without re-importing the module.
 */
export function createEmailProvider(): EmailProvider {
    const provider = (process.env.EMAIL_PROVIDER || '').trim().toLowerCase();
    const isProduction = process.env.NODE_ENV === 'production';

    if (provider === 'none') {
        throw new Error('EMAIL_PROVIDER=none is not allowed. Configure smtp or console.');
    }

    if (!provider) {
        if (isProduction) {
            throw new Error(
                'EMAIL_PROVIDER is required in production. Configure smtp (any SMTP server — a free mailbox provider or a self-hosted one).'
            );
        }
        return new ConsoleEmailProvider();
    }

    switch (provider) {
        case 'smtp': {
            if (!config.emailSmtpHost || !config.emailSmtpFrom) {
                throw new Error(
                    'SMTP config incomplete: EMAIL_SMTP_HOST and EMAIL_SMTP_FROM are required'
                );
            }
            return new SmtpEmailProvider({
                host: config.emailSmtpHost,
                port: config.emailSmtpPort,
                secure: config.emailSmtpSecure,
                startTls: config.emailSmtpStartTls,
                user: config.emailSmtpUser,
                password: config.emailSmtpPassword,
                from: config.emailSmtpFrom,
            });
        }
        case 'console':
            if (isProduction) throw Error('Console email delivery is disabled in production');
            return new ConsoleEmailProvider();

        default:
            throw new Error(`Unknown EMAIL_PROVIDER: ${provider}. Supported: smtp, console`);
    }
}

let emailProvider: EmailProvider | null = null;
let emailProviderResolved = false;

/**
 * The configured provider, created once.
 */
export function getEmailProvider(): EmailProvider {
    if (!emailProviderResolved) {
        emailProvider = createEmailProvider();
        emailProviderResolved = true;
    }
    return emailProvider as EmailProvider;
}

/**
 * Send a message through the configured provider.
 *
 * A failure is reported with the provider's own words — an SMTP server that
 * says "535 authentication failed" is far more useful to an operator than a
 * generic "email failed".
 */
export async function sendEmail(to: string, subject: string, body: string): Promise<void> {
    const provider = getEmailProvider();
    try {
        await provider.send(to, subject, body);
        logger.info({ to }, 'Email sent');
    } catch (error) {
        logger.error({ err: error, to }, 'Failed to send email');
        throw new Error(`Failed to send email: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
}

/**
 * Drop the cached provider.
 *
 * Only used by the test suite, which switches `EMAIL_PROVIDER` between
 * cases.
 */
export function resetEmailProvider(): void {
    emailProvider = null;
    emailProviderResolved = false;
}
