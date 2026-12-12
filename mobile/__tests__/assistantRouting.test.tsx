import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppProvider, useApp } from '../src/context/AppContext';
import { SessionService } from '../src/services/session';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

/**
 * A question routed to the assistant's own conversation.
 *
 * The assistant (Aether AI) is a **service account**: no device, no
 * password, no key material on any client. There is nobody on the other end
 * to hold a private key, so a conversation with it cannot be sealed — and a
 * sealed question would never be answered, because the assistant's answers
 * are produced *by the server* and it can only read what the server can see.
 *
 * A question asked in a sealed conversation is therefore **routed**: it
 * travels to the assistant's own conversation, and the sealed conversation
 * receives nothing at all — not even the question. The route carries the
 * conversation it came from, and the **server** checks the claim itself: the
 * sender has to be a member of that conversation, and the server works out
 * for itself whether it can read it.
 *
 * These checks drive the real app context, so the request that creates the
 * assistant's conversation, the frame that carries the question and the
 * source the frame names are all exercised for real.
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

/** A direct chat with a peer — the phone can seal it. */
function directChat(overrides: Record<string, unknown> = {}) {
  return {
    id: 'chat_alice_bob_101',
    type: 'DIRECT',
    title: 'Bob',
    peer_user: BOB,
    is_e2ee: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    member_count: 2,
    unread_count: 0,
    ...overrides,
  };
}

/** The assistant's own conversation — nothing in it is encrypted. */
const ASSISTANT_CHAT = {
  id: 'chat_alice_bot_1',
  type: 'DIRECT',
  title: 'Aether AI',
  peer_user: {
    id: 'usr_ai_bot',
    username: 'aether_ai',
    display_name: 'Aether AI',
    is_bot: true,
  },
  is_e2ee: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  member_count: 2,
  unread_count: 0,
};

describe('a question routed to the assistant', () => {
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
    sentFrames.length = 0;
    (globalThis as any).__sentFrames = sentFrames;
    resetSecureStore();
    server = new FakeServer();
    server.install();
    server.reply('POST', '/auth/refresh', 200, {
      user: ALICE,
      token: 'fresh-access-token',
      refreshToken: 'fresh-refresh-token',
    });
    server.reply('POST', '/chats/direct', 200, { chat: ASSISTANT_CHAT });
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  async function renderApp(chats: any[]) {
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats,
      total: chats.length,
      has_more: false,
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

  it('asks the server for the assistant conversation', async () => {
    const ctx = await renderApp([directChat()]);
    await act(async () => {
      await ctx().loadChats();
    });

    await act(async () => {
      await ctx().routeAssistantQuestion('chat_alice_bob_101', 'summarize this thread');
    });

    // The assistant's conversation is created (or fetched) through the
    // server's own route, addressed to the assistant's account.
    const created = server.requests.find(
      (r) => r.method === 'POST' && r.path === '/chats/direct',
    );
    expect(created).toBeTruthy();
    expect(created!.body).toMatchObject({ targetUserId: 'usr_ai_bot' });
  });

  it('sends the question into the assistant conversation', async () => {
    const ctx = await renderApp([directChat()]);
    await act(async () => {
      await ctx().loadChats();
    });

    let assistantChat: unknown = null;
    await act(async () => {
      assistantChat = await ctx().routeAssistantQuestion(
        'chat_alice_bob_101',
        'summarize this thread',
      );
    });

    expect(assistantChat).not.toBeNull();
    await waitFor(() => {
      expect(messageFrames().length).toBe(1);
    });
    const frame = messageFrames()[0];
    expect(frame.payload.chat_id).toBe(ASSISTANT_CHAT.id);
    expect(frame.payload.content).toBe('summarize this thread');
  });

  it('sends the question in the clear, because the assistant holds no key', async () => {
    const ctx = await renderApp([directChat()]);
    await act(async () => {
      await ctx().loadChats();
    });

    await act(async () => {
      await ctx().routeAssistantQuestion('chat_alice_bob_101', 'summarize this thread');
    });

    await waitFor(() => {
      expect(messageFrames().length).toBe(1);
    });
    const frame = messageFrames()[0];
    // There is nobody on the other end to hold a private key, so a sealed
    // question to the assistant could never be opened.
    expect(frame.payload.ciphertext_payload).toBeUndefined();
    expect(ctx().state.sendError).toBeNull();
  });

  it('says where the question came from', async () => {
    const ctx = await renderApp([directChat()]);
    await act(async () => {
      await ctx().loadChats();
    });

    await act(async () => {
      await ctx().routeAssistantQuestion('chat_alice_bob_101', 'summarize this thread');
    });

    await waitFor(() => {
      expect(messageFrames().length).toBe(1);
    });
    // The server does not take the phone's word for it: it checks that the
    // sender is a member of that conversation and works out for itself
    // whether it can read it.
    expect(messageFrames()[0].payload.assistant_source_chat_id).toBe(
      'chat_alice_bob_101',
    );
  });

  it('keeps the question out of the conversation it came from', async () => {
    const ctx = await renderApp([directChat()]);
    await act(async () => {
      await ctx().loadChats();
    });

    await act(async () => {
      await ctx().routeAssistantQuestion('chat_alice_bob_101', 'summarize this thread');
    });

    await waitFor(() => {
      expect(messageFrames().length).toBe(1);
    });
    // The sealed conversation receives nothing — not even the question.
    expect(
      messageFrames().every((f) => f.payload.chat_id !== 'chat_alice_bob_101'),
    ).toBe(true);
  });

  it('refuses the question when the assistant conversation cannot be reached', async () => {
    server.reply('POST', '/chats/direct', 500, { error: 'boom' });
    const ctx = await renderApp([directChat()]);
    await act(async () => {
      await ctx().loadChats();
    });

    let assistantChat: unknown = 'untouched';
    await act(async () => {
      assistantChat = await ctx().routeAssistantQuestion(
        'chat_alice_bob_101',
        'summarize this thread',
      );
    });

    // A refusal without a word is the same defect as a lost message.
    expect(assistantChat).toBeNull();
    expect(ctx().state.sendError).toContain('Message not sent');
    expect(messageFrames().length).toBe(0);
  });
});
