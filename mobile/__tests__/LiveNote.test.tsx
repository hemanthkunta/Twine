import React from 'react';
import {expect,it,jest} from '@jest/globals';
import {fireEvent,render,waitFor} from '@testing-library/react-native';
import LiveNote from '../src/components/LiveNote';
import {docLabel} from '../src/services/useLiveDoc';

it('keeps refused revisions for manual retry within the same chat', async()=>{
  const send=jest.fn<(_:string,body:string)=>Promise<boolean>>().mockResolvedValue(false);
  const screen=await render(<LiveNote chatId="room" messages={[]} sendMessage={send}/>);
  await fireEvent.press(screen.getByLabelText('Live note'));
  await fireEvent.changeText(screen.getByLabelText('Shared note'),'Team meeting');
  await fireEvent.press(screen.getByText('Send now'));
  await waitFor(()=>expect(screen.getByText('Retry')).toBeTruthy());
  expect(send.mock.calls[0][0]).toBe('room');
  expect(docLabel(send.mock.calls[0][1])).toBeTruthy();
  await fireEvent.press(screen.getByText('Close'));
  await fireEvent.press(screen.getByLabelText('Live note'));
  expect(screen.getByDisplayValue('Team meeting')).toBeTruthy();
  await fireEvent.press(screen.getByText('Retry'));
  expect(send).toHaveBeenCalledTimes(2);
});
