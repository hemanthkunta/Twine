import {expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, render} from '@testing-library/react-native';
import {webcrypto} from 'node:crypto';
import api from '../src/services/api';
import {createSettingsKey, openQuality, sealQuality} from '../src/services/useDraft';
import {useQualityTransfer} from '../src/services/useQualityTransfer';

it('interoperates with browser AES-GCM and rejects wrong accounts and damaged settings', async()=>{
  const key = createSettingsKey();
  const sealed = await sealQuality('alice',key,2);
  const bytes = Buffer.from(sealed.slice(3),'hex');
  const secret = await webcrypto.subtle.importKey('raw',Buffer.from(key,'hex'),'AES-GCM',false,['decrypt','encrypt']);
  const params = {name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:Buffer.from(JSON.stringify(['twine-quality-v1','alice']))};
  const plain = await webcrypto.subtle.decrypt(params,secret,bytes.subarray(12));
  expect([...new Uint8Array(plain)]).toEqual([2]);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const data = await webcrypto.subtle.encrypt({...params,iv},secret,Uint8Array.of(1));
  const browser = 'p1:'+Buffer.from(iv).toString('hex')+Buffer.from(data).toString('hex');
  expect(await openQuality('alice',key,browser)).toBe(1);
  await expect(openQuality('bob',key,browser)).rejects.toThrow();
  await expect(openQuality('alice',createSettingsKey(),browser)).rejects.toThrow();
  await expect(openQuality('alice',key,browser.slice(0,-1))).rejects.toThrow();
});

it('previews before applying and drops stale revisions on conflict',async()=>{
  const call = jest.spyOn(api,'call');
  const apply = jest.fn(async (_value:string)=>{});
  let transfer!: ReturnType<typeof useQualityTransfer>;
  function Screen() {
    transfer = useQualityTransfer({user:'alice',quality:'Compact',apply});
    return null;
  }
  try {
    await render(<Screen/>);
    const key = createSettingsKey();
    const envelope = await sealQuality('alice',key,2);
    await act(async()=>{transfer.change(key);});
    call.mockResolvedValueOnce({envelope});
    await act(async()=>{await transfer.run('Check');});
    expect(transfer.remote).toBe('High');
    expect(apply).not.toHaveBeenCalled();
    await act(async()=>{await transfer.run('Apply');});
    expect(apply).toHaveBeenCalledWith('High');
    call.mockRejectedValueOnce(new Error('409'));
    await act(async()=>{await transfer.run('Save');});
    expect(call.mock.calls[1][2].previous).toBe(envelope);
    expect(JSON.stringify(call.mock.calls)).not.toContain(key);
    expect(JSON.stringify(call.mock.calls)).not.toContain('Compact');
    expect(transfer.remote).toBeUndefined();
    await act(async()=>{await transfer.run('Remove');});
    expect(call).toHaveBeenCalledTimes(2);
  } finally { call.mockRestore(); }
});
