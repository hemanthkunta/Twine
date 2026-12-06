import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import api from '../src/services/api';
import ChannelAnalyticsService, {
  CHANNEL_ANALYTICS_ERROR_CODES,
} from '../src/services/channelAnalytics.service';
import ChannelAnalyticsSheet from '../src/components/ChannelAnalyticsSheet';
import ChatScreen from '../src/screens/ChatScreen';
import { useApp } from '../src/context/AppContext';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat } from '../src/types';

/**
 * The phone's channel dashboard.
 *
 * The backend computed the channel's numbers honestly in 2026-11-29 (the
 * dashboard used to show 2,450 subscribers and a sine wave standing in for
 * the hourly traffic), and the browser showed them. The phone had **no
 * dashboard at all** — the numbers existed, the route existed, and the phone
 * could not reach them.
 *
 * These checks drive the real service and the real sheet against the fake
 * server, so the request building, the error mapping (`ApiError` with status
 * and code) and the response parsing are all exercised for real.
 *
 * The rule the sheet keeps is the one the server's contract already had: a
 * number the server could not compute is `null` on the wire and a **dash** on
 * the screen. It is never rounded down to a zero — "no posts" is not "0%
 * engagement".
 */

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const ALICE = 'usr_alice_001';

/** A broadcast — the phone can seal it and it has subscribers. */
const CHANNEL: Chat = {
  id: 'chat_channel_1',
  type: 'CHANNEL',
  title: 'News',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
} as unknown as Chat;

/** A group — the phone can seal it, but it is not a broadcast. */
const GROUP: Chat = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
} as unknown as Chat;

/** The numbers the server sends for a channel with posts and reactions. */
const ANALYTICS = {
  channelTitle: 'News',
  subscriberCount: 42,
  totalViews: 310,
  viewsLast24h: 120,
  engagementRate: 8.4,
  messageCount: 5,
  totalReactions: 42,
  topPosts: [
    { id: 'msg_1', text: 'The release is out', views: 200, reactions: 30 },
    { id: 'msg_2', text: 'The patch is live', views: 110, reactions: 12 },
  ],
  viewsByHour: [
    { hour: '00:00', views: 0 },
    { hour: '04:00', views: 40 },
    { hour: '08:00', views: 270 },
    { hour: '12:00', views: 0 },
    { hour: '16:00', views: 0 },
    { hour: '20:00', views: 0 },
  ],
};

/** The numbers of a channel that has no posts at all. */
const EMPTY_ANALYTICS = {
  channelTitle: 'News',
  subscriberCount: 3,
  totalViews: 0,
  viewsLast24h: 0,
  engagementRate: null,
  messageCount: 0,
  totalReactions: 0,
  topPosts: [],
  viewsByHour: [
    { hour: '00:00', views: 0 },
    { hour: '04:00', views: 0 },
    { hour: '08:00', views: 0 },
    { hour: '12:00', views: 0 },
    { hour: '16:00', views: 0 },
    { hour: '20:00', views: 0 },
  ],
};

describe('mobile channel analytics service', () => {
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

  it('reads the dashboard numbers from the channel route', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, ANALYTICS);

    const analytics = await ChannelAnalyticsService.getChannelAnalytics(CHANNEL.id);

    expect(analytics.subscriberCount).toBe(42);
    expect(analytics.totalViews).toBe(310);
    expect(analytics.viewsLast24h).toBe(120);
    expect(analytics.engagementRate).toBe(8.4);
    expect(analytics.messageCount).toBe(5);
    expect(analytics.totalReactions).toBe(42);
    expect(analytics.topPosts).toHaveLength(2);
    expect(analytics.viewsByHour).toHaveLength(6);
    expect(server.requestsFor('GET', `/channels/${CHANNEL.id}/analytics`)).toHaveLength(1);
  });

  it('sends the access token with the request', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, ANALYTICS);

    await ChannelAnalyticsService.getChannelAnalytics(CHANNEL.id);

    const request = server.requestsFor('GET', `/channels/${CHANNEL.id}/analytics`)[0];
    expect(request.headers.Authorization).toBe('Bearer token-1');
  });

  it('keeps a channel without posts honest — the rate is unknown, not zero', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, EMPTY_ANALYTICS);

    const analytics = await ChannelAnalyticsService.getChannelAnalytics(CHANNEL.id);

    expect(analytics.engagementRate).toBeNull();
    expect(analytics.messageCount).toBe(0);
    expect(analytics.topPosts).toEqual([]);
  });

  it('refuses an answer that is not the shape the route promises', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, {
      channelTitle: 'News',
      subscriberCount: 'many',
    });

    await expect(
      ChannelAnalyticsService.getChannelAnalytics(CHANNEL.id),
    ).rejects.toMatchObject({
      code: CHANNEL_ANALYTICS_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('refuses an answer whose engagement rate is a string', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, {
      ...ANALYTICS,
      engagementRate: '8.4%',
    });

    await expect(
      ChannelAnalyticsService.getChannelAnalytics(CHANNEL.id),
    ).rejects.toMatchObject({
      code: CHANNEL_ANALYTICS_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('refuses an answer whose hourly buckets are not numbers', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, {
      ...ANALYTICS,
      viewsByHour: [{ hour: '08:00', views: 'lots' }],
    });

    await expect(
      ChannelAnalyticsService.getChannelAnalytics(CHANNEL.id),
    ).rejects.toMatchObject({
      code: CHANNEL_ANALYTICS_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('shows the server\'s own refusal when the caller is not a member', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 403, {
      error: 'You are not a member of this chat',
    });

    await expect(
      ChannelAnalyticsService.getChannelAnalytics(CHANNEL.id),
    ).rejects.toMatchObject({
      status: 403,
      message: 'You are not a member of this chat',
    });
  });
});

describe('mobile channel analytics sheet', () => {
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

  it('shows the numbers the server sent', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, ANALYTICS);

    const screen = await render(
      <ChannelAnalyticsSheet
        visible
        chatId={CHANNEL.id}
        channelTitle="News"
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('channel-analytics-subscribers')).toHaveTextContent('42');
    });
    expect(screen.getByTestId('channel-analytics-total-views')).toHaveTextContent('310');
    expect(screen.getByTestId('channel-analytics-views-24h')).toHaveTextContent('120');
    expect(screen.getByTestId('channel-analytics-engagement')).toHaveTextContent('8.4%');
  });

  it('shows a dash where the server had no engagement rate', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, EMPTY_ANALYTICS);

    const screen = await render(
      <ChannelAnalyticsSheet
        visible
        chatId={CHANNEL.id}
        channelTitle="News"
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('channel-analytics-engagement')).toHaveTextContent('—');
    });
    // "No posts" is not "0% engagement" — the sheet does not round the
    // unknown down to a zero.
    expect(screen.getByTestId('channel-analytics-engagement')).not.toHaveTextContent('0.0%');
    expect(screen.getByTestId('channel-analytics-no-posts')).toBeTruthy();
  });

  it('lists the posts with their views and reactions', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, ANALYTICS);

    const screen = await render(
      <ChannelAnalyticsSheet
        visible
        chatId={CHANNEL.id}
        channelTitle="News"
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('channel-analytics-top-posts')).toBeTruthy();
    });
    expect(screen.getByTestId('channel-analytics-top-posts')).toHaveTextContent(
      /The release is out/,
    );
    expect(screen.getByTestId('channel-analytics-top-posts')).toHaveTextContent(/200/);
  });

  it('says there are no views when the channel has none', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, EMPTY_ANALYTICS);

    const screen = await render(
      <ChannelAnalyticsSheet
        visible
        chatId={CHANNEL.id}
        channelTitle="News"
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('channel-analytics-no-views')).toBeTruthy();
    });
  });

  it('shows the server\'s refusal instead of an empty dashboard', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 403, {
      error: 'You are not a member of this chat',
    });

    const screen = await render(
      <ChannelAnalyticsSheet
        visible
        chatId={CHANNEL.id}
        channelTitle="News"
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('channel-analytics-error')).toBeTruthy();
    });
    expect(screen.getByTestId('channel-analytics-error')).toHaveTextContent(
      /You are not a member of this chat/,
    );
    // A failed fetch is not an empty channel: no number is shown at all.
    expect(screen.queryByTestId('channel-analytics-subscribers')).toBeNull();
  });

  it('does not fetch anything while it is closed', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, ANALYTICS);

    await render(
      <ChannelAnalyticsSheet
        visible={false}
        chatId={CHANNEL.id}
        channelTitle="News"
        onClose={() => {}}
      />,
    );

    expect(server.requests).toHaveLength(0);
  });
});

describe('the channel dashboard in the conversation', () => {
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

  it('offers the dashboard in a channel', async () => {
    server.reply('GET', `/channels/${CHANNEL.id}/analytics`, 200, ANALYTICS);

    const screen = await render(<ChatScreen chat={CHANNEL} onBack={jest.fn()} />);

    expect(screen.getByTestId('open-channel-analytics')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('open-channel-analytics'));

    await waitFor(() => {
      expect(screen.getByTestId('channel-analytics-subscribers')).toHaveTextContent('42');
    });
  });

  it('does not offer it in a group — the numbers are a broadcast\'s numbers', async () => {
    server.reply('GET', `/channels/${GROUP.id}/analytics`, 200, ANALYTICS);

    const screen = await render(<ChatScreen chat={GROUP} onBack={jest.fn()} />);

    expect(screen.queryByTestId('open-channel-analytics')).toBeNull();
  });
});
