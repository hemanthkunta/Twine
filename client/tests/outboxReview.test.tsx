import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, expect, it, vi} from 'vitest';
import {OutboxReview} from '../src/components/OutboxReview';
import {meshService} from '../src/services/mesh';
const {storage, socket} = vi.hoisted(() => ({
  storage: {getOutbox:vi.fn(), updateOutbox:vi.fn()},
  socket: {sendOwner:'alice' as string | undefined, send:vi.fn()},
}));
vi.mock('../src/services/storage',()=>({offlineStorage:storage}));
vi.mock('../src/services/ws',()=>({wsClient:socket}));
const row = {owner:'alice', id:'temp', chat_id:'chat', request_id:'ref', content:'private', is_plaintext:true, created_at:'2026-01-01'};
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  socket.sendOwner='alice';
});

it('releases the claim if the owner disconnects before send', async () => {
  storage.getOutbox.mockResolvedValue([row]);
  storage.updateOutbox.mockImplementation(async () => { socket.sendOwner=undefined; return true; });
  expect(await meshService.flushOutbox()).toBe(0);
  expect(storage.updateOutbox.mock.calls.map(call=>call[3])).toEqual(['claim','unsent']);
  expect(socket.send).not.toHaveBeenCalled();
});

it('never releases an ambiguous send for automatic retransmission', async () => {
  storage.getOutbox.mockResolvedValue([row]);
  storage.updateOutbox.mockResolvedValue(true);
  vi.spyOn(console,'error').mockImplementation(()=>{});
  socket.send.mockImplementation(()=>{throw Error('closed');});
  await meshService.flushOutbox();
  expect(storage.updateOutbox).toHaveBeenCalledTimes(1);
  expect(storage.updateOutbox).toHaveBeenCalledWith('temp','alice','ref','claim');
});

it('shows only owned entries, requests status without content and requires confirmation for discard', async () => {
  storage.getOutbox.mockResolvedValue([{...row,submitted:true},{...row,owner:'bob',id:'foreign'},
    {...row,owner:undefined,id:'orphan'},{...row,id:'old',request_id:undefined}]);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => {root.render(<OutboxReview owner="alice"/>);});
    expect(host.querySelectorAll('time')).toHaveLength(2);
    expect(host.textContent).not.toContain('private');
    const click = (label:string) => act(async () => {
      Array.from(host.querySelectorAll('button')).find(b=>b.textContent===label)!.click();
    });
    await click('Check delivery');
    expect(socket.send).toHaveBeenCalledWith('chat:send_status',{temp_id:'temp',chat_id:'chat',request_id:'ref'});
    const confirm = vi.spyOn(window,'confirm').mockReturnValue(false);
    await click('Discard older entry');
    expect(storage.updateOutbox).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await click('Discard older entry');
    expect(storage.updateOutbox).toHaveBeenCalledWith('old','alice',undefined,'discard-legacy');
  } finally { await act(async()=>{root.unmount();}); }
});
