/**
 * The reconnect backoff of the mobile WebSocket client.
 *
 * A phone loses its network all the time — in a lift, on a train, behind a
 * firewall. The client has to reconnect, and it has to do it *politely*:
 * every failed attempt lengthens the delay, so a server that is down is not
 * hammered with a reconnect per second.
 *
 * Two defects are pinned down here:
 *
 *  1. The backoff was reset in `onopen` — as soon as the TCP connection was
 *     accepted. The server can still refuse the handshake right afterwards
 *     (`4001 Unauthorized`), and a refused handshake then started over with
 *     the shortest delay, forever. The reset belongs on the server's
 *     `auth:ack`, the only proof that the connection is really usable
 *     (the browser client does the same).
 *
 *  2. A reconnect that was waiting for a fresh token could not be
 *     cancelled: the user signed out during the await, the reconnect woke
 *     up and opened a socket nobody owns — a live, authenticated socket
 *     that also made the app report "your session ended" right after a
 *     deliberate logout.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ApiError } from '../src/services/api';
import WebSocketService from '../src/services/ws';
import * as SecureStore from 'expo-secure-store';
import { SessionService, pendingSendKey } from '../src/services/session';

/** The parts of a socket event the client looks at. */
interface SocketEvent {
  code?: number;
  reason?: string;
  message?: string;
}

/**
 * A WebSocket that the test drives by hand.
 *
 * The real socket opens, answers and closes on its own; here the test
 * decides when each of those happens, so a handshake refusal or a dead
 * network can be replayed exactly.
 */
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState: number = FakeWebSocket.CONNECTING;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  sent: string[] = [];
  closed = false;

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }

  /* --- what the server does to the socket --- */

  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({});
  }

  serverClose(code = 1006, reason = '') {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  serverError(detail: SocketEvent = {}) {
    this.onerror?.(detail);
  }

  serverMessage(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

const realWebSocket = (globalThis as any).WebSocket;

/** Everything the client logged while the test ran. */
const warnings: string[] = [];

/** The log of the client, as one text. */
function logged(): string {
  return warnings.join('\n');
}

describe('the reconnect backoff', () => {
  beforeEach(() => {
    SecureStore.setItem(pendingSendKey, '');
    FakeWebSocket.instances = [];
    warnings.length = 0;
    (globalThis as any).WebSocket = FakeWebSocket;
    jest.useFakeTimers();
    // No jitter: the delays are exactly 1.5 s, 2.25 s, 3.375 s, … — the
    // sequence the browser client uses (`1000 * 1.5^attempts`).
    jest.spyOn(Math, 'random').mockReturnValue(0);
    jest.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map((part) => String(part)).join(' '));
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    (globalThis as any).WebSocket = realWebSocket;
  });

  const handshake = {type:'auth:ack',payload:{user:{id:'alice'},send_status:true}};
  const replayHandshake = {...handshake,payload:{...handshake.payload,replay_acks:true}};
  const replay_id = 'replay_21234567-89ab-4cde-8000-123456789abc';

  it('confirms negotiated messages after acceptance and receipts independently', async () => {
    const service = new WebSocketService('ws://test/ws');
    let accept!: (value:boolean)=>void;
    service.on('chat:new_message',()=>new Promise<boolean>(resolve=>{ accept=resolve; }));
    service.on('chat:receipt_update',()=>true);
    service.connect('token','device',1,true);
    const socket=FakeWebSocket.instances[0];
    socket.serverOpen();
    expect(JSON.parse(socket.sent[0]).payload.replay_acks).toBe(true);
    socket.serverMessage(replayHandshake);
    socket.serverMessage({type:'chat:new_message',payload:{replay_id}});
    await jest.advanceTimersByTimeAsync(5);
    expect(socket.sent).toHaveLength(1);
    accept(true);
    await jest.advanceTimersByTimeAsync(5);
    socket.serverMessage({type:'chat:receipt_update',payload:{replay_id}});
    await jest.advanceTimersByTimeAsync(5);
    expect(socket.sent.slice(1).map(s=>JSON.parse(s))).toMatchObject([
      {type:'chat:replay_ack',payload:{replay_id,phase:'message'}},
      {type:'chat:replay_ack',payload:{replay_id,phase:'receipt'}},
    ]);
    service.disconnect();
  });

  it('sends canonical upload references and refuses foreign media addresses', () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token','device',1,true);
    const socket = FakeWebSocket.instances[0];
    socket.serverOpen();
    socket.serverMessage(handshake);
    const send = (media_url:string) => service.send('chat:send_message',{chat_id:'c',type:'VIDEO',media_url});
    expect(send('http://localhost:4000/uploads/movie.mp4')).toBe(true);
    expect(JSON.parse(socket.sent[socket.sent.length-1]).payload.media_url).toBe('/uploads/movie.mp4');
    const count = socket.sent.length;
    expect(send('https://other.invalid/uploads/movie.mp4')).toBe(false);
    expect(socket.sent.length).toBe(count);
    service.disconnect();
  });

  it('confirms only the requested revision and leaves rejected or unanswered edits unsent again', async () => {
    const service = new WebSocketService('ws://test/ws');
    const edit = {message_id:'m',chat_id:'c',ciphertext_payload:'revised',previous_ciphertext_payload:'old'};
    expect(await service.confirmEdit(edit)).toBe(false);
    service.connect('token','device',1,true);
    const socket = FakeWebSocket.instances[0];
    socket.serverOpen();
    socket.serverMessage(handshake);
    const rejected = service.confirmEdit(edit);
    const request = JSON.parse(socket.sent[socket.sent.length-1]).correlation_id;
    expect(request).toBeTruthy();
    const echo = (value:string) => socket.serverMessage({type:'chat:message_edited',
      payload:{message:{id:'m',chat_id:'c',ciphertext_payload:value}}});
    echo('another revision');
    socket.serverMessage({type:'error',correlation_id:request,payload:{code:'EDIT_FAILED'}});
    expect(await rejected).toBe(false);
    const accepted = service.confirmEdit(edit);
    socket.serverMessage({type:'error',correlation_id:'unrelated',payload:{code:'EDIT_FAILED'}});
    echo('revised');
    expect(await accepted).toBe(true);
    const unanswered = service.confirmEdit(edit);
    await jest.advanceTimersByTimeAsync(10001);
    expect(await unanswered).toBe(false);
    expect(socket.sent.filter(s=>JSON.parse(s).type==='chat:edit_message')).toHaveLength(3);
    service.disconnect();
  });

  it('withholds replay confirmation on legacy gateways, storage failure and socket replacement', async () => {
    const service = new WebSocketService('ws://test/ws');
    const event={type:'chat:new_message',payload:{replay_id}};
    let accept!: (value:boolean)=>void;
    const handler=jest.fn<()=>Promise<boolean>>()
      .mockResolvedValueOnce(true).mockRejectedValueOnce(Error('storage unavailable'))
      .mockImplementationOnce(()=>new Promise(resolve=>{accept=resolve;}));
    service.on(event.type,handler);
    service.connect('token','device',1,true);
    const first=FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverMessage(handshake);
    first.serverMessage(event);
    await jest.advanceTimersByTimeAsync(5);
    first.serverMessage(replayHandshake);
    first.serverMessage(event);
    first.serverMessage(event);
    first.serverClose();
    await jest.advanceTimersByTimeAsync(1500);
    const second=FakeWebSocket.instances[1];
    second.serverOpen();
    second.serverMessage(replayHandshake);
    accept(true);
    await jest.advanceTimersByTimeAsync(5);
    expect(first.sent).toHaveLength(1);
    expect(second.sent).toHaveLength(1);
    service.disconnect();
  });
  const draft = {temp_id:'temp-1',chat_id:'room',content:'private',ciphertext_payload:'sealed'};
  function openForSend() {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token','device',1);
    const socket = FakeWebSocket.instances[0];
    socket.serverOpen();
    socket.serverMessage(handshake);
    service.send('chat:send_message',draft);
    return {service,socket};
  }

  function restart(url = 'ws://test/ws', device = 'device') {
    jest.clearAllTimers();
    const service = new WebSocketService(url);
    service.connect('renewed', device, 1);
    const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    socket.serverOpen();
    return {service, socket};
  }

  it('recovers only identifiers on cold start and retires the reference after confirmation', async () => {
    const original = JSON.parse(openForSend().socket.sent[1]).payload;
    const saved = SecureStore.getItem(pendingSendKey)!;
    expect(saved).toContain(original.request_id);
    expect(saved).not.toMatch(/private|sealed|token/);
    const {socket} = restart();
    await jest.advanceTimersByTimeAsync(6000);
    expect(socket.sent).toHaveLength(1);
    socket.serverMessage(handshake);
    await jest.advanceTimersByTimeAsync(200);
    expect(socket.sent.slice(1).map(s => JSON.parse(s).payload)).toEqual([
      {chat_id:'room',temp_id:'temp-1',request_id:original.request_id},
    ]);
    expect(JSON.parse(socket.sent[1]).type).toBe('chat:send_status');
    socket.serverMessage({type:'chat:message_ack',payload:{chat_id:'room',temp_id:'temp-1',message_id:'m'}});
    expect(SecureStore.getItem(pendingSendKey)).toBe('');
  });

  it.each(['expired','logout','account','device','server','corrupt'])('drops %s references at restart', async reason => {
    openForSend();
    if (reason === 'logout') await SessionService.clear();
    if (reason === 'corrupt') SecureStore.setItem(pendingSendKey, '{');
    const {socket} = restart(reason === 'server' ? 'ws://other/ws' : undefined,
      reason === 'device' ? 'other' : undefined);
    if (reason === 'expired') jest.setSystemTime(Date.now()+300001);
    socket.serverMessage(reason === 'account' ?
      {type:'auth:ack',payload:{user:{id:'bob'},send_status:true}} : handshake);
    await jest.advanceTimersByTimeAsync(6000);
    expect(socket.sent).toHaveLength(1);
    expect(SecureStore.getItem(pendingSendKey)).toBe('');
  });

  it('reconciles a lost ack after authentication without repeating the message body', async () => {
    const {service,socket} = openForSend();
    const original = JSON.parse(socket.sent[1]);
    expect(original.payload.request_id).toMatch(/^[0-9a-f-]{36}$/);
    socket.serverClose();
    await jest.advanceTimersByTimeAsync(1500);
    const next = FakeWebSocket.instances[1];
    next.serverOpen();
    await jest.advanceTimersByTimeAsync(5000);
    expect(next.sent).toHaveLength(1);
    next.serverMessage(handshake);
    await jest.advanceTimersByTimeAsync(150);
    expect(JSON.parse(next.sent[1])).toMatchObject({type:'chat:send_status'});
    expect(JSON.parse(next.sent[1]).payload).toEqual({
      chat_id:'room',temp_id:'temp-1',request_id:original.payload.request_id,
    });
    next.serverMessage({type:'chat:message_ack',payload:{chat_id:'room',temp_id:'temp-1',message_id:'m'}});
    next.serverClose();
    await jest.advanceTimersByTimeAsync(1500);
    const third = FakeWebSocket.instances[2];
    third.serverOpen();
    third.serverMessage(handshake);
    await jest.advanceTimersByTimeAsync(6000);
    expect(third.sent).toHaveLength(1);
    service.disconnect();
  });

  it('checks once before the failure deadline and expires outstanding references', async () => {
    const {service,socket} = openForSend();
    await jest.advanceTimersByTimeAsync(5000);
    expect(JSON.parse(socket.sent[2]).type).toBe('chat:send_status');
    await jest.advanceTimersByTimeAsync(300000);
    socket.serverMessage(handshake);
    await jest.advanceTimersByTimeAsync(1000);
    expect(socket.sent).toHaveLength(3);
    service.disconnect();
  });

  it('does not carry references to another account or an older gateway', async () => {
    const {service,socket} = openForSend();
    socket.serverMessage({...handshake,payload:{user:{id:'bob'},send_status:true}});
    await jest.advanceTimersByTimeAsync(6000);
    expect(socket.sent).toHaveLength(2);
    service.disconnect();
    service.connect('other','device',1);
    const next = FakeWebSocket.instances[1];
    next.serverOpen();
    next.serverMessage({type:'auth:ack',payload:{user:{id:'bob'}}});
    service.send('chat:send_message',draft);
    expect(JSON.parse(next.sent[1]).payload).toEqual(draft);
    await jest.advanceTimersByTimeAsync(6000);
    expect(next.sent).toHaveLength(2);
    service.disconnect();
  });

  it('grows the delay while the server refuses the handshake (4001)', async () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);

    // The TCP connection is accepted, the handshake is refused.
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(4001, 'Unauthorized');

    // First retry: after 1.5 s.
    await jest.advanceTimersByTimeAsync(1499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // Second refusal: the delay grows to 2.25 s.
    const second = FakeWebSocket.instances[1];
    second.serverOpen();
    second.serverClose(4001, 'Unauthorized');
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    // Third refusal: 3.375 s.
    const third = FakeWebSocket.instances[2];
    third.serverOpen();
    third.serverClose(4001, 'Unauthorized');
    await jest.advanceTimersByTimeAsync(3374);
    expect(FakeWebSocket.instances).toHaveLength(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(4);
  });

  it('grows the delay when the connection itself fails (no socket at all)', async () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);

    // The network is gone: the socket never opens, it only errors and closes.
    const first = FakeWebSocket.instances[0];
    first.serverError({ message: 'Network request failed' });
    first.serverClose(1006, '');

    await jest.advanceTimersByTimeAsync(1499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // The second attempt fails as well — the delay has to grow.
    FakeWebSocket.instances[1].serverClose(1006, '');
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it('starts the delay over only after the server acknowledges the handshake', async () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);

    // Two failures without an acknowledgement: the delay grows 1.5 s → 2.25 s.
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');
    await jest.advanceTimersByTimeAsync(1500);

    const second = FakeWebSocket.instances[1];
    second.serverOpen();
    second.serverClose(1006, 'Network error');
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    // Now the server acknowledges the handshake.
    const third = FakeWebSocket.instances[2];
    third.serverOpen();
    third.serverMessage({ seq: 1, type: 'auth:ack', payload: { user: { id: 'usr_1' } } });
    third.serverClose(1006, 'Network error');

    // The delay starts over: 1.5 s instead of 3.375 s.
    await jest.advanceTimersByTimeAsync(1499);
    expect(FakeWebSocket.instances).toHaveLength(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(4);
  });

  it('logs the close code and the reason of a refused handshake', () => {
    const service = new WebSocketService('ws://test/ws');
    const disconnects: (string | undefined)[] = [];
    service.onDisconnect((reason) => disconnects.push(reason));

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(4001, 'Unauthorized');

    expect(logged()).toContain('4001');
    expect(logged()).toContain('Unauthorized');
    expect(disconnects.join(' ')).toContain('4001');
    // The token must never end up in the log.
    expect(logged()).not.toContain('token');
  });
  it('logs the code of an error event', () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);
    FakeWebSocket.instances[0].serverError({ code: 4001, reason: 'Unauthorized' });

    expect(logged()).toContain('4001');
    expect(logged()).toContain('Unauthorized');
  });

  it('does not open a socket when the service is disconnected during the token renewal', async () => {
    const service = new WebSocketService('ws://test/ws');
    let release: (token: string) => void = () => {};
    service.setTokenProvider(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');

    // The reconnect starts and waits for a fresh token.
    await jest.advanceTimersByTimeAsync(1500);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // The user signs out while the token is being renewed.
    service.disconnect();
    release('a-fresh-token');
    await jest.advanceTimersByTimeAsync(0);

    // No socket may be opened after the logout.
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('does not report an expired session when the logout happened during the renewal', async () => {
    const service = new WebSocketService('ws://test/ws');
    let fail: (reason: Error) => void = () => {};
    service.setTokenProvider(
      () =>
        new Promise<string>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const expired: Error[] = [];
    service.onSessionExpired((reason) => expired.push(reason));

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');

    await jest.advanceTimersByTimeAsync(1500);

    // The user signs out, and the renewal then fails with a 401.
    service.disconnect();
    fail(new ApiError('Invalid or revoked refresh token', 401));
    await jest.advanceTimersByTimeAsync(0);

    expect(expired).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('keeps retrying when the network fails but the session is alive', async () => {
    const service = new WebSocketService('ws://test/ws');
    let renewals = 0;
    service.setTokenProvider(() => {
      renewals++;
      // The first renewal fails with a temporary problem, the second works.
      if (renewals === 1) return Promise.reject(new ApiError('Bad Gateway', 502));
      return Promise.resolve('a-fresh-token');
    });
    const expired: Error[] = [];
    service.onSessionExpired((reason) => expired.push(reason));

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');

    await jest.advanceTimersByTimeAsync(1500);

    // A temporary problem is not the end of the session — and the client
    // keeps trying (the next attempt is 2.25 s later).
    expect(expired).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});
