import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import api from '../src/services/api';
import FederationService, {
  FEDERATION_ERROR_CODES,
} from '../src/services/federation.service';
import FederationSheet from '../src/components/FederationSheet';
import ChatScreen from '../src/screens/ChatScreen';
import { useApp } from '../src/context/AppContext';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat } from '../src/types';

/**
 * The phone's federation bridge status.
 *
 * The backend reports the state of the bridge honestly: there is **no**
 * Matrix homeserver configured, no XMPP gateway is reachable and no event has
 * ever been relayed. The browser showed that answer; the phone had **no
 * federation surface at all**, so the honest answer was only visible on the
 * desktop.
 *
 * These checks drive the real service and the real sheet against the fake
 * server, so the request building, the error mapping (`ApiError` with status
 * and code) and the response parsing are all exercised for real.
 *
 * The rule the sheet keeps is the server's contract: a `null` means "the
 * server has no value for this" and reads as **"Not configured"** — it is
 * never turned into a zero, an empty server or a failure. And a `2xx` answer
 * that is not the status shape is a **failure**, not an unconfigured bridge.
 */

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const ALICE = 'usr_alice_001';

/** A group — a bridge carries a room, so the phone offers it here. */
const GROUP: Chat = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
} as unknown as Chat;

/** A one-to-one conversation — there is no room to bridge. */
const DIRECT: Chat = {
  id: 'chat_direct_1',
  type: 'DIRECT',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
} as unknown as Chat;

/** What the server answers on this deployment: no bridge, nothing bridged. */
const UNCONFIGURED = {
  enabled: false,
  homeserver: null,
  roomAlias: null,
  xmppBridge: null,
  federationConnected: false,
  syncedEventsCount: 0,
  lastSyncTime: null,
  supportedProtocols: [
    'Matrix (Matrix 1.8)',
    'XMPP (XEP-0045 MUC)',
    'ActivityPub (W3C)',
  ],
  note:
    'No Matrix homeserver or XMPP gateway is configured, so nothing is bridged. The protocols above are the ones the bridge is planned for.',
};

/** What the server would answer once a bridge really is configured. */
const CONFIGURED = {
  enabled: true,
  homeserver: 'https://matrix.example.org',
  roomAlias: '#twine:example.org',
  xmppBridge: 'xmpp.example.org',
  federationConnected: true,
  syncedEventsCount: 17,
  lastSyncTime: '2026-12-04 10:11:12',
  supportedProtocols: ['Matrix (Matrix 1.8)'],
  note: 'The bridge is connected and relaying events.',
};

describe('mobile federation service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  it('reads the status from the federation route', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const status = await FederationService.getStatus();

    expect(status.enabled).toBe(false);
    expect(status.federationConnected).toBe(false);
    expect(status.homeserver).toBeNull();
    expect(status.roomAlias).toBeNull();
    expect(status.xmppBridge).toBeNull();
    expect(status.syncedEventsCount).toBe(0);
    expect(status.lastSyncTime).toBeNull();
    expect(status.supportedProtocols).toHaveLength(3);
    expect(server.requestsFor('GET', '/federation/status')).toHaveLength(1);
  });

  it('sends the access token with the request', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    await FederationService.getStatus();

    const request = server.requestsFor('GET', '/federation/status')[0];
    expect(request.headers.Authorization).toBe('Bearer token-1');
  });

  it('keeps a configured bridge honest — the values are the server\'s', async () => {
    server.reply('GET', '/federation/status', 200, CONFIGURED);

    const status = await FederationService.getStatus();

    expect(status.enabled).toBe(true);
    expect(status.federationConnected).toBe(true);
    expect(status.homeserver).toBe('https://matrix.example.org');
    expect(status.roomAlias).toBe('#twine:example.org');
    expect(status.xmppBridge).toBe('xmpp.example.org');
    expect(status.syncedEventsCount).toBe(17);
    expect(status.lastSyncTime).toBe('2026-12-04 10:11:12');
  });

  it('refuses an answer that is not the shape the route promises', async () => {
    server.reply('GET', '/federation/status', 200, { enabled: 'yes' });

    await expect(FederationService.getStatus()).rejects.toMatchObject({
      code: FEDERATION_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('refuses an answer whose relayed-event count is a string', async () => {
    server.reply('GET', '/federation/status', 200, {
      ...UNCONFIGURED,
      syncedEventsCount: 'lots',
    });

    await expect(FederationService.getStatus()).rejects.toMatchObject({
      code: FEDERATION_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('refuses an answer whose protocol list is not a list of strings', async () => {
    server.reply('GET', '/federation/status', 200, {
      ...UNCONFIGURED,
      supportedProtocols: [{ name: 'Matrix' }],
    });

    await expect(FederationService.getStatus()).rejects.toMatchObject({
      code: FEDERATION_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('shows the server\'s own refusal when the token is rejected', async () => {
    server.reply('GET', '/federation/status', 401, {
      error: 'Authentication required',
    });

    await expect(FederationService.getStatus()).rejects.toMatchObject({
      status: 401,
      message: 'Authentication required',
    });
  });
});

describe('mobile federation sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  it('says the bridge is not configured, in the server\'s own words', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const screen = await render(
      <FederationSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('federation-badge')).toHaveTextContent(
        'NOT CONFIGURED',
      );
    });
    expect(screen.getByTestId('federation-note')).toHaveTextContent(
      /No Matrix homeserver or XMPP gateway is configured/,
    );
  });

  it('shows a missing homeserver as "Not configured", not as a failure', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const screen = await render(
      <FederationSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('federation-homeserver')).toHaveTextContent(
        'Not configured',
      );
    });
    expect(screen.getByTestId('federation-room-alias')).toHaveTextContent(
      'Not configured',
    );
    expect(screen.getByTestId('federation-xmpp')).toHaveTextContent(
      'Not configured',
    );
    // A missing gateway is not an error — the sheet has no error state.
    expect(screen.queryByTestId('federation-error')).toBeNull();
  });

  it('shows the relayed-event count and the last sync as the server sent them', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const screen = await render(
      <FederationSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('federation-events')).toHaveTextContent('0 events');
    });
    expect(screen.getByTestId('federation-last-sync')).toHaveTextContent('Never');
  });

  it('reads CONNECTED when the server really has a bridge', async () => {
    server.reply('GET', '/federation/status', 200, CONFIGURED);

    const screen = await render(
      <FederationSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('federation-badge')).toHaveTextContent('CONNECTED');
    });
    expect(screen.getByTestId('federation-homeserver')).toHaveTextContent(
      'https://matrix.example.org',
    );
    expect(screen.getByTestId('federation-events')).toHaveTextContent('17 events');
    // A connected bridge needs no warning.
    expect(screen.queryByTestId('federation-warning')).toBeNull();
  });

  it('lists the protocols the bridge is planned for', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const screen = await render(
      <FederationSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('federation-protocols')).toHaveTextContent(
        /Matrix \(Matrix 1\.8\)/,
      );
    });
    expect(screen.getByTestId('federation-protocols')).toHaveTextContent(
      /XMPP \(XEP-0045 MUC\)/,
    );
    expect(screen.getByTestId('federation-protocols')).toHaveTextContent(
      /ActivityPub \(W3C\)/,
    );
  });

  it('warns that nothing is bridged while the bridge is unconfigured', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const screen = await render(
      <FederationSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('federation-warning')).toBeTruthy();
    });
    expect(screen.getByTestId('federation-warning')).toHaveTextContent(
      /No message leaves the app through this bridge/,
    );
  });

  it('shows the server\'s refusal instead of an unconfigured bridge', async () => {
    server.reply('GET', '/federation/status', 401, {
      error: 'Authentication required',
    });

    const screen = await render(
      <FederationSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('federation-error')).toBeTruthy();
    });
    expect(screen.getByTestId('federation-error')).toHaveTextContent(
      /Authentication required/,
    );
    // A failed fetch is not an unconfigured bridge: no badge at all.
    expect(screen.queryByTestId('federation-badge')).toBeNull();
  });

  it('does not fetch anything while it is closed', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    await render(<FederationSheet visible={false} onClose={() => {}} />);

    expect(server.requests).toHaveLength(0);
  });
});

describe('the federation status in the conversation', () => {
  let server: FakeServer;

  const context = {
    state: {
      user: { id: ALICE, username: 'alice', display_name: 'Alice' },
      messages: {},
      chats: [],
      typingUsers: {},
      onlineUsers: new Set<string>(),
      e2eeDeviceId: 0,
      e2eeError: null,
      sendError: null,
      wsError: null,
      authError: null,
      blockedUserIds: [],
      /** A failed load is reported per chat; none failed here. */
      messageErrors: {},
      chatsError: null,
    },
    dispatch: jest.fn(),
    loadMessages: jest.fn(async (_chatId: string) => {}),
    loadOlderMessages: jest.fn(async (_chatId: string) => {}),
    hasOlderMessages: jest.fn((_chatId: string) => false),
    loadingOlderMessages: jest.fn((_chatId: string) => false),
    markRead: jest.fn(async (_chatId: string) => {}),
    sendMessage: jest.fn(async () => true),
    sendMediaMessage: jest.fn(async () => {}),
    sendVoiceNote: jest.fn(async () => {}),
    sendTyping: jest.fn(),
    clearE2eeError: jest.fn(),
    clearWsError: jest.fn(),
    reactToMessage: jest.fn(),
    editMessage: jest.fn(),
    deleteMessage: jest.fn(),
    pinMessage: jest.fn(),
    blockUser: jest.fn(async () => {}),
  };

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('offers the bridge status in a group', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const screen = await render(<ChatScreen chat={GROUP} onBack={jest.fn()} />);

    expect(screen.getByTestId('open-federation-status')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('open-federation-status'));

    await waitFor(() => {
      expect(screen.getByTestId('federation-badge')).toHaveTextContent(
        'NOT CONFIGURED',
      );
    });
  });

  it('does not offer it in a one-to-one chat — there is no room to bridge', async () => {
    server.reply('GET', '/federation/status', 200, UNCONFIGURED);

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    expect(screen.queryByTestId('open-federation-status')).toBeNull();
  });
});
