/**
 * Retrying an inbound open.
 *
 * A Signal session is established by a *pre-key message*, and a plain
 * message can only be opened once that pre-key message has been processed.
 * The two travel as separate messages, and the client does not open them in a
 * guaranteed order:
 *
 * - the WebSocket dispatch hands a frame to its handler without waiting for
 *   the handler, so two frames are handled at the same time;
 * - the identity lookup that precedes an open is asynchronous, so the two
 *   opens reach the cipher in whatever order their lookups happen to finish.
 *
 * A plain message can therefore reach the cipher before the session exists.
 * libsignal then reports an opaque cipher error (`OperationError` in the
 * browser, a padding error in the phone's crypto backend) — the very same
 * ciphertext opens as soon as the session is there.
 *
 * The retry closes that window. It is bounded, and a message whose key was
 * already spent is never retried: its body is gone for good, and retrying
 * would only delay the placeholder.
 */

/** The wait before each attempt, in milliseconds. */
export const OPEN_RETRY_DELAYS_MS: readonly number[] = [200, 400, 800, 1000, 1000];

/**
 * Whether a failed open is worth another attempt.
 *
 * The failure that matters is "the session is not there yet". libsignal
 * reports it as an opaque cipher error, and the same ciphertext opens once
 * the session exists.
 *
 * A spent message key is a different failure: the body cannot be recovered,
 * so the attempt must not be repeated.
 */
export function isRetryableOpenError(err: unknown): boolean {
    const name = String((err as { name?: unknown })?.name ?? '');
    const message = String((err as { message?: unknown })?.message ?? err ?? '');

    // The key was already spent — the body is gone.
    if (name === 'MessageCounterError') return false;
    if (/counter was repeated|message key not found/i.test(message)) return false;

    // The session is not established yet.
    if (name === 'OperationError') return true;
    if (/operationerror|wrong padding/i.test(message)) return true;
    if (/no session|session not found/i.test(message)) return true;

    return false;
}

/**
 * Run an open, and run it again while the failure says "not yet".
 *
 * The wait happens *outside* whatever queue the open uses, so a message that
 * is waiting behind this one — the pre-key message that establishes the
 * session — can still be processed while this one waits.
 */
export async function openWithRetry<T>(
    open: () => Promise<T>,
    options?: {
        delays?: readonly number[];
        isRetryable?: (err: unknown) => boolean;
        sleep?: (ms: number) => Promise<void>;
    },
): Promise<T> {
    const delays = options?.delays ?? OPEN_RETRY_DELAYS_MS;
    const retryable = options?.isRetryable ?? isRetryableOpenError;
    const sleep =
        options?.sleep ??
        ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

    for (let attempt = 0; ; attempt++) {
        try {
            return await open();
        } catch (err) {
            const delay = delays[attempt];
            if (delay === undefined || !retryable(err)) throw err;
            await sleep(delay);
        }
    }
}
