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
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!started) return;
    let stopped = false, joined = false;
    let media: MediaStream | undefined;
    let turn: { urls: string[]; username: string; credential: string };
    const peers = new Map<string, RTCPeerConnection>();
    let reduced = false;
    let adjustment = Promise.resolve();
    function balanceCamera() {
      if (reduced === (peers.size >= 4)) return;
      reduced = peers.size >= 4;
      adjustment = adjustment.then(async () => {
        if (stopped) return;
        const track = media?.getVideoTracks()[0];
        if (track?.applyConstraints) await track.applyConstraints(reduced
          ? {width:320,height:180,frameRate:12} : {width:640,height:360,frameRate:24});
      }).catch(() => { /* Keep the current capture settings on unsupported devices. */ });
    }
    const cancelRecovery = new Map<string, () => void>();
    const pending = new Map<string, InstanceType<typeof rtc.RTCIceCandidate>[]>();
    const send = (fields: object) => socket.send('room:signal', { chat, ...fields });
    function stop(reason?: string) {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      if (joined) send({ action: 'leave' });
      cancelRecovery.forEach(cancel => cancel());
      cancelRecovery.clear();
      const closing = [...peers.values()];
      peers.clear();
      pending.clear();
      closing.forEach(pc => pc.close());
      media?.getTracks().forEach(track => track.stop());
      media?.release();
      if (reason) setError(reason);
    }
    const timer = setTimeout(() => stop('Room entry timed out. Please try again.'), 30000);
    function remove(target:string) {
      cancelRecovery.get(target)?.();
      cancelRecovery.delete(target);
      const pc = peers.get(target);
      peers.delete(target);
      balanceCamera();
      pending.delete(target);
      pc?.close();
      setRemote(old => { const copy = { ...old }; delete copy[target]; return copy; });
    }
    function peer(target: string, offerer = false) {
      const previous = peers.get(target);
      if (previous) return previous;
      const pc = new rtc.RTCPeerConnection({ iceServers: [turn] });
      peers.set(target, pc);
      balanceCamera();
      media!.getTracks().forEach(track => pc.addTrack(track, media!));
      pc.addEventListener('icecandidate', e => {
        if (e.candidate && !stopped && peers.get(target) === pc) send({ target, candidate: e.candidate });
      });
      pc.addEventListener('track', e => {
        const url = e.streams[0]?.toURL();
        if (url && !stopped && peers.get(target) === pc) setRemote(old => ({ ...old, [target]: url }));
      });
      let retry: ReturnType<typeof setTimeout> | undefined;
      let attempts = 0, generation = 0;
      const reset = () => {
        generation++;
        clearTimeout(retry);
        retry = undefined;
        attempts = 0;
      };
      cancelRecovery.set(target,reset);
      const recover = async () => {
        if (stopped || peers.get(target) !== pc) return;
        if (pc.connectionState === 'connected') return reset();
        if (!offerer || attempts++ >= 2) {
          remove(target);
          setLost(true);
          return;
        }
        retry = setTimeout(recover,10000);
        // Only the original offerer can restart. Never replace an unanswered offer.
        if (pc.signalingState !== 'stable') return;
        const current = generation;
        try {
          const offer = await pc.createOffer({iceRestart:true});
          if (current !== generation || pc.signalingState !== 'stable') return;
          await pc.setLocalDescription(offer);
          if (!stopped && peers.get(target) === pc) send({target,description:pc.localDescription});
        } catch { /* bounded retry timer remains armed */ }
      };
      pc.addEventListener('connectionstatechange', () => {
        if (stopped || peers.get(target) !== pc) return;
        if (pc.connectionState === 'connected') return reset();
        if (retry === undefined && ['failed','disconnected'].includes(pc.connectionState))
          retry = setTimeout(recover,offerer ? 4000 : 32000);
      });
      return pc;
    }
    async function receive(event: any) {
      if (stopped || !joined || event?.chat !== chat) return;
      if (event.error) return stop(event.error);
      if (event.left) {
        remove(event.left);
        return;
      }
      if (event.peers) {
        clearTimeout(timer);
        setConnected(true);
        for (const target of event.peers) {
          if (stopped) return;
          const pc = peer(target,true);
          await pc.setLocalDescription(await pc.createOffer({}));
          if (!stopped) send({ target, description: pc.localDescription });
        }
        return;
      }
      const target = event.from;
      if (!target || (event.description?.type === 'answer' && !peers.has(target))) return;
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
      const stream = await rtc.mediaDevices.getUserMedia({ audio: true, video: {width:640,height:360,frameRate:24} });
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
        ? 'Join with your camera and microphone on? Up to eight group members can join.'
        : connected ? 'Group video · ' + (Object.keys(remote).length + 1) + '/8' : 'Connecting…')}</Text>
      {!started && <Button title="Join video room" onPress={() => start(true)} />}
      {!error && local && <>
        {lost && <Text style={{color:'white'}} onPress={()=>setLost(false)}>A participant disconnected. They may need to rejoin. Dismiss</Text>}
        <View style={{flex:1,flexDirection:'row',flexWrap:'wrap'}}>
          {camera && <rtc.RTCView mirror streamURL={local.toURL()} style={{width:'50%',height:Object.keys(remote).length>3?'25%':'50%'}} />}
          {Object.entries(remote).map(([id, url]) => <rtc.RTCView key={id} streamURL={url} style={{width:'50%',height:Object.keys(remote).length>3?'25%':'50%'}} />)}
        </View>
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
