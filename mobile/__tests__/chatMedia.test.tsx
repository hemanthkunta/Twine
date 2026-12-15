import React from 'react';
import {afterEach, expect, it, jest} from '@jest/globals';
import {fireEvent, render, waitFor} from '@testing-library/react-native';
import api from '../src/services/api';
import {mediaSource, uploadReference} from '../src/services/mediaSource';
import ChatVideo from '../src/components/ChatVideo';

jest.mock('expo-video', () => ({
  VideoView: () => null,
  useVideoPlayer: jest.fn(() => ({status:'readyToPlay',addListener:()=>({remove:()=>{}})})),
}));

afterEach(() => { jest.restoreAllMocks(); });

it('only requests credentials for Twine uploads',async () => {
  const refresh = jest.spyOn(api,'ensureFreshToken').mockResolvedValue('private');
  for (const url of ['https://elsewhere.test/uploads/a.mp4','//example.test/uploads/a.mp4',
    '/uploads/../admin.mp4','/uploads/a.mp4?redirect=1','file:///uploads/a.mp4']) {
    await expect(mediaSource(url)).rejects.toThrow();
  }
  expect(refresh).not.toHaveBeenCalled();
  expect(uploadReference(api.getApiOrigin()+'/uploads/test.mp4')).toBe('/uploads/test.mp4');
});

it('loads a protected video only on tap and closes its player',async () => {
  const refresh = jest.spyOn(api,'ensureFreshToken').mockResolvedValue('private');
  const view = await render(<ChatVideo url="/uploads/movie.mp4" />);
  expect(refresh).not.toHaveBeenCalled();
  await fireEvent.press(view.getByLabelText('Play video'));
  await waitFor(()=>expect(require('expo-video').useVideoPlayer).toHaveBeenCalledWith({
    uri:api.getApiOrigin()+'/api/uploads/movie.mp4', headers:{Authorization:'Bearer private'},
  },expect.any(Function)));
  await fireEvent.press(view.getByText('Close video'));
  expect(view.queryByText('Close video')).toBeNull();
});
