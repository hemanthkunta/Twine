import {afterEach,expect,it,vi} from 'vitest';
import {watchRoomPeer} from '../src/services/roomRecovery';

function setup(offerer=true) {
    vi.useFakeTimers();
    const pc = {
        connectionState:'disconnected', signalingState:'stable',
        createOffer:vi.fn(async()=>({})), setLocalDescription:vi.fn(async()=>{}),
        onconnectionstatechange:null as null | (()=>void),
    };
    const publish=vi.fn(), expire=vi.fn();
    const dispose=watchRoomPeer(pc as unknown as RTCPeerConnection,offerer,publish,expire);
    pc.onconnectionstatechange!();
    return {pc,publish,expire,dispose};
}
afterEach(()=>{vi.useRealTimers();});

it('allows short disconnects to heal and cancels the deadline',async()=>{
    const {pc,expire}=setup();
    await vi.advanceTimersByTimeAsync(3999);
    pc.connectionState='connected';
    pc.onconnectionstatechange!();
    await vi.advanceTimersByTimeAsync(40000);
    expect(pc.createOffer).not.toHaveBeenCalled();
    expect(expire).not.toHaveBeenCalled();
});
it('bounds ICE restarts, coalesces state changes and drops just the failed peer',async()=>{
    const {pc,publish,expire}=setup();
    pc.connectionState='failed';
    pc.onconnectionstatechange!();
    await vi.advanceTimersByTimeAsync(40000);
    expect(pc.createOffer).toHaveBeenCalledWith({iceRestart:true});
    expect(publish).toHaveBeenCalledTimes(2);
    expect(expire).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
});
it('never offers from the answering peer',async()=>{
    const {pc,expire}=setup(false);
    await vi.advanceTimersByTimeAsync(32000);
    expect(pc.createOffer).not.toHaveBeenCalled();
    expect(expire).toHaveBeenCalledOnce();
});
it('ignores offers that resolve after leaving',async()=>{
    const {pc,publish,dispose}=setup();
    vi.advanceTimersByTime(4000);
    dispose();
    await vi.advanceTimersByTimeAsync(40000);
    expect(pc.createOffer).toHaveBeenCalledOnce();
    expect(pc.setLocalDescription).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
});
