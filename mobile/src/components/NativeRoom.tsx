import React, { useEffect, useState } from 'react';
import { AppState, Button, Modal, Text, View } from 'react-native';
import type { MediaStream, RTCPeerConnection } from 'react-native-webrtc';
import type { useApp } from '../context/AppContext';
import api from '../services/api';

type Props = { socket: NonNullable<ReturnType<typeof useApp>['ws']>; chat: string; leave: () => void };

export default function NativeRoom({ socket, chat, leave }: Props) {
  const rtc = require('react-native-webrtc') as typeof import('react-native-webrtc');
  const [started, start] = useState(false);
  const [local, setLocal] = useState<MediaStream>();
  const [remote, setRemote] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [mute, setMute] = useState(false);
  const [camera, setCamera] = useState(true);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!started) return;
    let stopped = false, joined = false;
    let media: MediaStream | undefined;
    let turn: { urls: string[]; username: string; credential: string };
    const peers = new Map<string, RTCPeerConnection>();
    const pending = new Map<string, InstanceType<typeof rtc.RTCIceCandidate>[]>();
    const send = (fields: object) => socket.send('room:signal', { chat, ...fields });
    function stop(reason?: string) {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      if (joined) send({ action: 'leave' });
      peers.forEach(pc => pc.close());
      media?.getTracks().forEach(track => track.stop());
      media?.release();
      if (reason) setError(reason);
    }
    const timer = setTimeout(() => stop('Room entry timed out. Please try again.'), 30000);
    function peer(target: string) {
      const previous = peers.get(target);
      if (previous) return previous;
      const pc = new rtc.RTCPeerConnection({ iceServers: [turn] });
      peers.set(target, pc);
      media!.getTracks().forEach(track => pc.addTrack(track, media!));
      pc.addEventListener('icecandidate', e => {
        if (e.candidate && !stopped && peers.get(target) === pc) send({ target, candidate: e.candidate });
      });
      pc.addEventListener('track', e => {
        const url = e.streams[0]?.toURL();
        if (url && !stopped && peers.get(target) === pc) setRemote(old => ({ ...old, [target]: url }));
      });
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed' && peers.get(target) === pc) stop('Media connection failed. Rejoin the room.');
      });
      return pc;
    }
    async function receive(event: any) {
      if (stopped || !joined || event?.chat !== chat) return;
      if (event.error) return stop(event.error);
      if (event.left) {
        const pc = peers.get(event.left);
        peers.delete(event.left);
        pending.delete(event.left);
        pc?.close();
        setRemote(old => { const copy = { ...old }; delete copy[event.left]; return copy; });
        return;
      }
      if (event.peers) {
        clearTimeout(timer);
        setConnected(true);
        for (const target of event.peers) {
          if (stopped) return;
          const pc = peer(target);
          await pc.setLocalDescription(await pc.createOffer({}));
          if (!stopped) send({ target, description: pc.localDescription });
        }
        return;
      }
      const target = event.from;
      if (!target) return;
      const pc = peer(target);
      if (event.candidate) {
        const candidate = new rtc.RTCIceCandidate(event.candidate);
        if (pc.remoteDescription) await pc.addIceCandidate(candidate);
        else pending.set(target, [...(pending.get(target) ?? []), candidate]);
      } else if (event.description) {
        await pc.setRemoteDescription(new rtc.RTCSessionDescription(event.description));
        for (const candidate of pending.get(target) ?? []) await pc.addIceCandidate(candidate);
        pending.delete(target);
        if (event.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          if (!stopped) send({ target, description: pc.localDescription });
        }
      }
    }
    let queue = Promise.resolve();
    const off = socket.on('room:event', event => {
      queue = queue.then(() => receive(event.payload)).catch(() => stop('Could not connect to the group.'));
    });
    const disconnect = socket.onDisconnect(() => stop('Disconnected. Rejoin the room.'));
    const app = AppState.addEventListener('change', state => {
      if (state === 'background') stop('Call ended when Twine went into the background.');
    });
    void (async () => {
      turn = await api.call<typeof turn>('GET', '/turn-credentials');
      if (stopped) return;
      const stream = await rtc.mediaDevices.getUserMedia({ audio: true, video: true });
      if (stopped) { stream.release(); return; }
      media = stream;
      setLocal(stream);
      joined = send({ action: 'join' });
      if (!joined) stop('Reconnect before joining.');
    })().catch(() => stop('Check your connection and camera and microphone permissions.'));
    return () => { off(); disconnect(); app.remove(); stop(); };
  }, [started, socket, chat, rtc]);
  return <Modal visible onRequestClose={leave}>
    <View style={{ flex: 1, backgroundColor: '#101924', padding: 24, gap: 12, justifyContent: 'center' }}>
      <Text style={{ color: 'white', fontSize: 18 }}>{error || (!started
        ? 'Join with your camera and microphone on? Up to four group members can join.'
        : connected ? 'Group video · ' + (Object.keys(remote).length + 1) + '/4' : 'Connecting…')}</Text>
      {!started && <Button title="Join video room" onPress={() => start(true)} />}
      {!error && local && <>
        {camera && <rtc.RTCView mirror streamURL={local.toURL()} style={{ flex: 1 }} />}
        {Object.entries(remote).map(([id, url]) => <rtc.RTCView key={id} streamURL={url} style={{ flex: 1 }} />)}
        <Button title={mute ? 'Unmute' : 'Mute'} onPress={() => {
          local.getAudioTracks().forEach(t => { t.enabled = mute; }); setMute(!mute);
        }} />
        <Button title={camera ? 'Camera off' : 'Camera on'} onPress={() => {
          local.getVideoTracks().forEach(t => { t.enabled = !camera; }); setCamera(!camera);
        }} />
      </>}
      <Button title={started ? 'Leave room' : 'Cancel'} color="#b42e44" onPress={leave} />
    </View>
  </Modal>;
}
