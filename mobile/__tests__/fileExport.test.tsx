import React from 'react';
import {Alert} from 'react-native';
import {act,fireEvent,render} from '@testing-library/react-native';
import {afterEach,expect,it,jest} from '@jest/globals';
import FileExport from '../src/components/FileExport';
import api from '../src/services/api';

jest.mock('expo-sharing',()=>({isAvailableAsync:async()=>true,shareAsync:jest.fn(async()=>{})}));
jest.mock('expo-file-system',()=>({
  Paths:{cache:'cache'},
  File:class {
    uri='file:///cache/test.pdf';
    exists=true;
    static downloadFileAsync:()=>Promise<void>=jest.fn(async()=>{});
    delete=jest.fn();
  },
}));
afterEach(()=>{jest.restoreAllMocks();jest.useRealTimers();});

it('blocks external URLs and waits for consent before downloading a protected file',async()=>{
  jest.useFakeTimers();
  const token=jest.spyOn(api,'ensureFreshToken').mockResolvedValue('private');
  const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
  const view=await render(<FileExport url="https://external.test/uploads/test.pdf"/>);
  expect(view.queryByText('Save or share file')).toBeNull();
  await view.rerender(<FileExport url="/uploads/test.pdf"/>);
  await fireEvent.press(view.getByText('Save or share file'));
  expect(token).not.toHaveBeenCalled();
  await act(async()=>{alert.mock.calls[0][2]?.[1].onPress?.();});
  const download=require('expo-file-system').File.downloadFileAsync;
  expect(download).toHaveBeenCalledWith(api.getApiOrigin()+'/api/uploads/test.pdf',expect.anything(),{headers:{Authorization:'Bearer private'}});
  expect(require('expo-sharing').shareAsync).toHaveBeenCalledWith('file:///cache/test.pdf',expect.anything());
  jest.advanceTimersByTime(300000);
  expect(download.mock.calls[0][1].delete).toHaveBeenCalledTimes(1);
});
