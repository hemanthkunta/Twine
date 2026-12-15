import React from 'react';
import { expect, it, jest } from '@jest/globals';
import { webcrypto } from 'node:crypto';
import { act, render } from '@testing-library/react-native';
import api from '../src/services/api';
import { useDraft } from '../src/services/useDraft';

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
    await view.rerender(<Screen chat="wrong" value="" />);
    await act(async () => { await draft.run('Restore'); });
    expect(restore).not.toHaveBeenCalled();
    await view.rerender(<Screen chat="chat" value="" />);
    await act(async () => { await draft.run('Restore'); });
    expect(restore).toHaveBeenCalledWith(text);
  } finally { call.mockRestore(); }
});
