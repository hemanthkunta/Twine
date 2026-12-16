import React from 'react';
import {afterEach, expect, it, jest} from '@jest/globals';
import {Alert,PermissionsAndroid,Platform} from 'react-native';
afterEach(() => { jest.restoreAllMocks(); });
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import MessageInput from '../src/components/MessageInput';

jest.mock('expo',()=>({...jest.requireActual<typeof import('expo')>('expo'),
  requireOptionalNativeModule:jest.fn(()=>null)}));

it('keeps native Android coordinates private when foreground access is refused',async()=>{
  jest.replaceProperty(Platform,'OS','android');
  const read=jest.fn(async()=>({latitude:17,longitude:78}));
  const expo=require('expo');
  expo.requireOptionalNativeModule.mockReturnValueOnce({currentLocation:read});
  const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
  jest.spyOn(PermissionsAndroid,'requestMultiple').mockResolvedValueOnce({
    [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION]:'denied',
    [PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION]:'denied',
  } as Awaited<ReturnType<typeof PermissionsAndroid.requestMultiple>>);
  const view=await render(<MessageInput onSend={async()=>true} draftScope={{user:'test',chat:'one'}}
    onSendMedia={async()=>{}} onCreatePoll={()=>{}} />);
  await fireEvent.press(view.getByTestId('open-attach-menu'));
  await fireEvent.press(view.getByTestId('attach-menu-option-location'));
  await waitFor(()=>expect(alert).toHaveBeenCalledWith('Location access denied',expect.any(String)));
  expect(read).not.toHaveBeenCalled();
});

jest.mock('expo-location', () => ({
  Accuracy:{Balanced:3},
  requestForegroundPermissionsAsync:jest.fn(async()=>({granted:true})),
  getCurrentPositionAsync:jest.fn(async()=>({coords:{latitude:17.33,longitude:78.44}})),
}));

it('asks for foreground access on demand, preserves text and never sends automatically', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const send=jest.fn(async()=>true);
  const location=require('expo-location');
  const view=await render(<MessageInput onSend={send} draftScope={{user:'test',chat:'one'}}
    onSendMedia={async()=>{}} onCreatePoll={()=>{}} />);
  expect(location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  await fireEvent.changeText(view.getByTestId('message-input'),'Meet here');
  await fireEvent.press(view.getByTestId('open-attach-menu'));
  await fireEvent.press(view.getByTestId('attach-menu-option-location'));
  await waitFor(()=>expect(view.getByTestId('message-input').props.value).toBe('Meet here\n📍 17.33000, 78.44000'));
  expect(send).not.toHaveBeenCalled();
});

it('discards a pending location when the chat changes', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const location = require('expo-location');
  let resolvePosition!: (position: unknown) => void;
  const pending = new Promise(resolve => { resolvePosition = resolve; });
  location.getCurrentPositionAsync.mockReturnValueOnce(pending);
  const composer = (chat: string) => <MessageInput onSend={async () => true}
    draftScope={{user:'other', chat}} onSendMedia={async()=>{}} onCreatePoll={()=>{}} />;
  const view = await render(composer('source'));
  await fireEvent.press(view.getByTestId('open-attach-menu'));
  await fireEvent.press(view.getByTestId('attach-menu-option-location'));
  await view.rerender(composer('destination'));
  await act(async () => {
    resolvePosition({coords:{latitude:17.33, longitude:78.44}});
    await pending;
  });
  expect(view.getByTestId('message-input').props.value).toBe('');
});
