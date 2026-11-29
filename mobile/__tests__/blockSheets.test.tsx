import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import BlockContactSheet from '../src/components/BlockContactSheet';
import BlockedContactsSheet from '../src/components/BlockedContactsSheet';
import api from '../src/services/api';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const SELF_ID = 'usr_alice_001';
const TARGET_ID = 'usr_bob_002';

/**
 * Blocking is one of the few actions where the *meaning* matters as much as
 * the request: the backend refuses the delivery in both directions, keeps the
 * conversation, and never tells the other side.
 *
 * The checks below pin down that the sheet says what actually happens, asks
 * before it acts, and reports the server's own answer when the action is
 * refused.
 */
describe('mobile block sheets', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('says what blocking does and does not do', async () => {
    const screen = await render(
      <BlockContactSheet
        visible
        targetUserId={TARGET_ID}
        targetUserName="Bob"
        selfUserId={SELF_ID}
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('block-contact-title')).toHaveTextContent(/Block Bob\?/);
    const note = screen.getByTestId('block-contact-note');
    expect(note).toHaveTextContent(/not deleted/i);
    expect(note).toHaveTextContent(/not told/i);
  });

  it('asks before it blocks, then blocks what the server confirmed', async () => {
    server.reply('POST', `/users/${TARGET_ID}/block`, 200, {
      success: true,
      blocked_user_id: TARGET_ID,
    });

    const blocked: string[] = [];
    const screen = await render(
      <BlockContactSheet
        visible
        targetUserId={TARGET_ID}
        targetUserName="Bob"
        selfUserId={SELF_ID}
        onClose={() => {}}
        onBlocked={(id) => blocked.push(id)}
      />,
    );

    await fireEvent.press(screen.getByTestId('block-contact-action'));

    // Nothing is sent before the confirmation.
    expect(server.requestsFor('POST', `/users/${TARGET_ID}/block`)).toHaveLength(0);
    expect(screen.getByTestId('block-contact-confirm')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('block-contact-confirm'));

    await waitFor(() => {
      expect(server.requestsFor('POST', `/users/${TARGET_ID}/block`)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(blocked).toEqual([TARGET_ID]);
    });
    expect(screen.getByTestId('block-contact-status')).toHaveTextContent(
      /contact was blocked/i,
    );
  });

  it('can be cancelled before anything is sent', async () => {
    const screen = await render(
      <BlockContactSheet
        visible
        targetUserId={TARGET_ID}
        selfUserId={SELF_ID}
        onClose={() => {}}
      />,
    );

    await fireEvent.press(screen.getByTestId('block-contact-action'));
    await fireEvent.press(screen.getByTestId('block-contact-cancel'));

    expect(server.requests).toHaveLength(0);
    expect(screen.queryByTestId('block-contact-confirm')).toBeNull();
  });

  it('refuses to block yourself and sends nothing', async () => {
    const screen = await render(
      <BlockContactSheet
        visible
        targetUserId={SELF_ID}
        targetUserName="Alice"
        selfUserId={SELF_ID}
        onClose={() => {}}
      />,
    );

    await fireEvent.press(screen.getByTestId('block-contact-action'));
    await fireEvent.press(screen.getByTestId('block-contact-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('block-contact-error')).toHaveTextContent(
        /cannot block yourself/i,
      );
    });
    expect(server.requests).toHaveLength(0);
  });

  it("shows the server's own message when the block is refused", async () => {
    server.reply('POST', `/users/${TARGET_ID}/block`, 419, {
      error: 'Authentication required',
    });

    const screen = await render(
      <BlockContactSheet
        visible
        targetUserId={TARGET_ID}
        selfUserId={SELF_ID}
        onClose={() => {}}
      />,
    );

    await fireEvent.press(screen.getByTestId('block-contact-action'));
    await fireEvent.press(screen.getByTestId('block-contact-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('block-contact-error')).toHaveTextContent(
        /Authentication required/,
      );
    });
  });

  it('lists the blocked contacts and unblocks one', async () => {
    server.reply('GET', '/users/blocked', 200, { blockedUserIds: [TARGET_ID] });
    server.reply('POST', `/users/${TARGET_ID}/unblock`, 200, {
      success: true,
      unblocked_user_id: TARGET_ID,
    });

    const unblocked: string[] = [];
    const screen = await render(
      <BlockedContactsSheet
        visible
        knownContacts={[{ id: TARGET_ID, name: 'Bob' }]}
        onClose={() => {}}
        onUnblocked={(id) => unblocked.push(id)}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`blocked-contact-row-${TARGET_ID}`)).toBeTruthy();
    });
    // The known name is shown; the id stays visible underneath it.
    expect(screen.getByTestId(`blocked-contact-row-${TARGET_ID}`)).toHaveTextContent(
      /Bob/,
    );

    await fireEvent.press(screen.getByTestId(`blocked-contact-unblock-${TARGET_ID}`));

    await waitFor(() => {
      expect(
        server.requestsFor('POST', `/users/${TARGET_ID}/unblock`),
      ).toHaveLength(1);
    });
    await waitFor(() => {
      expect(unblocked).toEqual([TARGET_ID]);
    });
  });

  it('shows a contact it does not know by its id rather than a made-up name', async () => {
    server.reply('GET', '/users/blocked', 200, { blockedUserIds: ['usr_unknown_999'] });

    const screen = await render(
      <BlockedContactsSheet visible knownContacts={[]} onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('blocked-contact-row-usr_unknown_999')).toBeTruthy();
    });
    expect(screen.getByTestId('blocked-contact-row-usr_unknown_999')).toHaveTextContent(
      /usr_unknown_999/,
    );
  });

  it('says so when nobody is blocked', async () => {
    server.reply('GET', '/users/blocked', 200, { blockedUserIds: [] });

    const screen = await render(
      <BlockedContactsSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('blocked-contacts-empty')).toHaveTextContent(
        /not blocked anybody/i,
      );
    });
  });

  it('shows the failure when the blocked list cannot be loaded', async () => {
    server.reply('GET', '/users/blocked', 500, { error: 'The server is having a moment' });

    const screen = await render(
      <BlockedContactsSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('blocked-contacts-error')).toHaveTextContent(
        /The server is having a moment/,
      );
    });
  });
});
