import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppProvider, useApp } from '../src/context/AppContext';
import { SessionService } from '../src/services/session';
import OfflineStorageService from '../src/services/offlineStorage';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

/**
 * A message must never be lost without a word.
 *
 * The phone used to answer a dead socket with a `console.warn` and carry on:
 * the optimistic bubble was added, the frame was dropped on the floor, and the
 * bubble sat there with a tick next to it — claiming a delivery that never
 * happened. The user had no way to tell: no error, no spinner that stopped,
 * no red cross. The message was simply gone.
 *
 * The browser had two answers to this and the phone had none:
 *
 *  - a send made while the socket was **closed** is queued in the browser's
 *    outbox and marked `QUEUED`,
 *  - a send whose acknowledgement never arrives is marked `FAILED` after ten
 *    seconds.
 *
 * The phone has no outbox — a queued message would have to be re-sealed for
 * every recipient — so it takes the honest half: the send is **refused**
 * before the body is sealed, the composer keeps the text, and the user is
 * told. A send that does leave the device but is never acknowledged is marked
 * as failed instead of pretending to be sent.
 *
 * These checks drive the real app context with a socket the test drives by
 * hand, and the real `WebSocketService` for the transport contract.
 */

/** The state of the mocked socket — the test drives it. */
interface SocketState {
  /** Is the socket open? */
  connected: boolean;
  /** Did the frame leave the device? */
  frameSent: boolean;
  /** The frames the socket received. */
  frames: Array<{ type: string; payload: any }>;
  /** The handlers the app registered, by frame type. */
  handlers: Map<string, Array<(frame: any) => void>>;
}

function socketState(): SocketState {
  return (globalThis as any).__offlineSendSocket as SocketState;
}

jest.mock('../src/services/ws', () => {
  class MockWebSocketService {
    connect() {}
    disconnect() {}
    setTokenProvider() {}
    onSessionExpired() {}
    onConnect() {}
    onDisconnect() {}
    getIsConnected() {
      return (globalThis as any).__offlineSendSocket.connected;
    }
    /** The service's own answer: is the socket open? */
    get connected() {
      return (globalThis as any).__offlineSendSocket.connected;
    }
    on(type: string, handler: (frame: any) => void) {
      const registry = (globalThis as any).__offlineSendSocket
        .handlers as Map<string, Array<(frame: any) => void>>;
      const list = registry.get(type) ?? [];
      list.push(handler);
      registry.set(type, list);
      return () => {
        const current = registry.get(type) ?? [];
        registry.set(
          type,
          current.filter((h) => h !== handler),
        );
      };
    }
    send(type: string, payload: any = {}) {
      const state = (globalThis as any).__offlineSendSocket as SocketState;
      if (!state.frameSent) return false;
      state.frames.push({ type, payload });
      return true;
    }
  }
  return { __esModule: true, default: MockWebSocketService };
});

jest.mock('../src/services/device', () => {
  const record = { wsDeviceId: 'ws-device-1', e2eeDeviceId: 7 };
  const impl = {
    getDeviceRecord: jest.fn(async () => record),
    getInstallId: jest.fn(async () => 'install-1'),
    rotateInstallId: jest.fn(async () => 'install-1'),
    ensureE2eeDeviceId: jest.fn(async () => 7),
  };
  return { __esModule: true, DeviceService: impl, default: impl };
});

/**
 * The key publication fails the way it failed on the real phone.
 *
 * The phone hit "Cannot read property 'reload' of undefined" — the Expo Go
 * development runtime's fallback for a chunk it could not fetch — and the
 * banner showed that raw exception. The publication is the encryption
 * subsystem's own business, so it is stubbed here to fail with exactly that
 * message; what the phone does with it is the point of the check.
 */
jest.mock('../src/services/e2ee', () => {
  const actual = jest.requireActual('../src/services/e2ee') as any;
  class E2EEServiceUnderTest extends actual.E2EEService {}
  E2EEServiceUnderTest.ensureIdentityPublished = async () => {
    throw new Error("Cannot read property 'reload' of undefined");
  };
  return { ...actual, E2EEService: E2EEServiceUnderTest };
});

const ALICE = {
  id: 'usr_alice_001',
  username: 'alice',
  display_name: 'Alice',
  phone_number: '+15550000001',
  avatar_url: null,
  bio: '',
  created_at: '2026-01-01T00:00:00.000Z',
};

// Supply the sender chain locally so ACK tests exercise the real encryption path
// even though this fixture simulates an unavailable identity directory.
jest.mock('../src/services/e2eeGroup.service', () => {
  const actual = jest.requireActual('../src/services/e2eeGroup.service') as any;
  const { SignalStore } = jest.requireActual('../src/services/signalStore') as any;
  class LocalGroup extends actual.GroupE2EEService {
    static async ensureKeysForChat(chat: any, user: string) {
      if (!this.isGroupChat(chat) || await SignalStore.getGroupSelfState(chat.id)) return;
      await SignalStore.putGroupSelfState(chat.id, {
        chainKeyHex: '37'.repeat(32), iteration: 0, distributedTo: [user], sentKeys: {},
      });
    }
  }
  return { ...actual, default: LocalGroup, GroupE2EEService: LocalGroup };
});

const SAVED_CHAT = {
  id: 'saved_usr_alice_001',
  type: 'SAVED',
  title: 'Saved Messages',
  is_saved_messages: true,
  peer_user: undefined,
  is_e2ee: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  member_count: 1,
  unread_count: 0,
};

describe('the transport contract of the socket', () => {
  /**
   * The real service, not the mock: the answer has to come from the code
   * that actually hands a frame to the socket.
   */
  const RealWebSocketService = (jest.requireActual('../src/services/ws') as any)
    .default;

  const realWebSocket = (globalThis as any).WebSocket;

  beforeEach(() => {
    // The real service asks the global `WebSocket` for its `OPEN` constant.
    (globalThis as any).WebSocket = { OPEN: 1 };
  });

  afterEach(() => {
    (globalThis as any).WebSocket = realWebSocket;
  });

  it('says that a frame did not leave the device when there is no socket', () => {
    const service = new RealWebSocketService('ws://test/ws');
    // The old answer was `void` — the caller could not tell a delivered
    // frame from a dropped one.
    expect(service.send('chat:send_message', { chat_id: 'c' })).toBe(false);
  });

  it('says that a frame left the device when the socket is open', () => {
    const service = new RealWebSocketService('ws://test/ws');
    const sent: string[] = [];
    (service as any).ws = {
      readyState: 1,
      send: (data: string) => sent.push(data),
    };
    expect(service.send('chat:send_message', { chat_id: 'c' })).toBe(true);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]).type).toBe('chat:send_message');
  });

  it('says that a frame did not leave the device when the socket is closed', () => {
    const service = new RealWebSocketService('ws://test/ws');
    (service as any).ws = {
      readyState: 3,
      send: () => {
        throw new Error('a closed socket must not be written to');
      },
    };
    expect(service.send('chat:send_message', { chat_id: 'c' })).toBe(false);
  });
});

describe('a message that cannot leave the phone', () => {
  let server: FakeServer;

  const expiredToken = (() => {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const header = encode({ alg: 'HS256', typ: 'JWT' });
    const payload = encode({
      sub: ALICE.id,
      exp: Math.floor(Date.now() / 1000) - 3600,
    });
    return `${header}.${payload}.signature`;
  })();

  beforeEach(() => {
    (globalThis as any).__offlineSendSocket = {
      connected: true,
      frameSent: true,
      frames: [],
      handlers: new Map(),
    } satisfies SocketState;
    resetSecureStore();
    server = new FakeServer();
    server.install();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function renderApp() {
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats: [SAVED_CHAT],
      total: 1,
      has_more: false,
    });
    server.reply('POST', '/auth/refresh', 200, {
      user: ALICE,
      token: 'fresh-access-token',
      refreshToken: 'fresh-refresh-token',
    });
    await SessionService.save({
      user: ALICE as any,
      token: expiredToken,
      refreshToken: 'refresh-token',
    });

    let latest: ReturnType<typeof useApp> | null = null;
    function Probe() {
      latest = useApp();
      return null;
    }
    render(
      <AppProvider>
        <Probe />
      </AppProvider>,
    );
    await waitFor(() => {
      expect(latest).not.toBeNull();
    });
    await waitFor(() => {
      expect(latest!.state.user?.id).toBe(ALICE.id);
    });
    return () => latest!;
  }

  /** The messages of the saved-messages chat. */
  function bubbles(ctx: ReturnType<typeof useApp>) {
    return ctx.state.messages[SAVED_CHAT.id] ?? [];
  }

  it('refreshes the chat list once for a burst of group invitations', async () => {
    const ctx = await renderApp();
    await act(async () => { await ctx().loadChats(); });
    const path = '/chats?limit=100&offset=0';
    const before = server.requestsFor('GET',path).length;
    const invited = {...SAVED_CHAT,id:'new_group',type:'SUPERGROUP',title:'Invitation',is_saved_messages:false};
    server.reply('GET',path,200,{chats:[SAVED_CHAT,invited],total:2,has_more:false});
    const handler = socketState().handlers.get('chat:created')![0];
    const event = {type:'chat:created',payload:{chat_id:'new_group'}};
    await act(async () => { await Promise.all([handler(event),handler(event)]); });
    expect(server.requestsFor('GET',path)).toHaveLength(before+1);
    expect(ctx().state.chats.map(chat=>chat.id)).toContain(invited.id);
    await act(async () => { await handler(event); });
    expect(server.requestsFor('GET',path)).toHaveLength(before+1);
  });

  it('accepts repeated queue delivery after persistence without repeating the bubble', async () => {
    const ctx = await renderApp();
    await act(async () => { await ctx().loadChats(); });
    const message = {id:'queued-01',chat_id:SAVED_CHAT.id,sender_id:'peer',content_text:'queued',
      type:'TEXT',status:'SENT',created_at:new Date().toISOString()};
    const frame = {type:'chat:new_message',payload:{chat_id:SAVED_CHAT.id,message,replay_id:'replay_01'}};
    const handler = socketState().handlers.get(frame.type)![0];
    const save = jest.spyOn(OfflineStorageService,'saveMessageLocally');
    try {
      save.mockRejectedValueOnce(Error('disk full'));
      await expect(handler(frame)).rejects.toThrow('disk full');
      expect(bubbles(ctx())).toHaveLength(0);
      await act(async () => { expect(await handler(frame)).toBe(true); });
      OfflineStorageService.dropMemoryCache();
      await act(async () => { expect(await handler(frame)).toBe(true); });
      expect(save).toHaveBeenCalledTimes(2);
      expect(bubbles(ctx())).toHaveLength(1);
      expect(ctx().state.chats[0].unread_count).toBe(1);
    } finally { save.mockRestore(); }
  });

  it('refuses the send before the bubble when the socket is closed', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    socketState().connected = false;

    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await ctx().sendMessage(SAVED_CHAT.id, 'does this go out?');
    });

    // The send was refused: the composer keeps the text, so the user can
    // try again when the connection is back.
    expect(accepted).toBe(false);
    // Nothing went on the wire...
    expect(socketState().frames.filter((f) => f.type === 'chat:send_message')).toHaveLength(0);
    // ...and nothing pretends to be on the wire.
    expect(bubbles(ctx())).toHaveLength(0);
    // The user is told why.
    expect(ctx().state.sendError).toContain('not sent');
    expect(ctx().state.sendError).toContain('offline');
  });

  /**
   * A refusal without a word is the same defect as a lost message.
   *
   * The conversation can be missing from the state — the chat list has not
   * been loaded yet, or its load failed. The old path returned `false` in
   * silence: the composer kept the text, nothing was sent, and the user had
   * no idea why.
   */
  it('refuses the send with a reason when the conversation is not loaded', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await ctx().sendMessage('chat_that_is_not_loaded', 'does this go out?');
    });

    expect(accepted).toBe(false);
    // Nothing went on the wire...
    expect(socketState().frames.filter((f) => f.type === 'chat:send_message')).toHaveLength(0);
    // ...and the user is told why.
    expect(ctx().state.sendError).toContain('not sent');
    expect(ctx().state.sendError).toContain('not loaded');
  });

  it('takes the bubble away when the frame never left the device', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    // The socket was open a moment ago and closed between the check and the
    // frame — the race the old path lost the message in.
    socketState().frameSent = false;

    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await ctx().sendMessage(SAVED_CHAT.id, 'does this go out?');
    });

    expect(accepted).toBe(false);
    // The bubble is gone: it was never sent, and a bubble that claims
    // otherwise is a lie.
    expect(bubbles(ctx())).toHaveLength(0);
    expect(ctx().state.sendError).toContain('not sent');
  });

  /**
   * The reason the user's own message was refused must survive a background
   * failure of the encryption subsystem.
   *
   * On the real phone the two shared one error slot: the key publication
   * failed in the background and its message took the place of the refusal,
   * so the phone said "Encryption keys could not be published" where the
   * truth was "you are offline" — and it said it with a raw JavaScript
   * exception in it.
   */
  it('does not let a background encryption failure overwrite the refusal', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    socketState().connected = false;

    await act(async () => {
      await ctx().sendMessage(SAVED_CHAT.id, 'does this go out?');
    });
    expect(ctx().state.sendError).toContain('offline');

    // The socket comes back, the handshake is acknowledged and the key
    // publication fails in the background.
    await act(async () => {
      for (const handler of socketState().handlers.get('auth:ack') ?? []) {
        handler({ type: 'auth:ack', payload: {} });
      }
    });

    await waitFor(() => {
      expect(ctx().state.e2eeError).toContain('Encryption keys could not be published');
    });

    // The reason the user's message was refused is still there...
    expect(ctx().state.sendError).toContain('offline');
    // ...and the background failure does not leak a raw exception into the
    // banner: nobody can act on "Cannot read property 'reload' of undefined".
    expect(ctx().state.e2eeError).not.toContain('reload');
    expect(ctx().state.e2eeError).not.toContain('undefined');
  });

  /**
   * Fake the clock, but only the clock.
   *
   * The acknowledgement deadline is ten seconds, and a test must not wait
   * ten seconds for it. `queueMicrotask`, `nextTick` and `setImmediate` stay
   * real: React's `act` uses them to flush its work, and a faked one would
   * leave the render waiting for ever.
   */
  function useAckClock() {
    jest.useFakeTimers({
      advanceTimers: true,
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'performance',
        'hrtime',
        'Date',
      ],
    });
  }

  it('marks the bubble as failed when the server never acknowledges it', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    useAckClock();
    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await ctx().sendMessage(SAVED_CHAT.id, 'is anybody there?');
    });

    expect(accepted).toBe(true);
    const frame = socketState().frames.find(f => f.type === 'chat:send_message');
    expect(frame?.payload.ciphertext_payload).toBeTruthy();
    expect(JSON.stringify(frame)).not.toContain('is anybody there?');
    expect(bubbles(ctx())).toHaveLength(1);
    expect(bubbles(ctx())[0].isSending).toBe(true);
    expect(bubbles(ctx())[0].status).toBe('SENT');

    // Ten seconds later the server has still not answered.
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });

    expect(bubbles(ctx())).toHaveLength(1);
    expect(bubbles(ctx())[0].isSending).toBe(false);
    expect(bubbles(ctx())[0].status).toBe('FAILED');
  });

  it.each([false, true])('keeps one acknowledged bubble with history present = %s', async (history) => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    useAckClock();
    await act(async () => {
      await ctx().sendMessage(SAVED_CHAT.id, 'is anybody there?');
    });

    const tempId = bubbles(ctx())[0].id;

    // The server's answer carries the real id.
    if (history) {
      const message = { ...bubbles(ctx())[0], id: 'msg_real_001', isSending: false, is_edited: true, status: 'READ' as const };
      await act(async () => {
        ctx().dispatch({ type: 'ADD_MESSAGE', chatId: SAVED_CHAT.id, message });
      });
      expect(bubbles(ctx())).toHaveLength(2);
    }
    await act(async () => {
      for (const handler of socketState().handlers.get('chat:message_ack') ?? []) {
        handler({
          type: 'chat:message_ack',
          payload: {
            chat_id: SAVED_CHAT.id,
            temp_id: tempId,
            message_id: 'msg_real_001',
            status: 'SENT',
            created_at: '2026-01-01T00:00:00.000Z',
          },
        });
      }
    });

    expect(bubbles(ctx())).toHaveLength(1);
    expect(bubbles(ctx())[0].id).toBe('msg_real_001');
    if (history) expect(bubbles(ctx())[0].is_edited).toBe(true);
    expect(bubbles(ctx())[0].isSending).toBe(false);

    // The timeout that was armed for the temporary id must not touch the
    // message that was acknowledged.
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });

    expect(bubbles(ctx())).toHaveLength(1);
    expect(bubbles(ctx())[0].status).toBe(history ? 'READ' : 'SENT');
  });
});
