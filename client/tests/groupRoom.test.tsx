import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import { GroupRoom } from '../src/components/GroupRoom';

const socket = vi.hoisted(() => ({ on: vi.fn(), send: vi.fn(), getIsReady: () => true }));
vi.mock('../src/services/ws', () => ({ wsClient: socket }));
vi.mock('../src/services/api', () => ({ ApiService: {
    getTurnCredentials: async () => ({urls: []}),
    getChatMembers: async () => ({members: []}),
} }));

it('shares only on request, restores camera on browser stop and releases capture on exit', async () => {
    const camera = {kind:'video',stop:vi.fn(),applyConstraints:vi.fn()};
    const screen = {kind:'video',stop:vi.fn(),onended:undefined as undefined | (() => void)};
    const stream = (track: {kind:string;stop:()=>void}) => ({getTracks:()=>[track],getVideoTracks:()=>[track]});
    const getDisplayMedia = vi.fn(async () => stream(screen));
    const replaceTrack = vi.fn();
    vi.stubGlobal('navigator', {mediaDevices:{getUserMedia:async () => stream(camera),getDisplayMedia}});
    vi.stubGlobal('RTCPeerConnection', class {
        addTrack() {}
        close() {}
        getSenders() { return [{track:camera,replaceTrack}]; }
        async createOffer() { return {}; }
        async setLocalDescription() {}
    });
    socket.on.mockReturnValue(() => {});
    const node = document.createElement('div');
    const root = createRoot(node);
    const share = () => Array.from(node.querySelectorAll('button')).find(b => b.textContent === 'Share screen')!.click();
    try {
        await act(async () => { root.render(<GroupRoom chat="group" close={() => {}} />); });
        await act(async () => { await socket.on.mock.calls[0][1]({chat:'group',peers:['peer','b','c','d','e','f','g']}); });
        expect(camera.applyConstraints).toHaveBeenCalledWith({width:320,height:180,frameRate:12});
        for (const left of ['g','f','e','d']) await act(async()=>{await socket.on.mock.calls[0][1]({chat:'group',left});});
        expect(camera.applyConstraints).toHaveBeenLastCalledWith({width:640,height:360,frameRate:24});
        expect(getDisplayMedia).not.toHaveBeenCalled();
        await act(async () => { share(); });
        expect(replaceTrack).toHaveBeenCalledWith(screen);
        await act(async () => { screen.onended?.(); });
        expect(replaceTrack).toHaveBeenLastCalledWith(camera);
        await act(async () => { share(); });
    } finally {
        await act(async () => { root.unmount(); });
        vi.unstubAllGlobals();
    }
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(screen.stop).toHaveBeenCalledTimes(2);
});
