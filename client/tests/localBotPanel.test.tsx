import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {LocalBotPanel} from '../src/components/LocalBotPanel';
import {ApiService} from '../src/services/api';

vi.mock('../src/services/api',()=>({ApiService:{localBot:vi.fn()}}));
it('requires explicit consent and hides commands after revocation',async()=>{
  const api=vi.mocked(ApiService.localBot);
  api.mockResolvedValueOnce(null).mockResolvedValueOnce({expires:Date.now()+60000}).mockResolvedValueOnce(null);
  const div=document.createElement('div');
  const root=createRoot(div);
  try {
    await act(async()=>root.render(<LocalBotPanel/>));
    expect(div.querySelector('input')).toBeNull();
    await act(async()=>div.querySelector('button')!.click());
    expect(div.querySelector('input')).toBeTruthy();
    await act(async()=>div.querySelector('button')!.click());
    expect(div.querySelector('input')).toBeNull();
    expect(api.mock.calls.map(args=>args[0])).toEqual(['GET','PUT','DELETE']);
  } finally {await act(async()=>root.unmount());}
});
