import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppProvider, useApp } from '../src/context/AppContext';
import { SessionService } from '../src/services/session';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

/**
 * The phone must not put plaintext on the wire in a conversation the browser
 * encrypts.
 *
 * The two clients used to answer that question differently. The browser
 * asked "can this conversation be sealed?" (`E2EEService.isSealable`), the
 * phone asked "does the database say this chat is E2EE?" (`chat.is_e2ee`).
 * The seeded direct chat `chat_alice_bob_101` carries `is_e2ee = 0`, so the
 * browser encrypted it and the phone sent it in the clear — the phone's
 * message was readable by the server in a chat the browser treats as
 * encrypted, and the two clients disagreed about what the chat was.
 *
 * These checks pin the phone to the browser's rule: a direct chat with a
 * peer and a group are encrypted; a saved-messages chat is not. The crypto
 * itself is not under test — the real seal runs, and the assertion is on
 * what reaches the wire.
 */

/** The frames the mocked socket received. */
const sentFrames: Array<{ type: string; payload: any }> = [];

jest.mock('../src/services/ws', () => {
  class MockWebSocketService {
    connect() {}
    disconnect() {}
    setTokenProvider() {}
    onSessionExpired() {}
    onConnect() {}
    onDisconnect() {}
    on() { return () => {}; }
    getIsConnected() { return true; }
    /** The service's own answer: is the socket open? */
    get connected() { return true; }
    send(type: string, payload: any = {}) {
      (globalThis as any).__sentFrames.push({ type, payload });
      // The frame left the device.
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

const ALICE = {
  id: 'usr_alice_001',
  username: 'alice',
  display_name: 'Alice',
  phone_number: '+15550000001',
  avatar_url: null,
  bio: '',
  created_at: '2026-01-01T00:00:00.000Z',
};

const BOB = {
  id: 'usr_bob_002',
  username: 'bob',
  display_name: 'Bob',
  phone_number: '+15550000002',
  avatar_url: null,
  bio: '',
  created_at: '2026-01-01T00:00:00.000Z',
};

/** A direct chat with a peer — the shape the browser encrypts. */
function directChat(overrides: Record<string, unknown> = {}) {
  return {
    id: 'chat_alice_bob_101',
    type: 'DIRECT',
    title: 'Bob',
    peer_user: BOB,
    // The server's row says this chat is not E2EE. The browser ignores that
    // and encrypts the conversation anyway; the phone must do the same.
    is_e2ee: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    member_count: 2,
    unread_count: 0,
    ...overrides,
  };
}

describe('mobile send gate follows the browser sealability rule', () => {
  let server: FakeServer;
  let errorSpy: ReturnType<typeof jest.spyOn>;

  const expiredToken = (() => {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const header = encode({ alg: 'HS256', typ: 'JWT' });
    const payload = encode({ sub: ALICE.id, exp: Math.floor(Date.now() / 1000) - 3600 });
    return `${header}.${payload}.signature`;
  })();

  beforeEach(() => {
    sentFrames.length = 0;
    (globalThis as any).__sentFrames = sentFrames;
    // The refused send is the behaviour under test, so its log line is noise.
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    resetSecureStore();
    server = new FakeServer();
    server.install();
    // The key directory has no peer bundle in this test, so a real seal
    // cannot complete. That is the point: the phone must not fall back to
    // sending the plaintext instead.
    server.reply('GET', '/keys/bundle/usr_bob_002', 404, { error: 'no bundle' });
    server.reply('GET', '/keys/identity/usr_bob_002/2', 404, { error: 'no identity' });
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  async function renderApp(chats: any[]) {
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats,
      total: chats.length,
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

  /** The frames that carried a message body. */
  function messageFrames() {
    return sentFrames.filter((f) => f.type === 'chat:send_message');
  }

  it('never sends the plaintext of a direct chat with a peer', async () => {
    const ctx = await renderApp([directChat()]);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    await act(async () => {
      await ctx().sendMessage('chat_alice_bob_101', 'a secret');
    });

    // The seal cannot complete without the peer's bundle, so the send is
    // refused. What must never happen is the plaintext leaving the device.
    for (const frame of messageFrames()) {
      expect(frame.payload.content).toBe('');
      expect(frame.payload.ciphertext_payload).toBeTruthy();
    }
    expect(ctx().state.sendError).toContain('Message not sent');
  });

  it('treats the server flag as irrelevant: is_e2ee false still encrypts', async () => {
    const ctx = await renderApp([directChat({ is_e2ee: false })]);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    await act(async () => {
      await ctx().sendMessage('chat_alice_bob_101', 'a secret');
    });

    // With no peer bundle the seal cannot complete, so the send is refused.
    // The old gate read `chat.is_e2ee` and sent the body in the clear.
    expect(
      messageFrames().every((f) => f.payload.content === ''),
    ).toBe(true);
    expect(ctx().state.sendError).toContain('Message not sent');
  });

  it('sends the plaintext of a saved-messages chat, which cannot be sealed', async () => {
    const saved = directChat({
      id: 'saved_usr_alice_001',
      type: 'SAVED',
      title: 'Saved Messages',
      is_saved_messages: true,
      peer_user: undefined,
      is_e2ee: true,
    });
    const ctx = await renderApp([saved]);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    await act(async () => {
      await ctx().sendMessage('saved_usr_alice_001', 'a note');
    });

    await waitFor(() => {
      expect(messageFrames().length).toBe(1);
    });
    const frame = messageFrames()[0];
    expect(frame.payload.content).toBe('a note');
    expect(frame.payload.ciphertext_payload).toBeUndefined();
    expect(ctx().state.sendError).toBeNull();
  });

  it('never sends the plaintext of a group chat', async () => {
    const group = directChat({
      id: 'chat_group_1',
      type: 'GROUP',
      title: 'Team',
      peer_user: undefined,
      is_e2ee: true,
      member_count: 3,
    });
    const ctx = await renderApp([group]);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    await act(async () => {
      await ctx().sendMessage('chat_group_1', 'a secret');
    });

    for (const frame of messageFrames()) {
      expect(frame.payload.content).toBe('');
      expect(frame.payload.ciphertext_payload).toBeTruthy();
    }
    expect(ctx().state.sendError).toContain('Message not sent');
  });
});
