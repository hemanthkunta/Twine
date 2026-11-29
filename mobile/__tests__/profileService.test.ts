import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api from '../src/services/api';
import {
  MAX_BIO_LENGTH,
  PROFILE_ERROR_CODES,
  ProfileService,
} from '../src/services/profile.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { User } from '../src/types';

const ALICE: User = {
  id: 'usr_alice_001',
  phone_number: '+10000000001',
  username: 'alice',
  display_name: 'Alice',
  bio: 'Hello there',
  created_at: '2026-01-01 00:00:00',
};

/**
 * The profile service talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with the server's status and
 * message) and the response parsing are all exercised for real against a fake
 * server.
 *
 * The checks pin down the contract the backend actually has — `PUT
 * /users/profile` accepts `displayName`, `username`, `bio` and `avatarUrl`,
 * stores the username lowercased and refuses a username that is taken — plus
 * the two checks the app adds on top: a username format rule and a bio length
 * rule.
 */
describe('mobile profile service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('sends only the fields the user changed', async () => {
    server.reply('PUT', '/users/profile', 200, { user: { ...ALICE, bio: 'New bio' } });

    const saved = await ProfileService.save(
      { displayName: 'Alice', username: 'alice', bio: 'New bio' },
      ALICE,
    );

    expect(saved.bio).toBe('New bio');
    const requests = server.requestsFor('PUT', '/users/profile');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ bio: 'New bio' });
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('lower-cases the username the way the server does', async () => {
    server.reply('PUT', '/users/profile', 200, { user: { ...ALICE, username: 'alicia' } });

    await ProfileService.save({ username: '  Alicia  ' }, ALICE);

    const requests = server.requestsFor('PUT', '/users/profile');
    expect(requests[0].body).toEqual({ username: 'alicia' });
  });

  it('sends the bio even when it is emptied', async () => {
    server.reply('PUT', '/users/profile', 200, { user: { ...ALICE, bio: '' } });

    await ProfileService.save({ bio: '' }, ALICE);

    const requests = server.requestsFor('PUT', '/users/profile');
    expect(requests[0].body).toEqual({ bio: '' });
  });

  it('refuses an empty display name before the request is made', async () => {
    await expect(
      ProfileService.save({ displayName: '   ' }, ALICE),
    ).rejects.toMatchObject({ code: PROFILE_ERROR_CODES.invalidDisplayName });
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a malformed username before the request is made', async () => {
    await expect(
      ProfileService.save({ username: 'ab' }, ALICE),
    ).rejects.toMatchObject({ code: PROFILE_ERROR_CODES.invalidUsername });
    await expect(
      ProfileService.save({ username: 'has space' }, ALICE),
    ).rejects.toMatchObject({ code: PROFILE_ERROR_CODES.invalidUsername });
    await expect(
      ProfileService.save({ username: 'no@signs' }, ALICE),
    ).rejects.toMatchObject({ code: PROFILE_ERROR_CODES.invalidUsername });
    expect(server.requests).toHaveLength(0);
  });

  it('leaves an existing username that does not match the rule editable', async () => {
    // The rule is the app's own; it must not lock a profile whose username
    // was set before the rule existed. The bio can still be changed.
    server.reply('PUT', '/users/profile', 200, { user: { ...ALICE, bio: 'Still editable' } });

    await ProfileService.save({ bio: 'Still editable' }, {
      ...ALICE,
      username: 'Alice Smith',
    });

    const requests = server.requestsFor('PUT', '/users/profile');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ bio: 'Still editable' });
  });

  it('refuses a bio that is too long before the request is made', async () => {
    await expect(
      ProfileService.save({ bio: 'x'.repeat(MAX_BIO_LENGTH + 1) }, ALICE),
    ).rejects.toMatchObject({ code: PROFILE_ERROR_CODES.bioTooLong });
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a save that changes nothing', async () => {
    await expect(
      ProfileService.save({ displayName: 'Alice', username: 'alice', bio: 'Hello there' }, ALICE),
    ).rejects.toMatchObject({ code: PROFILE_ERROR_CODES.nothingToSave });
    expect(server.requests).toHaveLength(0);
  });

  it("surfaces the server's own message when the username is taken", async () => {
    server.reply('PUT', '/users/profile', 400, { error: 'Username already taken' });

    await expect(ProfileService.save({ username: 'bob' }, ALICE)).rejects.toThrow(
      'Username already taken',
    );
  });

  it('does not report a save the server did not confirm', async () => {
    server.reply('PUT', '/users/profile', 200, {});

    await expect(ProfileService.save({ bio: 'New bio' }, ALICE)).rejects.toMatchObject({
      code: PROFILE_ERROR_CODES.responseInvalid,
    });
  });

  it('reports every offending field at once', () => {
    const errors = ProfileService.validate(
      { displayName: '', username: 'a', bio: 'x'.repeat(MAX_BIO_LENGTH + 1) },
      ALICE,
    );

    expect(errors.map((e) => e.field).sort()).toEqual(['bio', 'displayName', 'username']);
  });
});
