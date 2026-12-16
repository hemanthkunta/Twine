import React from 'react';
import { afterEach, expect, it, jest } from '@jest/globals';
import { act, render, fireEvent } from '@testing-library/react-native';
import { Alert } from 'react-native';
import InviteControls, { inviteCode } from '../src/components/InviteControls';
import api from '../src/services/api';

const code = 'a'.repeat(43);
afterEach(() => { jest.restoreAllMocks(); });

it('requires confirmation to revoke an active invite',async()=>{
  const digest = 'b'.repeat(64);
  const prompt = jest.spyOn(Alert,'alert').mockImplementation(()=>{});
  const call = jest.spyOn(api,'call').mockResolvedValue({requests:[],links:[{digest,expires:4102444800}]});
  const view = await render(<InviteControls admin={{id:'group',channel:false,refresh:async()=>{}}}/>);
  await fireEvent.press(view.getByText('Manage group access'));
  await fireEvent.press(view.getByText('Review join requests'));
  await fireEvent.press(view.getByText('Revoke link'));
  expect(call).toHaveBeenCalledTimes(1);
  await act(async()=>{prompt.mock.calls[0][2]?.[1].onPress?.();});
  expect(call).toHaveBeenLastCalledWith('DELETE','/chats/group/invites/'+digest);
  expect(view.queryByText('Revoke link')).toBeNull();
});

it('requests the selected invite lifetime', async () => {
  const call = jest.spyOn(api, 'call').mockResolvedValue({code});
  const view = await render(<InviteControls admin={{id:'group',channel:false,refresh:async () => {}}} />);
  await fireEvent.press(view.getByText('Manage group access'));
  await fireEvent.press(view.getByText('15 min'));
  await fireEvent.press(view.getByText('Create single-use invite'));
  expect(call).toHaveBeenCalledWith('POST','/chats/group/invites',{lifetime:900});
  expect(view.getByText(api.getApiOrigin() + '/#join=' + code)).toBeTruthy();
});

it('accepts only raw codes and links from this server', () => {
  const origin = 'https://example.test';
  expect(inviteCode(code, origin)).toBe(code);
  expect(inviteCode(origin + '/#join=' + code, origin)).toBe(code);
  expect(inviteCode(origin + '.invalid/#join=' + code, origin)).toBeNull();
  expect(inviteCode(code.slice(1), origin)).toBeNull();
});

it('requests membership without assuming immediate access', async () => {
  const call = jest.spyOn(api, 'call').mockResolvedValue({ requested: true });
  const view = await render(<InviteControls />);
  await fireEvent.press(view.getByText('Join by invitation'));
  await fireEvent.changeText(view.getByLabelText('Invitation link or code'), code);
  await fireEvent.press(view.getByText('Request to join'));
  expect(call).toHaveBeenCalledWith('POST', '/group-invites/request', { code });
  expect(view.getByText(/administrator must approve/)).toBeTruthy();
});

it('reviews and approves a request for the selected chat', async () => {
  const refresh = jest.fn(async () => {});
  const call = jest.spyOn(api, 'call').mockResolvedValueOnce({
    requests: [{ digest: 'digest', display_name: 'User', username: 'user' }],
  }).mockResolvedValueOnce({});
  const view = await render(<InviteControls admin={{ id: 'group', channel: false, refresh }} />);
  await fireEvent.press(view.getByText('Manage group access'));
  await fireEvent.press(view.getByText('Review join requests'));
  await fireEvent.press(view.getByText('Approve'));
  expect(call).toHaveBeenLastCalledWith('PUT', '/chats/group/invites', { digest: 'digest', approve: true });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(view.getByText('No pending requests')).toBeTruthy();
});
