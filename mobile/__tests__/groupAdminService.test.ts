import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api from '../src/services/api';
import {
  GROUP_ADMIN_ERROR_CODES,
  GroupAdminService,
} from '../src/services/groupAdmin.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const MEMBERS = [
  {
    id: 'cm_1',
    chat_id: 'chat_group_1',
    user_id: 'usr_alice_001',
    role: 'OWNER' as const,
    unread_count: 0,
    is_muted: false,
    joined_at: '2026-01-01 00:00:00',
    user: { id: 'usr_alice_001', username: 'alice', display_name: 'Alice' },
  },
  {
    id: 'cm_2',
    chat_id: 'chat_group_1',
    user_id: 'usr_bob_002',
    role: 'MEMBER' as const,
    unread_count: 0,
    is_muted: false,
    joined_at: '2026-01-01 00:00:00',
    user: { id: 'usr_bob_002', username: 'bob', display_name: 'Bob' },
  },
];

/**
 * The group administration service talks to the backend through
 * `ApiService.call`, so the request building, the error mapping (`ApiError`
 * with the server's status, message and code) and the response parsing are
 * all exercised for real against a fake server.
 *
 * The checks pin down the contract the backend gained — four administration
 * routes plus the two that already existed — and the two places where the
 * phone has to be stricter than the server:
 *
 *  - a 2xx answer that did not carry the member list is a failure (an empty
 *    member list is not the same as "the server did not answer"),
 *  - a 2xx answer that did not confirm the action is a failure.
 */
describe('mobile group administration service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('reads the member list', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, { members: MEMBERS });

    const members = await GroupAdminService.getMembers('chat_group_1');

    expect(members).toHaveLength(2);
    expect(members[0].role).toBe('OWNER');
    const requests = server.requestsFor('GET', '/chats/chat_group_1/members');
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('does not report an empty member list the server never sent', async () => {
    server.reply('GET', '/chats/chat_group_1/members', 200, {});

    await expect(GroupAdminService.getMembers('chat_group_1')).rejects.toMatchObject({
      code: GROUP_ADMIN_ERROR_CODES.responseInvalid,
    });
  });

  it('adds members', async () => {
    server.reply('POST', '/chats/chat_group_1/members', 201, { members: MEMBERS });

    const members = await GroupAdminService.addMembers('chat_group_1', [
      'usr_bob_002',
      'usr_bob_002',
      'usr_charlie_003',
    ]);

    expect(members).toHaveLength(2);
    const requests = server.requestsFor('POST', '/chats/chat_group_1/members');
    expect(requests[0].body).toEqual({ userIds: ['usr_bob_002', 'usr_charlie_003'] });
  });

  it('refuses to add nobody', async () => {
    await expect(GroupAdminService.addMembers('chat_group_1', [])).rejects.toMatchObject({
      code: GROUP_ADMIN_ERROR_CODES.userNotFound,
    });
    expect(server.requests).toHaveLength(0);
  });

  it("keeps the server's refusal and its code", async () => {
    server.reply('POST', '/chats/chat_group_1/members', 403, {
      error: 'Only the owner or an admin can perform this action',
      code: 'NOT_AN_ADMIN',
    });

    try {
      await GroupAdminService.addMembers('chat_group_1', ['usr_bob_002']);
      throw new Error('the add should have been refused');
    } catch (err: any) {
      expect(err.message).toMatch(/owner or an admin/i);
      expect(err.code).toBe('NOT_AN_ADMIN');
    }
  });

  it('removes a member', async () => {
    server.reply('DELETE', '/chats/chat_group_1/members/usr_bob_002', 200, { success: true });

    await GroupAdminService.removeMember('chat_group_1', 'usr_bob_002');

    const requests = server.requestsFor('DELETE', '/chats/chat_group_1/members/usr_bob_002');
    expect(requests).toHaveLength(1);
  });

  it('does not report a removal the server did not confirm', async () => {
    server.reply('DELETE', '/chats/chat_group_1/members/usr_bob_002', 200, {});

    await expect(
      GroupAdminService.removeMember('chat_group_1', 'usr_bob_002'),
    ).rejects.toMatchObject({ code: GROUP_ADMIN_ERROR_CODES.responseInvalid });
  });

  it('changes a role', async () => {
    server.reply('PUT', '/chats/chat_group_1/members/usr_bob_002', 200, { members: MEMBERS });

    await GroupAdminService.setRole('chat_group_1', 'usr_bob_002', 'ADMIN');

    const requests = server.requestsFor('PUT', '/chats/chat_group_1/members/usr_bob_002');
    expect(requests[0].body).toEqual({ role: 'ADMIN' });
  });

  it('refuses a role that does not exist', async () => {
    await expect(
      GroupAdminService.setRole('chat_group_1', 'usr_bob_002', 'SUPERUSER' as any),
    ).rejects.toMatchObject({ code: GROUP_ADMIN_ERROR_CODES.invalidRole });
    expect(server.requests).toHaveLength(0);
  });

  it('leaves a chat', async () => {
    server.reply('POST', '/chats/chat_group_1/leave', 200, { success: true });

    await GroupAdminService.leave('chat_group_1');

    expect(server.requestsFor('POST', '/chats/chat_group_1/leave')).toHaveLength(1);
  });

  it('does not report a departure the server did not confirm', async () => {
    server.reply('POST', '/chats/chat_group_1/leave', 200, {});

    await expect(GroupAdminService.leave('chat_group_1')).rejects.toMatchObject({
      code: GROUP_ADMIN_ERROR_CODES.responseInvalid,
    });
  });

  it('creates a group', async () => {
    server.reply('POST', '/groups/create', 201, {
      chat: { id: 'chat_group_new', type: 'GROUP', title: 'Team', is_e2ee: true },
    });

    const chat = await GroupAdminService.createGroup({
      title: '  Team  ',
      type: 'GROUP',
      memberIds: ['usr_bob_002'],
    });

    expect(chat.id).toBe('chat_group_new');
    const requests = server.requestsFor('POST', '/groups/create');
    expect(requests[0].body).toEqual({
      title: 'Team',
      description: undefined,
      type: 'GROUP',
      memberIds: ['usr_bob_002'],
    });
  });

  it('creates a channel', async () => {
    server.reply('POST', '/groups/create', 201, {
      chat: { id: 'chat_channel_new', type: 'CHANNEL', title: 'News', is_e2ee: true },
    });

    const chat = await GroupAdminService.createGroup({
      title: 'News',
      type: 'CHANNEL',
      memberIds: [],
    });

    expect(chat.type).toBe('CHANNEL');
  });

  it('refuses to create a group without a name', async () => {
    await expect(
      GroupAdminService.createGroup({ title: '   ', type: 'GROUP', memberIds: [] }),
    ).rejects.toMatchObject({ code: GROUP_ADMIN_ERROR_CODES.responseInvalid });
    expect(server.requests).toHaveLength(0);
  });

  it('does not report a group the server did not return', async () => {
    server.reply('POST', '/groups/create', 201, {});

    await expect(
      GroupAdminService.createGroup({ title: 'Team', type: 'GROUP', memberIds: [] }),
    ).rejects.toMatchObject({ code: GROUP_ADMIN_ERROR_CODES.responseInvalid });
  });
});
