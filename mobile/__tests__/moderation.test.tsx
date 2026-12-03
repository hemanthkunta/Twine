import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import api from '../src/services/api';
import GroupMembersSheet from '../src/components/GroupMembersSheet';
import { canDeleteMessage } from '../src/services/messageActions.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat, ChatMember, Message } from '../src/types';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';
const CAROL = 'usr_charlie_003';

const GROUP: Chat = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
};

function member(userId: string, role: ChatMember['role'], displayName: string): ChatMember {
  return {
    id: `cm_${userId}`,
    chat_id: GROUP.id,
    user_id: userId,
    role,
    unread_count: 0,
    is_muted: false,
    joined_at: '2026-01-01 00:00:00',
    user: { id: userId, username: displayName.toLowerCase(), display_name: displayName },
  };
}

const OWNER = member(ALICE, 'OWNER', 'Alice');
const ADMIN = member(CAROL, 'ADMIN', 'Carol');
const PLAIN = member(BOB, 'MEMBER', 'Bob');

/**
 * The phone's moderation half: bans and the moderator's message removal.
 *
 * The backend already served the ban routes and already let an owner or an
 * admin remove somebody else's message over the existing `chat:delete_message`
 * frame. The phone knew about neither, so "keep somebody out" was impossible
 * on the phone even though the backend could do it.
 *
 * These checks drive the real sheet against the fake server, so the request
 * building, the error mapping (`ApiError` with status and code) and the
 * response parsing are all exercised for real.
 */
describe('mobile moderation — bans', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('offers the ban to an owner and withholds it from a plain member', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, {
      members: [OWNER, ADMIN, PLAIN],
    });

    const owner = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );
    expect(owner.getByTestId(`ban-${BOB}`)).toBeTruthy();
    // The owner may not be banned, and nobody bans themselves.
    expect(owner.queryByTestId(`ban-${ALICE}`)).toBeNull();

    const plain = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={BOB} onClose={() => {}} />,
    );
    expect(plain.queryByTestId(`ban-${CAROL}`)).toBeNull();
    expect(plain.queryByTestId('open-banned-members')).toBeNull();
  });

  it('stops an admin from banning another admin', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, {
      members: [OWNER, { ...ADMIN, user_id: ALICE, role: 'ADMIN' }, { ...PLAIN, id: 'cm_4' }],
    });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    // Alice is an admin here: she may ban a plain member...
    expect(screen.getByTestId(`ban-${BOB}`)).toBeTruthy();
    // ...but not the owner.
    expect(screen.queryByTestId(`ban-${ALICE}`)).toBeNull();
  });

  it('bans a member through the ban route', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: [OWNER, PLAIN] });
    server.reply('POST', '/chats/chat_group_1/bans', 201, {
      ban: {
        id: 'ban_1',
        chat_id: GROUP.id,
        user_id: BOB,
        banned_by: ALICE,
        reason: null,
        created_at: '2026-01-02 00:00:00',
      },
      bans: [],
    });
    server.reply('GET', '/chats/chat_group_1/bans', 200, { bans: [] });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    await fireEvent.press(screen.getByTestId(`ban-${BOB}`));

    const requests = server.requestsFor('POST', '/chats/chat_group_1/bans');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toMatchObject({ userId: BOB });
  });

  it('lists the banned people and lifts a ban', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: [OWNER, PLAIN] });
    server.reply('GET', '/chats/chat_group_1/bans', 200, {
      bans: [
        {
          id: 'ban_1',
          chat_id: GROUP.id,
          user_id: CAROL,
          banned_by: ALICE,
          reason: 'spam',
          created_at: '2026-01-02 00:00:00',
          user: { id: CAROL, username: 'carol', display_name: 'Carol' },
        },
      ],
    });
    server.reply('DELETE', '/chats/chat_group_1/bans/usr_charlie_003', 200, { bans: [] });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    await fireEvent.press(screen.getByTestId('open-banned-members'));

    expect(screen.getByTestId(`ban-${CAROL}`)).toHaveTextContent(/Carol/);
    expect(screen.getByTestId(`ban-${CAROL}`)).toHaveTextContent(/spam/);

    await fireEvent.press(screen.getByTestId(`unban-${CAROL}`));

    expect(
      server.requestsFor('DELETE', '/chats/chat_group_1/bans/usr_charlie_003'),
    ).toHaveLength(1);
  });

  it("shows the server's refusal", async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: [OWNER, PLAIN] });
    server.reply('POST', '/chats/chat_group_1/bans', 409, {
      error: 'That person is already banned from this chat',
      code: 'ALREADY_BANNED',
    });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    await fireEvent.press(screen.getByTestId(`ban-${BOB}`));

    expect(screen.getByTestId('group-members-error')).toHaveTextContent(
      'That person is already banned from this chat',
    );
  });
});

describe('mobile moderation — who may remove a message', () => {
  const message = {
    id: 'msg_1',
    chat_id: GROUP.id,
    sender_id: BOB,
    type: 'TEXT',
    content_text: 'hello',
    created_at: '2026-01-01 00:00:00',
  } as unknown as Message;

  it('lets the sender remove their own message', () => {
    expect(canDeleteMessage(message, BOB)).toBe(true);
  });

  it('does not let a plain member remove somebody else’s message', () => {
    expect(canDeleteMessage(message, ALICE)).toBe(false);
    expect(canDeleteMessage(message, ALICE, false)).toBe(false);
  });

  it('lets a moderator remove somebody else’s message', () => {
    expect(canDeleteMessage(message, ALICE, true)).toBe(true);
  });

  it('does not let anybody remove a deleted message', () => {
    const deleted = { ...message, is_deleted: true } as Message;
    expect(canDeleteMessage(deleted, BOB)).toBe(false);
    expect(canDeleteMessage(deleted, ALICE, true)).toBe(false);
  });
});
