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
  let changed!:()=>void;
  const createOffer = jest.fn(async () => offer);
  rtc.RTCPeerConnection.mockImplementation(() => ({
    addTrack: jest.fn(), addEventListener: (name:string,fn:()=>void)=>{if(name==='connectionstatechange') changed=fn;},
    close, localDescription:offer, connectionState:'failed', signalingState:'stable',
    createOffer, setLocalDescription: async () => {},
  }));
  const turn = jest.spyOn(api,'call').mockResolvedValue({urls:[],username:'test',credential:'test'});
  let receive!: (frame: object) => void;
  const send = jest.fn(() => true);
  const socket = {
    on: (_: string, handler: typeof receive) => { receive = handler; return () => {}; },
    onDisconnect: () => () => {}, send,
  };
  try {
    jest.useFakeTimers();
    const view = await render(<NativeRoom chat="g" leave={() => {}} socket={socket as any} />);
    expect(turn).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('Join video room'));
    await waitFor(() => expect(send).toHaveBeenCalledWith('room:signal',{chat:'g',action:'join'}));
    await act(async () => { receive({payload:{chat:'g',peers:['peer']}}); });
    await waitFor(() => expect(send).toHaveBeenCalledWith('room:signal',{chat:'g',target:'peer',description:offer}));
    changed();
    changed();
    await act(async()=>{await jest.advanceTimersByTimeAsync(4000);});
    expect(createOffer).toHaveBeenCalledTimes(2);
    expect(createOffer).toHaveBeenLastCalledWith({iceRestart:true});
    expect(stop).not.toHaveBeenCalled();
    await act(async () => { receive({payload:{chat:'g',error:'Membership ended'}}); });
    await act(async()=>{await jest.advanceTimersByTimeAsync(32000);});
    expect(createOffer).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); turn.mockRestore(); }
});
