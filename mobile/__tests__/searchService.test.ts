import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api, { ApiError, NETWORK_ERROR_CODE } from '../src/services/api';
import { SearchService, SEARCH_MAX_RESULTS } from '../src/services/search.service';
import type { Message } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const CHAT = 'chat_alice_bob_101';
const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** A message as the backend's search route answers it. */
function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg_1',
    chat_id: CHAT,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: 'The deploy plan is ready',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
    sender: {
      id: ALICE,
      username: 'alice',
      display_name: 'Alice',
    },
    ...overrides,
  };
}

/**
 * The mobile search talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with status and code) and
 * the response parsing are all exercised for real against a fake server.
 *
 * The checks below pin down the contract the backend actually has — the
 * route, its query parameters, its cap and its failures — so the phone
 * cannot quietly drift away from it.
 */
describe('mobile search service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('asks the backend for the messages that match the query', async () => {
    server.reply('GET', '/messages/search?q=deploy%20plan', 200, {
      messages: [message()],
    });

    const result = await SearchService.searchMessages({ query: 'deploy plan' });

    const requests = server.requestsFor('GET', '/messages/search?q=deploy%20plan');
    expect(requests).toHaveLength(1);
    // The request carries the access token, so it goes through the API client.
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
    // A search is a read: nothing is sent in the body.
    expect(requests[0].body).toBeUndefined();

    expect(result.query).toBe('deploy plan');
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content_text).toBe('The deploy plan is ready');
  });

  it('sends only the filters the caller set', async () => {
    server.reply('GET', '/messages/search?q=hello', 200, { messages: [] });

    await SearchService.searchMessages({ query: 'hello' });

    const requests = server.requestsFor('GET', '/messages/search?q=hello');
    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe('/messages/search?q=hello');
  });

  it('passes the filters the backend understands', async () => {
    const path =
      '/messages/search?q=deploy&chatId=chat_alice_bob_101&senderId=usr_alice_001' +
      '&messageType=TEXT&startDate=2026-11-01&endDate=2026-11-29';
    server.reply('GET', path, 200, { messages: [] });

    await SearchService.searchMessages({
      query: 'deploy',
      chatId: CHAT,
      senderId: ALICE,
      messageType: 'TEXT',
      startDate: '2026-11-01',
      endDate: '2026-11-29',
    });

    expect(server.requestsFor('GET', path)).toHaveLength(1);
  });

  it('lets the server decide how many matches come back', async () => {
    server.reply('GET', '/messages/search?q=deploy', 200, { messages: [] });

    await SearchService.searchMessages({ query: 'deploy' });

    // The route has no paging: the server caps the answer itself and does not
    // report a total, so the client must not ask for a page or a count.
    const request = server.requestsFor('GET', '/messages/search?q=deploy')[0];
    expect(request.path).not.toContain('limit');
    expect(request.path).not.toContain('offset');
    expect(request.path).not.toContain('total');
    expect(SEARCH_MAX_RESULTS).toBe(30);
  });

  it('answers a search that matched nothing with an empty list', async () => {
    server.reply('GET', '/messages/search?q=deploy', 200, { messages: [] });

    const result = await SearchService.searchMessages({ query: 'deploy' });

    // "Nothing matched" is an answer, not a failure.
    expect(result.messages).toEqual([]);
  });

  it('reports a server error as a failure with its status and code', async () => {
    server.reply('GET', '/messages/search?q=deploy', 503, {
      error: 'Search is temporarily unavailable',
      code: 'SEARCH_UNAVAILABLE',
    });

    let caught: unknown = null;
    try {
      await SearchService.searchMessages({ query: 'deploy' });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(503);
    expect((caught as ApiError).code).toBe('SEARCH_UNAVAILABLE');
    expect((caught as ApiError).message).toBe('Search is temporarily unavailable');
  });

  it('reports a network failure as a failure, not as "nothing matched"', async () => {
    server.fail('GET', '/messages/search?q=deploy');

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status.
    await expect(
      SearchService.searchMessages({ query: 'deploy' }),
    ).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });

  it('refuses an empty query instead of listing the newest messages', async () => {
    let caught: unknown = null;
    try {
      await SearchService.searchMessages({ query: '   ' });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SEARCH_QUERY_REQUIRED');
    // The backend would answer an empty query with the newest messages of
    // every chat — those are not matches, so no request is made.
    expect(server.requests).toHaveLength(0);
  });

  it('treats an answer without a message list as a failure', async () => {
    server.reply('GET', '/messages/search?q=deploy', 200, {});

    let caught: unknown = null;
    try {
      await SearchService.searchMessages({ query: 'deploy' });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('SEARCH_RESPONSE_INVALID');
  });

  it('keeps the sender the server answered with', async () => {
    server.reply('GET', '/messages/search?q=deploy', 200, {
      messages: [
        message({
          id: 'msg_2',
          sender_id: BOB,
          content_text: 'Deploy at noon?',
          sender: { id: BOB, username: 'bob', display_name: 'Bob' },
        }),
      ],
    });

    const result = await SearchService.searchMessages({ query: 'deploy' });

    expect(result.messages[0].sender?.display_name).toBe('Bob');
    expect(result.messages[0].content_text).toBe('Deploy at noon?');
  });
});
