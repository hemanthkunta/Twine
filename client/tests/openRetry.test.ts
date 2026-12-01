import { describe, expect, it } from 'vitest';
import {
    OPEN_RETRY_DELAYS_MS,
    isRetryableOpenError,
    openWithRetry
} from '../src/services/openRetry';

describe('inbound open retry', () => {
    it('retries the cipher errors that mean "the session is not there yet"', () => {
        expect(isRetryableOpenError({ name: 'OperationError', message: '' })).toBe(true);
        expect(isRetryableOpenError(new Error('aes/pcks5: wrong padding'))).toBe(true);
        expect(isRetryableOpenError(new Error('No session found'))).toBe(true);
        expect(isRetryableOpenError(new Error('session not found'))).toBe(true);
    });

    it('never retries a message whose key was already spent', () => {
        // The body of a spent key is gone for good — retrying would only
        // delay the placeholder.
        expect(
            isRetryableOpenError({
                name: 'MessageCounterError',
                message: 'Message key not found. The counter was repeated.'
            })
        ).toBe(false);
        expect(isRetryableOpenError(new Error('counter was repeated'))).toBe(false);
        expect(isRetryableOpenError(new Error('message key not found'))).toBe(false);
    });

    it('does not retry an error that says nothing about the session', () => {
        expect(isRetryableOpenError(new Error('network unreachable'))).toBe(false);
        expect(isRetryableOpenError(new TypeError('x is not a function'))).toBe(false);
        expect(isRetryableOpenError(undefined)).toBe(false);
    });

    it('runs the open again while the failure says "not yet"', async () => {
        let attempts = 0;
        const result = await openWithRetry(
            async () => {
                attempts++;
                if (attempts < 3) {
                    throw Object.assign(new Error('boom'), { name: 'OperationError' });
                }
                return 'opened';
            },
            { delays: [0, 0, 0] }
        );

        expect(result).toBe('opened');
        expect(attempts).toBe(3);
    });

    it('gives up once the delays are exhausted', async () => {
        let attempts = 0;
        await expect(
            openWithRetry(
                async () => {
                    attempts++;
                    throw Object.assign(new Error('boom'), { name: 'OperationError' });
                },
                { delays: [0, 0] }
            )
        ).rejects.toThrow('boom');
        expect(attempts).toBe(3);
    });

    it('stops at the first failure that is not retryable', async () => {
        let attempts = 0;
        await expect(
            openWithRetry(
                async () => {
                    attempts++;
                    throw Object.assign(new Error('counter was repeated'), {
                        name: 'MessageCounterError'
                    });
                },
                { delays: [0, 0, 0] }
            )
        ).rejects.toThrow(/counter was repeated/);
        expect(attempts).toBe(1);
    });

    it('waits between the attempts, not inside them', async () => {
        // The wait has to happen *outside* whatever queue the open uses,
        // otherwise the pre-key message waiting behind it could never be
        // processed and the retry could never succeed.
        const waits: number[] = [];
        let attempts = 0;

        await openWithRetry(
            async () => {
                attempts++;
                if (attempts < 2) {
                    throw Object.assign(new Error('boom'), { name: 'OperationError' });
                }
                return 'opened';
            },
            {
                delays: [200, 400],
                sleep: async (ms) => {
                    waits.push(ms);
                }
            }
        );

        expect(waits).toEqual([200]);
    });

    it('has a bounded default schedule', () => {
        expect(OPEN_RETRY_DELAYS_MS.length).toBeGreaterThan(0);
        expect(Math.max(...OPEN_RETRY_DELAYS_MS)).toBeLessThanOrEqual(1000);
        expect(OPEN_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(5000);
    });
});
