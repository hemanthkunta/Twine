import React from 'react';
import {it,expect,jest} from '@jest/globals';
import {NativeModules} from 'react-native';
import {act,render,fireEvent} from '@testing-library/react-native';
import {NativeCalls} from '../src/components/NativeCalls';
import api from '../src/services/api';

const mockSend=jest.fn(()=>true);
let mockReceive!:(frame:object)=>void;
const mockSocket={send:mockSend,on:(_:string,cb:typeof mockReceive)=>{mockReceive=cb;return ()=>{};},
  onDisconnect:()=>()=>{}};
jest.mock('../src/context/AppContext',()=>({useApp:()=>({state:{user:{id:'alice'}},ws:mockSocket})}));
jest.mock('react-native-webrtc',()=>({
  mediaDevices:{getUserMedia:jest.fn()},RTCSessionDescription:jest.fn(),
  RTCPeerConnection:jest.fn(),RTCView:()=>null,
}));

it('keeps mute usable while disconnected and stops capture after a sustained outage',async()=>{
  const previous=NativeModules.WebRTCModule;
  NativeModules.WebRTCModule={};
  const rtc=require('react-native-webrtc');
  const track={enabled:true,stop:jest.fn()};
  const release=jest.fn();
  const camera={enabled:true,stop:jest.fn()};
  rtc.mediaDevices.getUserMedia.mockResolvedValue({getTracks:()=>[track,camera],getAudioTracks:()=>[track],getVideoTracks:()=>[camera],release});
  let changed!:()=>void;
  const pc={connectionState:'connected',addTrack:jest.fn(),close:jest.fn(),
    addEventListener:(name:string,cb:()=>void)=>{if(name==='connectionstatechange')changed=cb;},
    setRemoteDescription:async()=>{},createAnswer:async()=>({}),setLocalDescription:async()=>{}};
  rtc.RTCPeerConnection.mockImplementation(()=>pc);
  const turn=jest.spyOn(api,'call').mockResolvedValue({urls:[],username:'test',credential:'test'});
  try {
    jest.useFakeTimers();
    const view=await render(<NativeCalls/>);
    await act(async()=>mockReceive({type:'webrtc:incoming_call',payload:{call_id:'id',caller_id:'bob',call_type:'video',offer:{}}}));
    expect(rtc.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('Accept'));
    await act(async()=>changed());
    await fireEvent.press(view.getByText('Turn camera off'));
    expect(camera.enabled).toBe(false);
    expect(track.enabled).toBe(true);
    pc.connectionState='disconnected';
    await act(async()=>changed());
    expect(view.getByText(/Reconnecting/)).toBeTruthy();
    await fireEvent.press(view.getByText('Mute'));
    expect(track.enabled).toBe(false);
    expect(camera.enabled).toBe(false);
    await fireEvent.press(view.getByText('Turn camera on'));
    expect(camera.enabled).toBe(true);
    expect(track.enabled).toBe(false);
    pc.connectionState='connected';
    await act(async()=>changed());
    await act(async()=>{await jest.advanceTimersByTimeAsync(31000);});
    expect(release).not.toHaveBeenCalled();
    pc.connectionState='disconnected';
    await act(async()=>changed());
    await act(async()=>{await jest.advanceTimersByTimeAsync(31000);});
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.stop).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(pc.close).toHaveBeenCalledTimes(1);
    await view.unmount();
  } finally {
    turn.mockRestore();jest.useRealTimers();NativeModules.WebRTCModule=previous;
  }
});
