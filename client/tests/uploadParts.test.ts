import { afterEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { ApiService } from '../src/services/api';

const size = 2 * 1024 * 1024;
const file = {base64Data:'A'.repeat(size + 4), fileName:'test.bin', mimeType:'application/octet-stream'};
afterEach(() => vi.unstubAllGlobals());

it('cancels a committed partial transfer without submitting another chunk', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const controller = new AbortController();
    const requests: Record<string,unknown>[] = [];
    vi.stubGlobal('fetch', async (_url:string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        requests.push(body);
        if (body.data) controller.abort();
        return new Response(JSON.stringify({ offset: body.data ? size : 0 }), {headers:{'Content-Type':'application/json'}});
    });
    await expect(ApiService.uploadMedia(file, {signal:controller.signal, progress:vi.fn()}))
        .rejects.toMatchObject({name:'AbortError'});
    expect(requests).toHaveLength(3);
    expect(requests[2]).toMatchObject({cancel:true, digest:requests[0].digest});
    expect(requests[2]).not.toHaveProperty('data');
});

it('does not transmit file content after an invalid resume checkpoint', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({offset:1}), {headers:{'Content-Type':'application/json'}}));
    vi.stubGlobal('fetch', fetcher);
    await expect(ApiService.uploadMedia(file)).rejects.toThrow('Invalid upload checkpoint');
    expect(fetcher).toHaveBeenCalledOnce();
});
