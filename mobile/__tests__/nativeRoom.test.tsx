import React from 'react';
import { expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import api from '../src/services/api';
import NativeRoom from '../src/components/NativeRoom';

jest.mock('react-native-webrtc', () => ({
  RTCView: () => null,
  mediaDevices: { getUserMedia: jest.fn() },
  RTCPeerConnection: jest.fn(),
}));

it('requests consent, offers to a room peer and stops capture on membership loss', async () => {
  const rtc = require('react-native-webrtc');
  const stop = jest.fn(), release = jest.fn(), close = jest.fn();
  rtc.mediaDevices.getUserMedia.mockResolvedValue({ getTracks: () => [{stop}], release, toURL: () => 'local' });
  const offer = {type:'offer', sdp:'test'};
  rtc.RTCPeerConnection.mockImplementation(() => ({
    addTrack: jest.fn(), addEventListener: jest.fn(), close, localDescription:offer,
    createOffer: async () => offer, setLocalDescription: async () => {},
  }));
  const turn = jest.spyOn(api,'call').mockResolvedValue({urls:[],username:'test',credential:'test'});
  let receive!: (frame: object) => void;
  const send = jest.fn(() => true);
  const socket = {
    on: (_: string, handler: typeof receive) => { receive = handler; return () => {}; },
    onDisconnect: () => () => {}, send,
  };
  try {
    const view = await render(<NativeRoom chat="g" leave={() => {}} socket={socket as any} />);
    expect(turn).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('Join video room'));
    await waitFor(() => expect(send).toHaveBeenCalledWith('room:signal',{chat:'g',action:'join'}));
    await act(async () => { receive({payload:{chat:'g',peers:['peer']}}); });
    await waitFor(() => expect(send).toHaveBeenCalledWith('room:signal',{chat:'g',target:'peer',description:offer}));
    await act(async () => { receive({payload:{chat:'g',error:'Membership ended'}}); });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  } finally { turn.mockRestore(); }
});
