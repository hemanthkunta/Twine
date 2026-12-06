import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api, { ApiError, NETWORK_ERROR_CODE } from '../src/services/api';
import { isPollClosedError, PollService } from '../src/services/poll.service';
import type { Poll } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const CHAT = 'chat_alice_bob_101';
const POLL_ID = 'poll_abc123';
const OPTION_A = 'opt_0_aaaaaa';
const OPTION_B = 'opt_1_bbbbbb';
const ALICE = 'usr_alice_001';

function poll(overrides: Partial<Poll> = {}): Poll {
  return {
    id: POLL_ID,
    question: 'Lunch?',
    options: [
      { id: OPTION_A, text: 'Pizza', vote_count: 0, voter_ids: [] },
      { id: OPTION_B, text: 'Salad', vote_count: 0, voter_ids: [] },
    ],
    is_anonymous: false,
    total_votes: 0,
    closed: false,
    ...overrides,
  };
}

/** The message the backend answers a poll creation with. */
function pollMessage(pollData: Poll = poll()) {
  return {
    id: 'msg_poll_1',
    chat_id: CHAT,
    sender_id: ALICE,
    type: 'POLL',
    content_text: '📊 Poll: Lunch?',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
    poll: pollData,
  };
}

/**
 * The polls feature talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with the server's status)
 * and the response parsing are all exercised for real against a fake server.
 *
 * The checks below pin down the contract the backend actually has — the
 * routes, the request bodies and the failures — so the mobile client cannot
 * quietly drift away from it.
 */
describe('mobile poll service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('creates a poll with the contract the backend expects', async () => {
    server.reply('POST', '/polls/create', 200, { message: pollMessage() });

    const message = await PollService.createPoll({
      chatId: CHAT,
      question: 'Lunch?',
      options: ['Pizza', 'Salad'],
      isAnonymous: true,
    });

    const requests = server.requestsFor('POST', '/polls/create');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({
      chatId: CHAT,
      question: 'Lunch?',
      options: ['Pizza', 'Salad'],
      isAnonymous: true,
    });
    // The request carries the access token, so it goes through the API client.
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');

    expect(message.poll.id).toBe(POLL_ID);
    expect(message.poll.options.map((option) => option.text)).toEqual([
      'Pizza',
      'Salad',
    ]);
  });

  it('leaves the optional fields out when the caller did not set them', async () => {
    server.reply('POST', '/polls/create', 200, { message: pollMessage() });

    await PollService.createPoll({
      chatId: CHAT,
      question: 'Lunch?',
      options: ['Pizza', 'Salad'],
    });

    expect(server.requestsFor('POST', '/polls/create')[0].body).toEqual({
      chatId: CHAT,
      question: 'Lunch?',
      options: ['Pizza', 'Salad'],
    });
  });

  it('reports the refusal of a poll the server will not create', async () => {
    server.reply('POST', '/polls/create', 400, {
      error: 'chatId, question, and at least 2 options are required',
    });

    let caught: unknown = null;
    try {
      await PollService.createPoll({
        chatId: CHAT,
        question: 'Lunch?',
        options: ['Pizza'],
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(400);
    expect((caught as ApiError).message).toBe(
      'chatId, question, and at least 2 options are required',
    );
  });

  it('votes and returns the poll with the new tally', async () => {
    const voted = poll({
      options: [
        { id: OPTION_A, text: 'Pizza', vote_count: 2, voter_ids: [ALICE, 'usr_bob_002'] },
        { id: OPTION_B, text: 'Salad', vote_count: 1, voter_ids: ['usr_charlie_003'] },
      ],
      total_votes: 3,
    });
    server.reply('POST', '/polls/vote', 200, { poll: voted });

    const updated = await PollService.votePoll(POLL_ID, OPTION_A);

    const requests = server.requestsFor('POST', '/polls/vote');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ pollId: POLL_ID, optionId: OPTION_A });

    expect(updated.total_votes).toBe(3);
    expect(updated.options[0].vote_count).toBe(2);
  });

  it('reports a refused vote as a failure, not as a poll without votes', async () => {
    server.reply('POST', '/polls/vote', 403, {
      error: 'You are not a member of this chat',
    });

    let caught: unknown = null;
    try {
      await PollService.votePoll(POLL_ID, OPTION_A);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(403);
    expect((caught as ApiError).message).toBe('You are not a member of this chat');
    // A refused vote never looks like a poll nobody voted on.
    expect((caught as ApiError).status).not.toBe(200);
  });

  it('recognises the answer the server gives for a closed poll', async () => {
    server.reply('POST', '/polls/vote', 404, { error: 'Poll not found or closed' });

    let caught: unknown = null;
    try {
      await PollService.votePoll(POLL_ID, OPTION_A);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
    expect(isPollClosedError(caught)).toBe(true);
  });

  it('does not mistake an ordinary failure for a closed poll', async () => {
    server.reply('POST', '/polls/vote', 400, { error: 'Poll option not found' });

    let caught: unknown = null;
    try {
      await PollService.votePoll(POLL_ID, OPTION_A);
    } catch (err) {
      caught = err;
    }

    expect(isPollClosedError(caught)).toBe(false);
  });

  it('reports a network failure as a failure, not as an empty poll', async () => {
    server.fail('POST', '/polls/vote');

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status, so the caller can tell it
    // apart from a refusal the server actually wrote.
    await expect(PollService.votePoll(POLL_ID, OPTION_A)).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });

  it('treats a vote the server answers without a poll as a failure', async () => {
    server.reply('POST', '/polls/vote', 200, {});

    let caught: unknown = null;
    try {
      await PollService.votePoll(POLL_ID, OPTION_A);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('POLL_VOTE_INCOMPLETE');
  });
});
