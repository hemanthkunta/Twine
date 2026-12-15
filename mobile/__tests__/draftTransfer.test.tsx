import React from 'react';
import { expect, it, jest } from '@jest/globals';
import { webcrypto } from 'node:crypto';
import { act, render } from '@testing-library/react-native';
import api from '../src/services/api';
import { useDraft } from '../src/services/useDraft';

it('syncs encrypted edits, polls an empty composer and pauses on stale writes', async () => {
  jest.useFakeTimers();
  const call = jest.spyOn(api, 'call');
  let draft!: ReturnType<typeof useDraft>;
  const restore = jest.fn();
  function Screen({value, chat = 'chat'}: {value:string; chat?:string}) {
    draft = useDraft('alice', chat, value, restore);
    return null;
  }
  const tick = async (ms:number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  try {
    const view = await render(<Screen value="private" />);
    await act(async () => { draft.generate(); });
    const key = draft.key;
    call.mockResolvedValueOnce({ok:true});
    await act(async () => { draft.sync(); });
    await tick(1499);
    expect(call).not.toHaveBeenCalled();
    await tick(1);
    const envelope = call.mock.calls[0][2].envelope;
    expect(envelope).toMatch(/^v1:/);
    expect(JSON.stringify(call.mock.calls)).not.toContain('private');
    await view.rerender(<Screen value="" chat="other" />);
    expect(draft.automatic).toBe(false);
    await view.rerender(<Screen value="" />);
    await act(async () => { draft.change(key); });
    call.mockResolvedValueOnce({envelope});
    await act(async () => { draft.sync(); });
    await tick(1500);
    expect(restore).toHaveBeenCalledWith('private');
    await view.rerender(<Screen value="local edit" />);
    call.mockRejectedValueOnce(new Error('409'));
    await tick(1500);
    expect(call.mock.calls[2][2].previous).toBe(envelope);
    expect(draft.automatic).toBe(false);
    expect(restore).toHaveBeenCalledTimes(1);
    await tick(20000);
    expect(call).toHaveBeenCalledTimes(3);
  } finally {
    call.mockRestore();
    jest.useRealTimers();
  }
});

it('exchanges authenticated Unicode drafts with WebCrypto and rejects another chat', async () => {
  let draft!: ReturnType<typeof useDraft>;
  const restore = jest.fn();
  const text = 'hello 🌍\nनमस्ते';
  function Screen({ chat, value }: { chat: string; value: string }) {
    draft = useDraft('alice', chat, value, restore);
    return null;
  }
  const call = jest.spyOn(api, 'call');
  try {
    const view = await render(<Screen chat="chat" value={text} />);
    await act(async () => { draft.generate(); });
    const key = await webcrypto.subtle.importKey('raw', Buffer.from(draft.key, 'hex'), 'AES-GCM', false, ['encrypt','decrypt']);
    const additionalData = Buffer.from(JSON.stringify(['twine-draft-v1','alice','chat']));
    call.mockResolvedValueOnce({ ok: true });
    await act(async () => { await draft.run('Save'); });
    const encoded = call.mock.calls[0][2].envelope;
    const bytes = Buffer.from(encoded.slice(3), 'hex');
    const plain = await webcrypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(0,12), additionalData}, key, bytes.subarray(12));
    expect(Buffer.from(plain).toString()).toBe(text);
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const encrypted = await webcrypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,Buffer.from(text));
    const envelope = 'v1:' + Buffer.from(iv).toString('hex') + Buffer.from(encrypted).toString('hex');
    call.mockResolvedValue({ envelope });
    const transferKey = draft.key;
    await view.rerender(<Screen chat="wrong" value="" />);
    expect(draft.key).toBe('');
    await act(async () => { draft.change(transferKey); });
    await act(async () => { await draft.run('Restore'); });
    expect(restore).not.toHaveBeenCalled();
    await view.rerender(<Screen chat="chat" value="" />);
    await act(async () => { draft.change(transferKey); });
    await act(async () => { await draft.run('Restore'); });
    expect(restore).toHaveBeenCalledWith(text);
  } finally { call.mockRestore(); }
});
