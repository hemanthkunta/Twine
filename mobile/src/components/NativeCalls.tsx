import React from 'react';
import { Alert, Button, Modal, NativeModules, Text, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { useApp } from '../context/AppContext';
import api from '../services/api';
import NativeRoom from './NativeRoom';
export const RoomContext = React.createContext<null | ((chat: string) => void)>(null);
import type { MediaStream, RTCPeerConnection } from 'react-native-webrtc';

type Mode = 'audio' | 'video';
type Call = {
  id: string; peer: string; name: string; mode: Mode;
  offer?: { type: 'offer'; sdp: string };
  connection?: RTCPeerConnection; local?: MediaStream;
  ice: any[]; outgoingIce: any[]; announced: boolean;
};
export const CallContext = React.createContext<null | ((peer: string, name: string) => void)>(null);

// Loading the native binding at module scope would prevent Expo Go starting.
export function NativeCalls({ children }: React.PropsWithChildren) {
  const { ws, state } = useApp();
  if (!NativeModules.WebRTCModule || !ws || !state.user) return <>{children}</>;
  return <Phone key={state.user.id} socket={ws}>{children}</Phone>;
}

function Phone({ children, socket }: React.PropsWithChildren<{ socket: NonNullable<ReturnType<typeof useApp>['ws']> }>) {
  const rtc = require('react-native-webrtc') as typeof import('react-native-webrtc');
  const active = React.useRef<Call | null>(null);
  const room = React.useRef('');
  const [joined, setJoined] = React.useState('');
  const leave = React.useCallback(() => { room.current = ''; setJoined(''); }, []);
  const [status, setStatus] = React.useState('');
  const [video, setVideo] = React.useState('');
  const [muted, setMuted] = React.useState(false);
  const [cameraOff, setCameraOff] = React.useState(false);
  const send = (call: Call, event: string, extra: object) =>
    socket.send('webrtc:' + event, { call_id: call.id, target_user_id: call.peer, ...extra });

  function end(notify = true) {
    const call = active.current;
    if (!call) return;
    active.current = null;
    if (notify) send(call, 'hangup', { reason: 'ended' });
    call.connection?.close();
    call.local?.getTracks().forEach(t => t.stop());
    call.local?.release();
    setVideo('');
    setStatus('');
    setMuted(false);
    setCameraOff(false);
  }

  async function flush(call: Call) {
    while (active.current === call && call.connection?.remoteDescription && call.ice.length) {
      await call.connection.addIceCandidate(new rtc.RTCIceCandidate(call.ice.shift()));
    }
  }
  function fail(call: Call) {
    if (active.current !== call) return;
    end();
    Alert.alert('Call failed', 'Check the connection and microphone or camera permissions.');
  }
  async function start(call: Call) {
    setStatus('Connecting');
    try {
      const turn = await api.call<{ urls: string[]; username: string; credential: string }>('GET', '/turn-credentials');
      if (active.current !== call) return;
      const local = await rtc.mediaDevices.getUserMedia({ audio: true, video: call.mode === 'video' });
      if (active.current !== call) { local.release(); return; }
      call.local = local;
      const pc = new rtc.RTCPeerConnection({ iceServers: [
        { urls: turn.urls, username: turn.username, credential: turn.credential },
      ] });
      call.connection = pc;
      pc.addEventListener('connectionstatechange', () => {
        if (active.current !== call) return;
        if (pc.connectionState === 'connected') setStatus('Connected');
        if (pc.connectionState === 'disconnected') setStatus('Reconnecting');
        if (pc.connectionState === 'failed') fail(call);
      });
      pc.addEventListener('track', event => {
        if (active.current === call && event.streams[0] && event.track?.kind === 'video') {
          setVideo(event.streams[0].toURL());
        }
      });
      pc.addEventListener('icecandidate', ({ candidate }) => {
        if (!candidate || active.current !== call) return;
        if (call.announced) send(call, 'ice_candidate', { candidate });
        else call.outgoingIce.push(candidate);
      });
      local.getTracks().forEach(track => pc.addTrack(track, local));
      if (call.offer) {
        await pc.setRemoteDescription(new rtc.RTCSessionDescription(call.offer));
        await flush(call);
      }
      const description = call.offer ? await pc.createAnswer() : await pc.createOffer({});
      await pc.setLocalDescription(description);
      if (active.current !== call) return;
      call.announced = call.offer
        ? send(call, 'answer', { answer: pc.localDescription })
        : send(call, 'call_user', { offer: pc.localDescription, call_type: call.mode === 'video' ? 'video' : 'voice' });
      if (!call.announced) return fail(call);
      for (const candidate of call.outgoingIce.splice(0)) send(call, 'ice_candidate', { candidate });
    } catch { fail(call); }
  }

  React.useEffect(() => {
    if (!status || status === 'Connected') return;
    const current = active.current;
    const timer = setTimeout(() => {
      if (current && active.current === current) end();
    }, status === 'Reconnecting' ? 30000 : 60000);
    return () => clearTimeout(timer);
  }, [status]);
  React.useEffect(() => {
    const off = socket.on('*', ({ type, payload: p }: any) => {
      if (!p || !type.startsWith('webrtc:')) return;
      const call = active.current;
      if (type === 'webrtc:incoming_call' && !room.current && !call && p.offer && p.caller_id) {
        active.current = { id: p.call_id, peer: p.caller_id, name: p.caller?.display_name || p.caller_id,
          mode: p.call_type === 'video' ? 'video' : 'audio', offer: p.offer, ice: [], outgoingIce: [], announced: false };
        setStatus('Incoming');
        return;
      }
      if (!call || call.id !== p.call_id) return;
      if (type === 'webrtc:call_ended' && p.user_id === call.peer) {
        end(false);
        if (!call.offer && (p.reason === 'blocked' || p.reason === 'offline')) {
          Alert.alert('Call unavailable', 'This person cannot receive a call right now.');
        }
      }
      if (type === 'webrtc:call_accepted' && p.responder_id === call.peer && !call.offer) {
        void call.connection?.setRemoteDescription(new rtc.RTCSessionDescription(p.answer))
          .then(() => flush(call)).catch(() => fail(call));
      }
      if (type === 'webrtc:ice_candidate' && p.sender_id === call.peer && p.candidate) {
        call.ice.push(p.candidate);
        void flush(call).catch(() => fail(call));
      }
    });
    const disconnect = socket.onDisconnect(() => end(false));
    return () => { off(); disconnect(); end(); };
  }, [socket]);

  function dial(peer: string, name: string) {
    const place = (mode: Mode) => {
      if (active.current || room.current) return;
      const call = { id: randomUUID(), peer, name, mode, ice: [], outgoingIce: [], announced: false };
      active.current = call;
      void start(call);
    };
    Alert.alert(name, 'Start a call', [
      { text: 'Voice', onPress: () => place('audio') },
      { text: 'Video', onPress: () => place('video') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }
  const call = active.current;
  return <CallContext.Provider value={dial}>
    <RoomContext.Provider value={chat => {
      if (!active.current && !room.current) { room.current = chat; setJoined(chat); }
    }}>
      {children}
    </RoomContext.Provider>
    {!!joined && <NativeRoom socket={socket} chat={joined} leave={leave} />}
    {call && <Modal visible onRequestClose={() => end()}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: '#101924', gap: 18 }}>
        <Text style={{ color: 'white', fontSize: 20 }}>{call.name} · {call.mode} · {status}</Text>
        {!!video && <rtc.RTCView streamURL={video} style={{ flex: 1 }} />}
        {status === 'Incoming' && <Button title="Accept" onPress={() => start(call)} />}
        {(status === 'Connected' || status === 'Reconnecting') && <Button title={muted ? 'Unmute' : 'Mute'} onPress={() => {
          call.local?.getAudioTracks().forEach(track => { track.enabled = muted; });
          setMuted(!muted);
        }} />}
        {call.mode === 'video' && (status === 'Connected' || status === 'Reconnecting') &&
          <Button title={cameraOff ? 'Turn camera on' : 'Turn camera off'} onPress={() => {
            call.local?.getVideoTracks().forEach(track => { track.enabled = cameraOff; });
            setCameraOff(!cameraOff);
          }} />}
        <Button color="#ce3646" title={status === 'Incoming' ? 'Decline' : 'End call'} onPress={() => end()} />
      </View>
    </Modal>}
  </CallContext.Provider>;
}
