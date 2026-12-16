import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {webcrypto} from 'node:crypto';
import {it,expect,vi} from 'vitest';
import {ApiService} from '../src/services/api';
import {QualityTransfer} from '../src/components/QualityTransfer';
import {openQuality} from '../src/services/useDraft';

it('publishes a fixed-size encrypted preference and hides the key on account change',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  const request = vi.spyOn(ApiService,'preferences').mockResolvedValue({envelope:null});
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (user:string)=>act(async()=>{root.render(<QualityTransfer user={user} quality="Compact" apply={()=>{}}/>);});
  const click = (name:string)=>act(async()=>{Array.from(host.querySelectorAll('button')).find(b=>b.textContent===name)!.click();});
  try {
    await render('alice');
    await click('Generate key');
    const key = host.querySelector('input')!.value;
    await act(async()=>{
      Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='Save')!.click();
      await vi.waitFor(()=>expect(request).toHaveBeenCalledTimes(1));
    });
    const payload = request.mock.calls[0][0]!;
    expect(payload.previous).toBeNull();
    expect(payload.envelope).toMatch(/^p1:[a-f0-9]{58}$/);
    expect(await openQuality('alice',key,payload.envelope!)).toBe(0);
    await render('bob');
    expect(host.querySelector('input')!.value).toBe('');
  } finally {
    await act(async()=>{root.unmount();});
    request.mockRestore();
    vi.unstubAllGlobals();
  }
});
