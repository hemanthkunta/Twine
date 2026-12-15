import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect, it, vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {ApiService} from '../src/services/api';
import {useDraft} from '../src/services/useDraft';

it('removes only its own synced revision and ignores late results after navigating', async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.useFakeTimers();
  const root = createRoot(document.createElement('div'));
  const restore = vi.fn();
  let draft!: ReturnType<typeof useDraft>;
  function Screen({chat, text}: {chat:string; text:string}) {
    draft = useDraft('alice', chat, text, restore);
    return null;
  }
  const render = (chat:string, text:string) => act(async () => {
    root.render(<Screen chat={chat} text={text} />);
  });
  const api = vi.spyOn(ApiService,'draft');
  try {
    await render('one','original');
    await act(async () => { draft.generate(); });
    api.mockResolvedValue({envelope:null});
    await act(async () => { await draft.run('Save'); });
    const envelope = api.mock.calls[0][1]!.envelope!;
    expect(envelope).toMatch(/^v1:/);
    await act(async () => { draft.sync(); });
    await render('one','');
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(api).toHaveBeenLastCalledWith('one',{previous:envelope, envelope:null});
    let complete!: (value:{envelope:string}) => void;
    api.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    await render('two','');
    await act(async () => { complete({envelope}); });
    expect(restore).not.toHaveBeenCalled();
    expect(draft.key).toBe('');
    expect(draft.automatic).toBe(false);
  } finally {
    await act(async () => { root.unmount(); });
    api.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
