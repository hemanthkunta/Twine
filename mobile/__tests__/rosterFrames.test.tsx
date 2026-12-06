import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppProvider, useApp } from '../src/context/AppContext';
import { SessionService } from '../src/services/session';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

/**
 * The phone ignored two frames the server sends.
 *
 * `chat:updated` carries the new member list after every administration
 * action. The browser applied it to the chat list's `member_count`; the
 * phone did not, so a roster changed by *somebody else* did not show up until
 * the next fetch — and the phone had no handler for the frame at all.
 *
 * `chat:removed` tells the account that it is no longer in a chat. It is the
 * other half of the protocol: the roster frame only reaches the members who
 * are **still** in the chat, so without this frame a removed member kept a
 * conversation in their chat list that they could no longer open.
 *
 * These checks drive the real app context with a socket that records the
 * handlers it was given, and then deliver the frames.
 */

type FrameHandler = (frame: any) => void;

/** The handlers the app registered, by frame type. */
const handlers = new Map<string, FrameHandler[]>();

jest.mock('../src/services/ws', () => {
  class MockWebSocketService {
    connect() {}
    disconnect() {}
    setTokenProvider() {}
    onSessionExpired() {}
    onConnect() {}
    onDisconnect() {}
    on(type: string, handler: (frame: any) => void) {
      const registry = (globalThis as any).__wsHandlers as
        | Map<string, Array<(frame: any) => void>>
        | undefined;
      if (registry) {
        const list = registry.get(type) ?? [];
        list.push(handler);
        registry.set(type, list);
      }
      return () => {
        const current = registry?.get(type) ?? [];
        registry?.set(
          type,
          current.filter((h) => h !== handler),
        );
      };
    }
    getIsConnected() { return true; }
    /** The service's own answer: is the socket open? */
    get connected() { return true; }
    send() {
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

const GROUP = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  member_count: 2,
  unread_count: 0,
};

const OTHER_GROUP = {
  ...GROUP,
  id: 'chat_group_2',
  title: 'Other',
};

/** Deliver a frame to every handler the app registered for it. */
async function deliver(type: string, payload: any): Promise<void> {
  const list = handlers.get(type) ?? [];
  await act(async () => {
    for (const handler of list) {
      handler({ type, payload, timestamp: Date.now() });
    }
  });
}

describe('the phone follows the roster and the removal frames', () => {
  let server: FakeServer;

  beforeEach(() => {
    handlers.clear();
    (globalThis as any).__wsHandlers = handlers;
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
    uninstallFakeServer();
    jest.clearAllMocks();
  });

  /** Sign in as Alice with a chat list the fake server answers. */
  async function renderApp(chats: any[] = [GROUP, OTHER_GROUP]) {
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats,
      total: chats.length,
      has_more: false,
    });
    server.reply('GET', '/users/blocked', 200, { blockedUserIds: [] });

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

  it('registers a handler for the roster frame', async () => {
    await renderApp();
    expect(handlers.has('chat:updated')).toBe(true);
  });

  it('keeps the member count in step with the roster', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(2);
    });

    await deliver('chat:updated', {
      chat_id: GROUP.id,
      members: [
        { user_id: 'usr_alice_001' },
        { user_id: 'usr_bob_002' },
        { user_id: 'usr_charlie_003' },
      ],
    });

    const updated = ctx().state.chats.find((c) => c.id === GROUP.id);
    expect(updated?.member_count).toBe(3);
    // The other conversation is untouched.
    const other = ctx().state.chats.find((c) => c.id === OTHER_GROUP.id);
    expect(other?.member_count).toBe(2);
  });

  it('takes the disappearing timer from the roster frame too', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });

    await deliver('chat:updated', {
      chat_id: GROUP.id,
      disappearing_ttl_seconds: 3600,
    });

    const updated = ctx().state.chats.find((c) => c.id === GROUP.id);
    expect(updated?.disappearing_ttl_seconds).toBe(3600);
  });

  it('ignores a roster frame that says nothing', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });

    await deliver('chat:updated', { chat_id: GROUP.id });

    const updated = ctx().state.chats.find((c) => c.id === GROUP.id);
    expect(updated?.member_count).toBe(2);
  });

  it('drops the conversation when the account is no longer in it', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });
    await waitFor(() => {
      expect(ctx().state.chats.length).toBe(2);
    });

    await deliver('chat:removed', {
      chat_id: GROUP.id,
      reason: 'removed',
    });

    expect(ctx().state.chats.map((c) => c.id)).toEqual([OTHER_GROUP.id]);
  });

  it('drops the conversation when the account leaves it', async () => {
    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });

    await deliver('chat:removed', {
      chat_id: GROUP.id,
      reason: 'left',
    });

    expect(ctx().state.chats.map((c) => c.id)).toEqual([OTHER_GROUP.id]);
  });
});
