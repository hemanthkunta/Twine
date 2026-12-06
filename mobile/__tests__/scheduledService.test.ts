import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api, { ApiError, NETWORK_ERROR_CODE } from '../src/services/api';
import {
  E2EE_SCHEDULING_REFUSAL,
  parseScheduledAt,
  ScheduledMessageService,
} from '../src/services/scheduled.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const CHAT = 'chat_alice_bob_101';
const ALICE = 'usr_alice_001';
const SCHED_ID = 'sched_abc123';

/** A time the server will accept: an hour from now, as a UTC ISO string. */
const FUTURE_ISO = new Date(Date.now() + 60 * 60 * 1000).toISOString();

/** The row the backend answers with. */
function scheduled(overrides: Record<string, unknown> = {}) {
  return {
    id: SCHED_ID,
    chat_id: CHAT,
    sender_id: ALICE,
    reply_to_message_id: null,
    content_text: 'Deploy at noon?',
    type: 'TEXT',
    media_url: null,
    media_metadata: null,
    scheduled_at: '2026-12-01 09:00:00',
    sent_message_id: null,
    created_at: '2026-11-29 10:00:00',
    ...overrides,
  };
}

/**
 * The scheduled-message service talks to the backend through `ApiService.call`,
 * so the request building, the error mapping (`ApiError` with status and the
 * server's message) and the response parsing are all exercised for real
 * against a fake server.
 *
 * The checks below pin down the contract the backend actually has — the
 * routes, the request bodies and the failures — and the two client-side
 * refusals that protect the user from a request the server would accept but
 * should not have received.
 */
describe('mobile scheduled message service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('schedules a message with the contract the backend expects', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 200, { scheduled: scheduled() });

    const message = await ScheduledMessageService.schedule({
      chatId: CHAT,
      content: 'Deploy at noon?',
      scheduledAt: FUTURE_ISO,
    });

    const requests = server.requestsFor('POST', `/chats/${CHAT}/schedule`);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({
      content: 'Deploy at noon?',
      scheduledAt: FUTURE_ISO,
    });
    // The request carries the access token, so it goes through the API client.
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');

    expect(message.id).toBe(SCHED_ID);
    expect(message.content_text).toBe('Deploy at noon?');
    expect(message.chat_id).toBe(CHAT);
  });

  it('leaves the optional fields out when the caller did not set them', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 200, { scheduled: scheduled() });

    await ScheduledMessageService.schedule({
      chatId: CHAT,
      content: 'Deploy at noon?',
      scheduledAt: FUTURE_ISO,
    });

    const body = server.requestsFor('POST', `/chats/${CHAT}/schedule`)[0].body;
    expect(Object.keys(body).sort()).toEqual(['content', 'scheduledAt']);
  });

  it('sends the optional fields when the caller set them', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 200, { scheduled: scheduled() });

    await ScheduledMessageService.schedule({
      chatId: CHAT,
      content: 'Deploy at noon?',
      scheduledAt: FUTURE_ISO,
      type: 'TEXT',
      replyToMessageId: 'msg_123',
      mediaUrl: '/uploads/file.png',
      mediaMetadata: { width: 10, height: 20 },
    });

    expect(server.requestsFor('POST', `/chats/${CHAT}/schedule`)[0].body).toEqual({
      content: 'Deploy at noon?',
      scheduledAt: FUTURE_ISO,
      type: 'TEXT',
      replyToMessageId: 'msg_123',
      mediaUrl: '/uploads/file.png',
      mediaMetadata: { width: 10, height: 20 },
    });
  });

  it('trims the text and sends it as a UTC timestamp', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 200, { scheduled: scheduled() });

    // A local timestamp *without* a zone, in the future — the server would
    // read it in *its* timezone, so the client normalises it to UTC first.
    // The date is relative on purpose: a hard-coded one turns into a test
    // that fails on the day it names.
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const localStamp =
      `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-` +
      `${String(tomorrow.getDate()).padStart(2, '0')}T09:00:00`;

    await ScheduledMessageService.schedule({
      chatId: CHAT,
      content: '  Deploy at noon?  ',
      scheduledAt: localStamp,
    });

    const body = server.requestsFor('POST', `/chats/${CHAT}/schedule`)[0].body;
    expect(body.content).toBe('Deploy at noon?');
    expect(body.scheduledAt).toBe(new Date(localStamp).toISOString());
  });

  it('refuses a message whose time is in the past without asking the server', async () => {
    let caught: unknown = null;
    try {
      await ScheduledMessageService.schedule({
        chatId: CHAT,
        content: 'Deploy at noon?',
        scheduledAt: '2020-01-01T09:00:00.000Z',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SCHEDULE_TIME_IN_PAST');
    // Nothing was sent: the server would only refuse it as well.
    expect(server.requests).toHaveLength(0);
  });

  it('refuses to schedule into an encrypted chat without asking the server', async () => {
    let caught: unknown = null;
    try {
      await ScheduledMessageService.schedule({
        chatId: CHAT,
        content: 'Deploy at noon?',
        scheduledAt: FUTURE_ISO,
        isE2ee: true,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SCHEDULE_REQUIRES_PLAINTEXT');
    expect((caught as ApiError).message).toBe(E2EE_SCHEDULING_REFUSAL);
    // The plaintext never reaches the server — that is the whole point.
    expect(server.requests).toHaveLength(0);
  });

  it('refuses an empty message without asking the server', async () => {
    let caught: unknown = null;
    try {
      await ScheduledMessageService.schedule({
        chatId: CHAT,
        content: '   ',
        scheduledAt: FUTURE_ISO,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SCHEDULE_CONTENT_REQUIRED');
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a timestamp that is not a date without asking the server', async () => {
    let caught: unknown = null;
    try {
      await ScheduledMessageService.schedule({
        chatId: CHAT,
        content: 'Deploy at noon?',
        scheduledAt: 'tomorrow-ish',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SCHEDULE_INVALID_TIME');
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a time beyond the server\'s one-year horizon', async () => {
    let caught: unknown = null;
    try {
      await ScheduledMessageService.schedule({
        chatId: CHAT,
        content: 'Deploy at noon?',
        scheduledAt: new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString(),
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SCHEDULE_TOO_FAR_AHEAD');
    expect(server.requests).toHaveLength(0);
  });

  it('lists the pending scheduled messages of a chat', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 200, {
      scheduled: [
        scheduled({ id: 'sched_1', content_text: 'First' }),
        scheduled({ id: 'sched_2', content_text: 'Second' }),
      ],
    });

    const items = await ScheduledMessageService.listPending(CHAT);

    const requests = server.requestsFor('GET', `/chats/${CHAT}/scheduled`);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');

    expect(items).toHaveLength(2);
    expect(items.map((item) => item.content_text)).toEqual(['First', 'Second']);
  });

  it('answers an empty list when the chat has nothing scheduled', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 200, { scheduled: [] });

    await expect(ScheduledMessageService.listPending(CHAT)).resolves.toEqual([]);
  });

  it('treats a 2xx without a list as a failure, not as an empty list', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 200, {});

    let caught: unknown = null;
    try {
      await ScheduledMessageService.listPending(CHAT);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SCHEDULE_RESPONSE_INVALID');
  });

  it('treats a 2xx without a scheduled message as a failure', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 200, {});

    let caught: unknown = null;
    try {
      await ScheduledMessageService.schedule({
        chatId: CHAT,
        content: 'Deploy at noon?',
        scheduledAt: FUTURE_ISO,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SCHEDULE_RESPONSE_INVALID');
  });

  it('cancels a scheduled message', async () => {
    server.reply('DELETE', `/scheduled-messages/${SCHED_ID}`, 200, { success: true });

    await expect(ScheduledMessageService.cancel(SCHED_ID)).resolves.toBeUndefined();

    const requests = server.requestsFor('DELETE', `/scheduled-messages/${SCHED_ID}`);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('reports a refused schedule as a failure, with the server\'s message', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 400, {
      error: 'content is required',
    });

    let caught: unknown = null;
    try {
      await ScheduledMessageService.schedule({
        chatId: CHAT,
        content: 'Deploy at noon?',
        scheduledAt: FUTURE_ISO,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(400);
    expect((caught as ApiError).message).toBe('content is required');
  });

  it('reports a chat the user is not a member of as a failure', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 403, {
      error: 'You are not a member of this chat',
    });

    let caught: unknown = null;
    try {
      await ScheduledMessageService.listPending(CHAT);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(403);
    expect((caught as ApiError).message).toBe('You are not a member of this chat');
  });

  it('reports a scheduled message that is gone as a failure', async () => {
    server.reply('DELETE', `/scheduled-messages/${SCHED_ID}`, 404, {
      error: 'Scheduled message not found',
    });

    let caught: unknown = null;
    try {
      await ScheduledMessageService.cancel(SCHED_ID);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
    expect((caught as ApiError).message).toBe('Scheduled message not found');
  });

  it('reports a network failure as a failure, not as a scheduled message', async () => {
    server.fail('POST', `/chats/${CHAT}/schedule`);

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status.
    await expect(
      ScheduledMessageService.schedule({
        chatId: CHAT,
        content: 'Deploy at noon?',
        scheduledAt: FUTURE_ISO,
      }),
    ).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });

  it('reports a network failure as a failure, not as an empty list', async () => {
    server.fail('GET', `/chats/${CHAT}/scheduled`);

    await expect(ScheduledMessageService.listPending(CHAT)).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });
});

/**
 * The server stores `scheduled_at` as `YYYY-MM-DD HH:MM:SS` in UTC — the
 * `toISOString()` of the moment with the `T` and the `Z` cut off. A client
 * that read that as local time would show a message the wrong number of
 * hours away.
 */
describe('the scheduled timestamp the server stores', () => {
  it('reads the bare timestamp as UTC', () => {
    const date = parseScheduledAt('2026-12-01 09:00:00');
    expect(date).not.toBeNull();
    expect(date!.toISOString()).toBe('2026-12-01T09:00:00.000Z');
  });

  it('reads a full ISO timestamp as it is', () => {
    const date = parseScheduledAt('2026-12-01T09:00:00.000Z');
    expect(date).not.toBeNull();
    expect(date!.toISOString()).toBe('2026-12-01T09:00:00.000Z');
  });

  it('has no date for a value that is not a date', () => {
    expect(parseScheduledAt('whenever')).toBeNull();
    expect(parseScheduledAt('')).toBeNull();
  });
});
