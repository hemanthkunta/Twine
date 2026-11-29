import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import api from '../src/services/api';
import GroupMembersSheet from '../src/components/GroupMembersSheet';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat } from '../src/types';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

const GROUP: Chat = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
};

const CHANNEL: Chat = { ...GROUP, id: 'chat_channel_1', type: 'CHANNEL', title: 'News' };

const MEMBERS = [
  {
    id: 'cm_1',
    chat_id: 'chat_group_1',
    user_id: ALICE,
    role: 'OWNER' as const,
    unread_count: 0,
    is_muted: false,
    joined_at: '2026-01-01 00:00:00',
    user: { id: ALICE, username: 'alice', display_name: 'Alice' },
  },
  {
    id: 'cm_2',
    chat_id: 'chat_group_1',
    user_id: BOB,
    role: 'MEMBER' as const,
    unread_count: 0,
    is_muted: false,
    joined_at: '2026-01-01 00:00:00',
    user: { id: BOB, username: 'bob', display_name: 'Bob' },
  },
];

/**
 * The member list is where the group administration lives. The checks below
 * pin down that the sheet shows the truth about who may do what — an owner
 * may administer, an ordinary member may not, and the owner cannot leave a
 * chat that would be left without an owner.
 */
describe('mobile group members sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('lists the members with their roles', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    expect(screen.getByTestId(`member-${ALICE}`)).toBeTruthy();
    expect(screen.getByTestId(`member-${BOB}`)).toBeTruthy();
    expect(screen.getByTestId(`member-${BOB}`)).toHaveTextContent(/MEMBER/);
  });

  it('offers the administration actions to an owner', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    expect(screen.getByTestId('open-add-members')).toBeTruthy();
    expect(screen.getByTestId(`promote-${BOB}`)).toBeTruthy();
    expect(screen.getByTestId(`remove-${BOB}`)).toBeTruthy();
    // The owner may not be removed or demoted.
    expect(screen.queryByTestId(`promote-${ALICE}`)).toBeNull();
    expect(screen.queryByTestId(`remove-${ALICE}`)).toBeNull();
  });

  it('offers the administration actions to an admin', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, {
      members: [
        { ...MEMBERS[0], user_id: ALICE, role: 'OWNER' },
        { ...MEMBERS[1], user_id: ALICE, role: 'ADMIN' },
        { ...MEMBERS[1], id: 'cm_3', user_id: BOB, role: 'MEMBER' },
      ],
    });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    expect(screen.getByTestId('open-add-members')).toBeTruthy();
    expect(screen.getByTestId(`promote-${BOB}`)).toBeTruthy();
  });

  it('offers no administration actions to an ordinary member', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={BOB} onClose={() => {}} />,
    );

    expect(screen.queryByTestId('open-add-members')).toBeNull();
    expect(screen.queryByTestId(`promote-${ALICE}`)).toBeNull();
    expect(screen.queryByTestId(`remove-${ALICE}`)).toBeNull();
    // A member may leave.
    expect(screen.getByTestId('leave-chat')).toBeTruthy();
  });

  it('does not offer leaving to the owner', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    expect(screen.queryByTestId('leave-chat')).toBeNull();
    expect(screen.getByText(/Hand the ownership over/i)).toBeTruthy();
  });

  it('promotes a member', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });
    server.reply('PUT', '/chats/chat_group_1/members/usr_bob_002', 200, {
      members: [{ ...MEMBERS[1], role: 'ADMIN' }, MEMBERS[0]],
    });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    await fireEvent.press(screen.getByTestId(`promote-${BOB}`));

    const requests = server.requestsFor('PUT', '/chats/chat_group_1/members/usr_bob_002');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ role: 'ADMIN' });
    expect(screen.getByTestId(`member-${BOB}`)).toHaveTextContent(/ADMIN/);
  });

  it('removes a member', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });
    server.reply('DELETE', '/chats/chat_group_1/members/usr_bob_002', 200, { success: true });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    await fireEvent.press(screen.getByTestId(`remove-${BOB}`));

    expect(
      server.requestsFor('DELETE', '/chats/chat_group_1/members/usr_bob_002'),
    ).toHaveLength(1);
  });

  it("shows the server's refusal", async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });
    server.reply('DELETE', '/chats/chat_group_1/members/usr_bob_002', 403, {
      error: 'Only the owner can remove an admin',
      code: 'ONLY_OWNER_CAN_CHANGE_ADMIN',
    });

    const screen = await render(
      <GroupMembersSheet visible chat={GROUP} currentUserId={ALICE} onClose={() => {}} />,
    );

    await fireEvent.press(screen.getByTestId(`remove-${BOB}`));

    expect(screen.getByTestId('group-members-error')).toHaveTextContent(
      'Only the owner can remove an admin',
    );
  });

  it('explains what a channel is', async () => {
    server.reply('GET', '/chats/chat_channel_1/members', 200, { members: MEMBERS });

    const screen = await render(
      <GroupMembersSheet visible chat={CHANNEL} currentUserId={ALICE} onClose={() => {}} />,
    );

    expect(screen.getByTestId('channel-note')).toHaveTextContent(/broadcast-only/i);
  });

  it('leaves the chat', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });
    server.reply('POST', '/chats/chat_group_1/leave', 200, { success: true });

    let left = false;
    const screen = await render(
      <GroupMembersSheet
        visible
        chat={GROUP}
        currentUserId={BOB}
        onClose={() => {}}
        onLeft={() => (left = true)}
      />,
    );

    await fireEvent.press(screen.getByTestId('leave-chat'));

    expect(server.requestsFor('POST', '/chats/chat_group_1/leave')).toHaveLength(1);
    expect(left).toBe(true);
  });
});
