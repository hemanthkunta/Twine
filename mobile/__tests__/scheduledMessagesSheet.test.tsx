import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import ScheduleMessageSheet, {
  exampleWhenText,
} from '../src/components/ScheduleMessageSheet';
import ScheduledMessagesSheet from '../src/components/ScheduledMessagesSheet';
import api from '../src/services/api';
import {
  FakeReply,
  FakeServer,
  uninstallFakeServer,
} from '../test/helpers/fakeServer';

const CHAT = 'chat_alice_bob_101';
const ALICE = 'usr_alice_001';

/** The row the backend answers with. */
function scheduled(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sched_1',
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

/** `YYYY-MM-DDTHH:mm` in the phone's own timezone — the form the field takes. */
function localInput(offsetMs: number): string {
  const date = new Date(Date.now() + offsetMs);
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * The list sheet is where the user finds out what is still queued, so it has
 * to tell the three states apart — loading, empty and failed — and it must
 * never show "nothing is scheduled" for a request that failed.
 */
describe('mobile scheduled messages sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('renders the pending scheduled messages the server answered with', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 200, {
      scheduled: [
        scheduled({ id: 'sched_1', content_text: 'Deploy at noon?' }),
        scheduled({
          id: 'sched_2',
          content_text: 'Stand-up at ten',
          scheduled_at: '2026-12-02 10:00:00',
        }),
      ],
    });

    const screen = await render(
      <ScheduledMessagesSheet chatId={CHAT} onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('scheduled-row-sched_1')).toBeTruthy();
    });

    expect(screen.getByTestId('scheduled-row-sched_1')).toHaveTextContent(
      /Deploy at noon\?/,
    );
    expect(screen.getByTestId('scheduled-row-sched_2')).toHaveTextContent(
      /Stand-up at ten/,
    );
    // The server's timestamp is UTC; the row shows a real time, not a raw
    // database column.
    expect(screen.getByTestId('scheduled-time-sched_1')).toHaveTextContent(/2026/);

    const requests = server.requestsFor('GET', `/chats/${CHAT}/scheduled`);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('shows an empty state when the chat has nothing scheduled', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 200, { scheduled: [] });

    const screen = await render(
      <ScheduledMessagesSheet chatId={CHAT} onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('scheduled-empty')).toBeTruthy();
    });
    expect(screen.queryByTestId('scheduled-error')).toBeNull();
  });

  it('shows the failure the server answered with instead of an empty list', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 403, {
      error: 'You are not a member of this chat',
    });

    const screen = await render(
      <ScheduledMessagesSheet chatId={CHAT} onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('scheduled-error')).toBeTruthy();
    });
    expect(screen.getByTestId('scheduled-error')).toHaveTextContent(
      /You are not a member of this chat/,
    );
    // A failed list is never shown as "nothing is scheduled".
    expect(screen.queryByTestId('scheduled-empty')).toBeNull();
  });

  it('shows a loading state while the list is on its way', async () => {
    let release: ((reply: FakeReply) => void) | null = null;
    server.on('GET', `/chats/${CHAT}/scheduled`, () =>
      new Promise<FakeReply>((resolve) => {
        release = resolve;
      }),
    );

    const screen = await render(
      <ScheduledMessagesSheet chatId={CHAT} onClose={() => {}} />,
    );

    expect(screen.getByTestId('scheduled-loading')).toBeTruthy();

    await act(async () => {
      release?.({ status: 200, body: { scheduled: [] } });
    });

    await waitFor(() => {
      expect(screen.getByTestId('scheduled-empty')).toBeTruthy();
    });
    expect(screen.queryByTestId('scheduled-loading')).toBeNull();
  });

  it('cancels a scheduled message and drops the row', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 200, {
      scheduled: [scheduled({ id: 'sched_1' })],
    });
    server.reply('DELETE', '/scheduled-messages/sched_1', 200, { success: true });

    const screen = await render(
      <ScheduledMessagesSheet chatId={CHAT} onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('scheduled-row-sched_1')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('scheduled-cancel-sched_1'));

    await waitFor(() => {
      expect(screen.queryByTestId('scheduled-row-sched_1')).toBeNull();
    });
    expect(server.requestsFor('DELETE', '/scheduled-messages/sched_1')).toHaveLength(
      1,
    );
  });

  it('keeps the row and says why when the server refuses the cancel', async () => {
    server.reply('GET', `/chats/${CHAT}/scheduled`, 200, {
      scheduled: [scheduled({ id: 'sched_1' })],
    });
    server.reply('DELETE', '/scheduled-messages/sched_1', 404, {
      error: 'Scheduled message not found',
    });

    const screen = await render(
      <ScheduledMessagesSheet chatId={CHAT} onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('scheduled-row-sched_1')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('scheduled-cancel-sched_1'));

    await waitFor(() => {
      expect(screen.getByTestId('scheduled-cancel-error')).toBeTruthy();
    });
    expect(screen.getByTestId('scheduled-cancel-error')).toHaveTextContent(
      /Scheduled message not found/,
    );
    // The message is still queued, so it is still on screen.
    expect(screen.getByTestId('scheduled-row-sched_1')).toBeTruthy();
  });
});

/**
 * The schedule sheet has to be honest about what the backend does with a
 * scheduled message: it stores the body in plaintext and sends it when its
 * sweep runs. And it must not schedule anything into an encrypted chat.
 */
describe('mobile schedule message sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('queues the message with the text and the chosen time', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 200, { scheduled: scheduled() });
    const onScheduled = jest.fn();
    const onClose = jest.fn();

    const screen = await render(
      <ScheduleMessageSheet
        chatId={CHAT}
        chatTitle="Alice"
        isE2ee={false}
        onClose={onClose}
        onScheduled={onScheduled}
      />,
    );

    const when = localInput(60 * 60 * 1000);
    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-content'),
      'Deploy at noon?',
    );
    await fireEvent.changeText(screen.getByTestId('schedule-sheet-when'), when);
    await fireEvent.press(screen.getByTestId('schedule-sheet-submit'));

    await waitFor(() => {
      expect(server.requestsFor('POST', `/chats/${CHAT}/schedule`)).toHaveLength(1);
    });
    expect(server.requestsFor('POST', `/chats/${CHAT}/schedule`)[0].body).toEqual({
      content: 'Deploy at noon?',
      scheduledAt: new Date(when).toISOString(),
    });

    expect(onScheduled).toHaveBeenCalledTimes(1);
    const handedOver = onScheduled.mock.calls[0][0] as { id?: string };
    expect(handedOver.id).toBe('sched_1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('fills the time from a quick preset', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 200, { scheduled: scheduled() });

    const screen = await render(
      <ScheduleMessageSheet chatId={CHAT} onClose={() => {}} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-content'),
      'Deploy at noon?',
    );
    await fireEvent.press(screen.getByTestId('schedule-sheet-preset-1h'));

    const whenText = screen.getByTestId('schedule-sheet-when').props.value;
    expect(whenText).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

    await fireEvent.press(screen.getByTestId('schedule-sheet-submit'));

    await waitFor(() => {
      expect(server.requestsFor('POST', `/chats/${CHAT}/schedule`)).toHaveLength(1);
    });
    const sent = new Date(
      server.requestsFor('POST', `/chats/${CHAT}/schedule`)[0].body.scheduledAt,
    ).getTime();
    expect(sent).toBeGreaterThan(Date.now());
    expect(sent).toBeLessThanOrEqual(Date.now() + 61 * 60 * 1000);
  });

  it('tells the user that the body is stored in plaintext and sent by the sweep', async () => {
    const screen = await render(
      <ScheduleMessageSheet chatId={CHAT} onClose={() => {}} />,
    );

    expect(screen.getByTestId('schedule-sheet-plaintext-warning')).toHaveTextContent(
      /plaintext/i,
    );
    expect(screen.getByTestId('schedule-sheet-sweep-warning')).toHaveTextContent(
      /15 seconds/,
    );
  });

  it('refuses to schedule into an encrypted chat, says why, and sends nothing', async () => {
    const screen = await render(
      <ScheduleMessageSheet chatId={CHAT} isE2ee onClose={() => {}} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-content'),
      'Deploy at noon?',
    );
    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-when'),
      localInput(60 * 60 * 1000),
    );

    expect(screen.getByTestId('schedule-sheet-e2ee-warning')).toHaveTextContent(
      /stored on the server in plaintext/,
    );
    expect(screen.getByTestId('schedule-sheet-disabled-reason')).toHaveTextContent(
      /plaintext/i,
    );
    expect(
      screen.getByTestId('schedule-sheet-submit').props.accessibilityState.disabled,
    ).toBe(true);

    await fireEvent.press(screen.getByTestId('schedule-sheet-submit'));

    // The plaintext never reaches the server — that is the whole point.
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a time in the past and sends nothing', async () => {
    const screen = await render(
      <ScheduleMessageSheet chatId={CHAT} onClose={() => {}} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-content'),
      'Deploy at noon?',
    );
    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-when'),
      '2020-01-01T09:00',
    );

    expect(screen.getByTestId('schedule-sheet-disabled-reason')).toHaveTextContent(
      /in the future/i,
    );
    expect(
      screen.getByTestId('schedule-sheet-submit').props.accessibilityState.disabled,
    ).toBe(true);

    await fireEvent.press(screen.getByTestId('schedule-sheet-submit'));

    expect(server.requests).toHaveLength(0);
  });

  /**
   * The example the time field shows must be in the **future**.
   *
   * It used to be a fixed date written into the source (`2026-12-01T09:00`).
   * That date expired with the build: the sheet told a person to type a time
   * in the past and then refused the very example it had just given ("Pick a
   * time in the future"). The example is computed from the phone's clock now —
   * tomorrow at nine — so it cannot expire.
   */
  it('offers an example time that is still in the future', async () => {
    const example = exampleWhenText();
    expect(example).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    // Parsed as the phone's own local time, and strictly in the future.
    expect(new Date(example).getTime()).toBeGreaterThan(Date.now());

    const screen = await render(
      <ScheduleMessageSheet chatId={CHAT} onClose={() => {}} />,
    );
    expect(screen.getByTestId('schedule-sheet-when').props.placeholder).toBe(example);

    // The hint on the disabled button carries the same example, so it can
    // never point at a time the sheet would refuse.
    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-content'),
      'Deploy at noon?',
    );
    const reason = screen.getByTestId('schedule-sheet-disabled-reason');
    expect(reason.props.children).toContain(example);
  });

  it('refuses an empty message and sends nothing', async () => {
    const screen = await render(
      <ScheduleMessageSheet chatId={CHAT} onClose={() => {}} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-when'),
      localInput(60 * 60 * 1000),
    );

    expect(screen.getByTestId('schedule-sheet-disabled-reason')).toHaveTextContent(
      /write the message/i,
    );

    await fireEvent.press(screen.getByTestId('schedule-sheet-submit'));

    expect(server.requests).toHaveLength(0);
  });

  it('reports a refused schedule and keeps the sheet open', async () => {
    server.reply('POST', `/chats/${CHAT}/schedule`, 400, {
      error: 'Message text must be 1-10000 characters',
    });
    const onClose = jest.fn();

    const screen = await render(
      <ScheduleMessageSheet chatId={CHAT} onClose={onClose} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-content'),
      'Deploy at noon?',
    );
    await fireEvent.changeText(
      screen.getByTestId('schedule-sheet-when'),
      localInput(60 * 60 * 1000),
    );
    await fireEvent.press(screen.getByTestId('schedule-sheet-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('schedule-sheet-error')).toBeTruthy();
    });
    expect(screen.getByTestId('schedule-sheet-error')).toHaveTextContent(
      /Message text must be 1-10000 characters/,
    );
    // The sheet stays open: nothing was scheduled.
    expect(onClose).not.toHaveBeenCalled();
  });
});
