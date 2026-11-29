import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import api from '../src/services/api';
import ProfileEditorSheet from '../src/components/ProfileEditorSheet';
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
 * The sheet is the phone's profile editor — the piece the browser had and the
 * phone did not. The checks below pin down that it shows the profile it is
 * editing, that it refuses a malformed username *before* a request is made,
 * that it hands the saved profile back, and that it never reports a save that
 * did not happen.
 */
describe('mobile profile editor sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('shows the profile it is editing', async () => {
    const screen = await render(
      <ProfileEditorSheet visible user={ALICE} onClose={() => {}} />,
    );

    expect(screen.getByTestId('profile-display-name').props.value).toBe('Alice');
    expect(screen.getByTestId('profile-username').props.value).toBe('alice');
    expect(screen.getByTestId('profile-bio').props.value).toBe('Hello there');
  });

  it('saves the three fields and hands the profile back', async () => {
    const saved: User[] = [];
    server.reply('PUT', '/users/profile', 200, {
      user: { ...ALICE, username: 'alicia', bio: 'New bio', display_name: 'Alice A' },
    });

    const screen = await render(
      <ProfileEditorSheet
        visible
        user={ALICE}
        onClose={() => {}}
        onSaved={(user) => saved.push(user)}
      />,
    );

    await fireEvent.changeText(screen.getByTestId('profile-display-name'), 'Alice A');
    await fireEvent.changeText(screen.getByTestId('profile-username'), 'alicia');
    await fireEvent.changeText(screen.getByTestId('profile-bio'), 'New bio');
    await fireEvent.press(screen.getByTestId('profile-save'));

    const requests = server.requestsFor('PUT', '/users/profile');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({
      displayName: 'Alice A',
      username: 'alicia',
      bio: 'New bio',
    });
    expect(saved).toHaveLength(1);
    expect(saved[0].username).toBe('alicia');
  });

  it('refuses a malformed username without asking the server', async () => {
    const screen = await render(
      <ProfileEditorSheet visible user={ALICE} onClose={() => {}} />,
    );

    await fireEvent.changeText(screen.getByTestId('profile-username'), 'no');
    await fireEvent.press(screen.getByTestId('profile-save'));

    expect(server.requests).toHaveLength(0);
    expect(screen.getByTestId('profile-editor-error')).toHaveTextContent(/Username must be/i);
  });

  it("shows the server's own message when the save is refused", async () => {
    server.reply('PUT', '/users/profile', 400, { error: 'Username already taken' });

    const screen = await render(
      <ProfileEditorSheet visible user={ALICE} onClose={() => {}} />,
    );

    await fireEvent.changeText(screen.getByTestId('profile-username'), 'bob');
    await fireEvent.press(screen.getByTestId('profile-save'));

    expect(screen.getByTestId('profile-editor-error')).toHaveTextContent(
      'Username already taken',
    );
  });

  it('closes when the user cancels', async () => {
    let closed = false;
    const screen = await render(
      <ProfileEditorSheet visible user={ALICE} onClose={() => (closed = true)} />,
    );

    await fireEvent.press(screen.getByTestId('profile-editor-close'));

    expect(closed).toBe(true);
  });
});
