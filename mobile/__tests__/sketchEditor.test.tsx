import React from 'react';
import {it,expect,jest} from '@jest/globals';
import {render,fireEvent} from '@testing-library/react-native';
import {SketchEditor} from '../src/components/SketchEditor';

it('revises a web sketch, undoes a stroke and preserves rejected edits',async()=>{
  const close=jest.fn();
  const send=jest.fn(()=>false);
  const screen=await render(<SketchEditor base="[Twine sketch v1] 0:10,20" send={send} close={close}/>);
  const touch=async(x:number)=>fireEvent(screen.getByTestId('sketch-pad'),'responderGrant',
    {nativeEvent:{locationX:x,locationY:30}});
  await touch(10);
  await fireEvent.press(screen.getByText('Undo'));
  await fireEvent.press(screen.getByText('Red'));
  await touch(20);
  await fireEvent.press(screen.getByText('Send sketch'));
  expect(send).toHaveBeenCalledWith('[Twine sketch v1] 0:10,20;2:40,60');
  expect(close).not.toHaveBeenCalled();
  send.mockReturnValue(true);
  await fireEvent.press(screen.getByText('Send sketch'));
  expect(close).toHaveBeenCalledTimes(1);
},30000);

it('cancels a new sketch without sending',async()=>{
  const close=jest.fn();
  const send=jest.fn(()=>true);
  const screen=await render(<SketchEditor send={send} close={close}/>);
  await fireEvent.press(screen.getByText('Cancel'));
  expect(close).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});
