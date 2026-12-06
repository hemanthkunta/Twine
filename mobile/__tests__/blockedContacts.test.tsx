import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppProvider, useApp } from '../src/context/AppContext';
import { SessionService } from '../src/services/session';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

/**
 * Blocking has to change what the phone does, not only what the server
 * stores.
 *
 * The backend refuses the delivery in **both** directions
 * (`POST /users/:id/block`), the conversation is **not** deleted, and the
 * other side is **not** told. The client therefore has two jobs:
 *
 *  - the conversation leaves the chat list while the contact is blocked, and
 *    comes back when the contact is unblocked;
 *  - a send to a blocked contact is refused *before* the body is sealed, so
 *    nothing is encrypted for a message that cannot be delivered.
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

const CHARLIE = {
  id: 'usr_charlie_003',
  username: 'charlie',
  display_name: 'Charlie',
  phone_number: '+15550000003',
  avatar_url: null,
  bio: '',
  created_at: '2026-01-01T00:00:00.000Z',
};

function directChat(peer: typeof BOB, overrides: Record<string, unknown> = {}) {
  return {
    id: `chat_${peer.id}`,
    type: 'DIRECT',
    title: peer.display_name,
    peer_user: peer,
    is_e2ee: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    member_count: 2,
    unread_count: 0,
    ...overrides,
  };
}

describe('a blocked contact leaves the chat list and cannot be written to', () => {
  let server: FakeServer;
  let errorSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    sentFrames.length = 0;
    (globalThis as any).__sentFrames = sentFrames;
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    resetSecureStore();
    server = new FakeServer();
    server.install();
    server.reply('POST', '/auth/refresh', 200, {
      user: ALICE,
      token: 'fresh-access-token',
      refreshToken: 'fresh-refresh-token',
    });
    server.reply('GET', '/keys/bundle/usr_bob_002', 404, { error: 'no bundle' });
    server.reply('GET', '/keys/identity/usr_bob_002/2', 404, { error: 'no identity' });
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  /** Sign in as Alice with a chat list the fake server answers. */
  async function renderApp(chats: any[], blocked: string[] = []) {
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats,
      total: chats.length,
      has_more: false,
    });
    server.reply('GET', '/users/blocked', 200, { blockedUserIds: blocked });

    await SessionService.save({
      user: ALICE as any,
      token: 'access-token',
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

  it('hides the conversation of a blocked contact', async () => {
    const ctx = await renderApp([directChat(BOB), directChat(CHARLIE)], [BOB.id]);
    await act(async () => {
      await ctx().loadChats();
    });

    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });
    expect(ctx().state.chats[0].peer_user?.id).toBe(CHARLIE.id);
    expect(ctx().state.blockedUserIds).toEqual([BOB.id]);
  });

  it('refuses a send to a blocked contact before anything is sealed', async () => {
    const ctx = await renderApp([directChat(BOB), directChat(CHARLIE)], [BOB.id]);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    await act(async () => {
      await ctx().sendMessage('chat_usr_bob_002', 'a secret');
    });

    // Nothing left the device: the refusal happens before the seal.
    expect(sentFrames.filter((f) => f.type === 'chat:send_message')).toHaveLength(0);
    expect(ctx().state.sendError).toContain('blocked this contact');
  });

  it('still shows the conversation when the contact is not blocked', async () => {
    const ctx = await renderApp([directChat(BOB), directChat(CHARLIE)], []);
    await act(async () => {
      await ctx().loadChats();
    });

    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(2);
    });
    expect(ctx().state.blockedUserIds).toEqual([]);
  });

  it('keeps the list when the blocked list cannot be read', async () => {
    // The blocked list is a convenience, not a gate: the server still
    // refuses the delivery, so a failed read must not empty the chat list.
    server.reply('GET', '/users/blocked', 500, { error: 'boom' });
    const ctx = await renderApp([directChat(BOB), directChat(CHARLIE)], []);

    await act(async () => {
      await ctx().loadChats();
    });

    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(2);
    });
  });

  it('hides the conversation when the user blocks the contact', async () => {
    const ctx = await renderApp([directChat(BOB), directChat(CHARLIE)], []);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(2);
    });

    server.reply('POST', '/users/usr_bob_002/block', 200, {
      success: true,
      blocked_user_id: BOB.id,
    });

    await act(async () => {
      await ctx().blockUser(BOB.id);
    });

    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });
    expect(ctx().state.chats[0].peer_user?.id).toBe(CHARLIE.id);
    expect(ctx().state.blockedUserIds).toEqual([BOB.id]);
  });

  it('brings the conversation back when the user unblocks the contact', async () => {
    const ctx = await renderApp([directChat(BOB), directChat(CHARLIE)], [BOB.id]);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(1);
    });

    // The server now answers with an empty blocked list, and the chat list
    // holds the conversation again.
    server.reply('GET', '/users/blocked', 200, { blockedUserIds: [] });
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats: [directChat(BOB), directChat(CHARLIE)],
      total: 2,
      has_more: false,
    });
    server.reply('POST', '/users/usr_bob_002/unblock', 200, {
      success: true,
      unblocked_user_id: BOB.id,
    });

    await act(async () => {
      await ctx().unblockUser(BOB.id);
    });

    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(2);
    });
    expect(ctx().state.blockedUserIds).toEqual([]);
  });

  it('leaves the list alone when the server refuses the block', async () => {
    const ctx = await renderApp([directChat(BOB), directChat(CHARLIE)], []);
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(2);
    });

    server.reply('POST', '/users/usr_bob_002/block', 200, {
      success: false,
      blocked_user_id: BOB.id,
    });

    await act(async () => {
      await expect(ctx().blockUser(BOB.id)).rejects.toBeTruthy();
    });

    expect(ctx().state.chats.length).toBe(2);
    expect(ctx().state.blockedUserIds).toEqual([]);
  });
});
