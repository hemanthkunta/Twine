import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api from '../src/services/api';
import {
  BLOCK_ERROR_CODES,
  BlockService,
} from '../src/services/block.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const SELF_ID = 'usr_alice_001';
const TARGET_ID = 'usr_bob_002';

/**
 * The block service talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with the server's status and
 * message) and the response parsing are all exercised for real against a fake
 * server.
 *
 * The checks pin down the contract the backend actually has — the three
 * blocking routes, the shape of their answers and the failures — and the two
 * places where the client has to be stricter than the server:
 *
 *  - blocking yourself is refused before the request leaves the device (the
 *    server answers `success: false` for it),
 *  - a 2xx answer that did not confirm the action is a failure, not a
 *    success.
 */
describe('mobile block service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('lists the blocked contacts', async () => {
    server.reply('GET', '/users/blocked', 200, {
      blockedUserIds: [TARGET_ID, 'usr_charlie_003'],
    });

    const ids = await BlockService.list();

    expect(ids).toEqual([TARGET_ID, 'usr_charlie_003']);
    const requests = server.requestsFor('GET', '/users/blocked');
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('reports an empty list as an empty list, not a failure', async () => {
    server.reply('GET', '/users/blocked', 200, { blockedUserIds: [] });

    await expect(BlockService.list()).resolves.toEqual([]);
  });

  it('reports a list the server did not send as a failure', async () => {
    server.reply('GET', '/users/blocked', 200, {});

    await expect(BlockService.list()).rejects.toMatchObject({
      code: BLOCK_ERROR_CODES.responseInvalid,
    });
  });

  it('blocks a contact', async () => {
    server.reply('POST', `/users/${TARGET_ID}/block`, 200, {
      success: true,
      blocked_user_id: TARGET_ID,
    });

    const blocked = await BlockService.block(TARGET_ID, SELF_ID);

    expect(blocked).toBe(TARGET_ID);
    const requests = server.requestsFor('POST', `/users/${TARGET_ID}/block`);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('refuses to block yourself and sends nothing', async () => {
    await expect(BlockService.block(SELF_ID, SELF_ID)).rejects.toMatchObject({
      code: BLOCK_ERROR_CODES.self,
    });
    await expect(BlockService.block(SELF_ID, SELF_ID)).rejects.toThrow(
      /cannot block yourself/i,
    );
    expect(server.requests).toHaveLength(0);
  });

  it('refuses an empty user id and sends nothing', async () => {
    await expect(BlockService.block('  ', SELF_ID)).rejects.toMatchObject({
      code: BLOCK_ERROR_CODES.invalidUser,
    });
    expect(server.requests).toHaveLength(0);
  });

  it('does not report a block the server did not confirm', async () => {
    // The server answers `success: false` for a self-block and for an empty
    // id; the client must not call that a success.
    server.reply('POST', `/users/${TARGET_ID}/block`, 200, {
      success: false,
      blocked_user_id: TARGET_ID,
    });

    await expect(BlockService.block(TARGET_ID, SELF_ID)).rejects.toMatchObject({
      code: BLOCK_ERROR_CODES.responseInvalid,
    });
  });

  it('unblocks a contact', async () => {
    server.reply('POST', `/users/${TARGET_ID}/unblock`, 200, {
      success: true,
      unblocked_user_id: TARGET_ID,
    });

    const unblocked = await BlockService.unblock(TARGET_ID);

    expect(unblocked).toBe(TARGET_ID);
    expect(server.requestsFor('POST', `/users/${TARGET_ID}/unblock`)).toHaveLength(1);
  });

  it('does not report an unblock the server did not confirm', async () => {
    server.reply('POST', `/users/${TARGET_ID}/unblock`, 200, {
      success: false,
      unblocked_user_id: TARGET_ID,
    });

    await expect(BlockService.unblock(TARGET_ID)).rejects.toMatchObject({
      code: BLOCK_ERROR_CODES.responseInvalid,
    });
  });

  it("surfaces the server's own message", async () => {
    server.reply('POST', `/users/${TARGET_ID}/block`, 419, {
      error: 'Authentication required',
    });

    await expect(BlockService.block(TARGET_ID, SELF_ID)).rejects.toThrow(
      'Authentication required',
    );
  });

  it('answers the membership question from the blocked list', () => {
    const blocked = new Set([TARGET_ID]);

    expect(BlockService.isBlocked(TARGET_ID, blocked)).toBe(true);
    expect(BlockService.isBlocked('usr_charlie_003', blocked)).toBe(false);
    // An unknown list is not "blocked" — the client must not hide a chat
    // because it failed to read the list.
    expect(BlockService.isBlocked(TARGET_ID, null)).toBe(false);
  });
});
