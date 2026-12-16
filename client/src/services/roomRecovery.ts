// Only the original offerer restarts ICE, avoiding simultaneous offers.
export function watchRoomPeer(pc: RTCPeerConnection, offerer: boolean,
    publish: () => void, expired: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let generation = 0;
    let closed = false;
    function reset() {
        generation++;
        clearTimeout(timer);
        timer = undefined;
        attempts = 0;
    }
    function dispose() {
        closed = true;
        pc.onconnectionstatechange = null;
        reset();
    }
    function expire() {
        dispose();
        expired();
    }
    async function restart() {
        if (closed) return;
        if (pc.connectionState === 'connected') return reset();
        if (attempts++ >= 2) return expire();
        const current = generation;
        timer = setTimeout(restart, 10000);
        if (pc.signalingState !== 'stable') return;
        try {
            const offer = await pc.createOffer({iceRestart:true});
            if (current !== generation || pc.signalingState !== 'stable') return;
            await pc.setLocalDescription(offer);
            // Once an offer is installed it needs an answer even if connectivity returned.
            if (!closed) publish();
        } catch { /* The bounded timer retries stable connections. */ }
    }
    pc.onconnectionstatechange = () => {
        if (closed) return;
        if (pc.connectionState === 'connected') return reset();
        if (timer !== undefined || !['failed','disconnected'].includes(pc.connectionState)) return;
        timer = offerer ? setTimeout(restart,4000) : setTimeout(expire,32000);
    };
    return dispose;
}
