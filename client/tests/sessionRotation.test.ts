import { afterEach, expect, it, vi } from 'vitest';
import { ApiService } from '../src/services/api';

const access = (id: string, version: number) =>
    'header.' + btoa(JSON.stringify({ session_id: id, version })) + '.signature';

afterEach(() => {
    ApiService.setToken(null, null);
    vi.unstubAllGlobals();
});

it('uses the rotation completed by another tab while waiting for the lock', async () => {
    ApiService.setToken(access('first', 1), 'old');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, run: () => Promise<string>) => {
        localStorage.setItem('auth_token', access('first', 2));
        localStorage.setItem('refresh_token', 'next');
        return run();
    } } });
    expect(await ApiService.refreshSession()).toBe(true);
    expect(ApiService.getRefreshToken()).toBe('next');
    expect(fetch).not.toHaveBeenCalled();
});

it('does not overwrite another session when a renewal completes late', async () => {
    ApiService.setToken(access('first', 1), 'old');
    vi.stubGlobal('fetch', async () => {
        ApiService.setToken(access('second', 1), 'other');
        return { ok: true, json: async () => ({ accessToken: access('first', 2), refreshToken: 'late' }) };
    });
    expect(await ApiService.refreshSession()).toBe(false);
    expect(ApiService.getRefreshToken()).toBe('other');
});
