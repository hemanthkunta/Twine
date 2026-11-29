import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import PollCard from '../src/components/PollCard';
import PollComposer from '../src/components/PollComposer';
import type { Poll } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';
const CHAT = 'chat_alice_bob_101';
const POLL_ID = 'poll_abc123';
const OPTION_A = 'opt_0_aaaaaa';
const OPTION_B = 'opt_1_bbbbbb';

function poll(overrides: Partial<Poll> = {}): Poll {
  return {
    id: POLL_ID,
    question: 'Lunch?',
    options: [
      { id: OPTION_A, text: 'Pizza', vote_count: 3, voter_ids: [ALICE] },
      { id: OPTION_B, text: 'Salad', vote_count: 1, voter_ids: [BOB] },
    ],
    is_anonymous: false,
    total_votes: 4,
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
 * The poll card is the first place the mobile user ever sees a poll, so it
 * has to tell the real tallies from the states the user can act on: a poll
 * nobody voted on, a vote the user already cast, a poll that is closed and a
 * vote the server refused.
 */
describe('mobile poll card', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('renders the question, the real counts and their share of the total', async () => {
    const screen = await render(
      <PollCard poll={poll()} currentUserId={ALICE} />,
    );

    expect(screen.getByTestId('poll-question')).toHaveTextContent('Lunch?');
    expect(screen.getByTestId('poll-option-opt_0_aaaaaa-count')).toHaveTextContent(
      '3 votes',
    );
    expect(screen.getByTestId('poll-option-opt_1_bbbbbb-count')).toHaveTextContent(
      '1 vote',
    );
    // Three of four votes is 75 %, one of four is 25 %.
    expect(screen.getByTestId('poll-option-opt_0_aaaaaa-share')).toHaveTextContent(
      '75%',
    );
    expect(screen.getByTestId('poll-option-opt_1_bbbbbb-share')).toHaveTextContent(
      '25%',
    );
    expect(screen.getByTestId('poll-total')).toHaveTextContent('4 votes');
  });

  it('marks the vote the user already cast', async () => {
    const screen = await render(
      <PollCard poll={poll()} currentUserId={ALICE} />,
    );

    expect(screen.getByTestId('poll-option-opt_0_aaaaaa-marker')).toHaveTextContent(
      '●',
    );
    expect(screen.getByTestId('poll-option-opt_1_bbbbbb-marker')).toHaveTextContent(
      '○',
    );
    expect(screen.getByTestId('poll-status')).toHaveTextContent('Vote recorded ✓');
  });

  it('renders a poll nobody voted on yet', async () => {
    const empty = poll({
      options: [
        { id: OPTION_A, text: 'Pizza', vote_count: 0, voter_ids: [] },
        { id: OPTION_B, text: 'Salad', vote_count: 0, voter_ids: [] },
      ],
      total_votes: 0,
    });

    const screen = await render(
      <PollCard poll={empty} currentUserId={ALICE} />,
    );

    expect(screen.getByTestId('poll-option-opt_0_aaaaaa-count')).toHaveTextContent(
      '0 votes',
    );
    expect(screen.getByTestId('poll-total')).toHaveTextContent('0 votes');
    // Without a vote there is no share to show — nothing is made up.
    expect(screen.queryByTestId('poll-option-opt_0_aaaaaa-share')).toBeNull();
    expect(screen.getByTestId('poll-status')).toHaveTextContent(
      'Tap an option to vote',
    );
  });

  it('sends the vote when an option is tapped', async () => {
    const updated = poll({
      options: [
        {
          id: OPTION_A,
          text: 'Pizza',
          vote_count: 3,
          voter_ids: [BOB, 'usr_charlie_003', 'usr_diana_004'],
        },
        { id: OPTION_B, text: 'Salad', vote_count: 2, voter_ids: [ALICE, BOB] },
      ],
      total_votes: 5,
    });
    server.reply('POST', '/polls/vote', 200, { poll: updated });

    const screen = await render(
      <PollCard poll={poll()} currentUserId={ALICE} />,
    );

    await fireEvent.press(screen.getByTestId('poll-option-opt_1_bbbbbb'));

    await waitFor(() => {
      expect(server.requestsFor('POST', '/polls/vote')).toHaveLength(1);
    });
    expect(server.requestsFor('POST', '/polls/vote')[0].body).toEqual({
      pollId: POLL_ID,
      optionId: OPTION_B,
    });

    // The card shows what the server answered, not what it hoped for.
    await waitFor(() => {
      expect(screen.getByTestId('poll-option-opt_1_bbbbbb-count')).toHaveTextContent(
        '2 votes',
      );
    });
    expect(screen.getByTestId('poll-option-opt_1_bbbbbb-marker')).toHaveTextContent(
      '●',
    );
    expect(screen.getByTestId('poll-total')).toHaveTextContent('5 votes');
  });

  it('does not offer a vote on a closed poll', async () => {
    const screen = await render(
      <PollCard poll={poll({ closed: true })} currentUserId={ALICE} />,
    );

    expect(screen.getByTestId('poll-closed')).toHaveTextContent(
      'This poll is closed',
    );

    await fireEvent.press(screen.getByTestId('poll-option-opt_1_bbbbbb'));

    // Nothing was sent: a closed poll cannot be voted on.
    expect(server.requestsFor('POST', '/polls/vote')).toHaveLength(0);
  });

  it('shows why a vote failed and keeps the poll as it was', async () => {
    server.reply('POST', '/polls/vote', 400, { error: 'Poll option not found' });

    const screen = await render(
      <PollCard poll={poll()} currentUserId={ALICE} />,
    );

    await fireEvent.press(screen.getByTestId('poll-option-opt_1_bbbbbb'));

    await waitFor(() => {
      expect(screen.getByTestId('poll-error')).toHaveTextContent(
        'Vote failed: Poll option not found',
      );
    });
    // The counts did not move: the vote never happened.
    expect(screen.getByTestId('poll-total')).toHaveTextContent('4 votes');
    expect(screen.queryByTestId('poll-closed')).toBeNull();
  });

  it('treats the server\'s 404 as a poll that is closed', async () => {
    server.reply('POST', '/polls/vote', 404, { error: 'Poll not found or closed' });

    const screen = await render(
      <PollCard poll={poll()} currentUserId={ALICE} />,
    );

    await fireEvent.press(screen.getByTestId('poll-option-opt_1_bbbbbb'));

    await waitFor(() => {
      expect(screen.getByTestId('poll-closed')).toHaveTextContent(
        'This poll is closed',
      );
    });
  });
});

/**
 * The composer is the only way to create a poll from the phone, so it has to
 * send exactly what the backend asks for — a chat, a question and at least
 * two options.
 */
describe('mobile poll composer', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('creates a poll with the question and the options', async () => {
    server.reply('POST', '/polls/create', 200, { message: pollMessage() });
    const onCreated = jest.fn();

    const screen = await render(
      <PollComposer chatId={CHAT} onClose={() => {}} onCreated={onCreated} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('poll-composer-question'),
      'Lunch?',
    );
    await fireEvent.changeText(
      screen.getByTestId('poll-composer-option-0'),
      'Pizza',
    );
    await fireEvent.changeText(
      screen.getByTestId('poll-composer-option-1'),
      'Salad',
    );
    await fireEvent.press(screen.getByTestId('poll-composer-create'));

    await waitFor(() => {
      expect(server.requestsFor('POST', '/polls/create')).toHaveLength(1);
    });
    expect(server.requestsFor('POST', '/polls/create')[0].body).toEqual({
      chatId: CHAT,
      question: 'Lunch?',
      options: ['Pizza', 'Salad'],
      isAnonymous: true,
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('does not create a poll that is missing a question or an option', async () => {
    const screen = await render(
      <PollComposer chatId={CHAT} onClose={() => {}} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('poll-composer-option-0'),
      'Pizza',
    );
    await fireEvent.press(screen.getByTestId('poll-composer-create'));

    expect(server.requestsFor('POST', '/polls/create')).toHaveLength(0);
  });
});
