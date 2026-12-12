// A user stays online while at least one peer still advertises a device.
// Expire crashed peers even when no disconnect frame arrives.
export class PeerPresence {
    private peers = new Map<string, { users: Set<string>; seen: number }>();
    private counts = new Map<string, number>();

    constructor(private readonly notify: (id: string, online: boolean) => void) {}

    online(id: string) { return this.counts.has(id); }
    users() { return this.counts.keys(); }

    private change(id: string, delta: number) {
        const count = (this.counts.get(id) ?? 0) + delta;
        if (count === 0) {
            this.counts.delete(id);
            this.notify(id, false);
        } else {
            this.counts.set(id, count);
            if (count === 1 && delta > 0) this.notify(id, true);
        }
    }

    update(origin: string, id: string, online: boolean) {
        const peer = this.peers.get(origin) ?? { users: new Set<string>(), seen: Date.now() };
        this.peers.set(origin, peer);
        if (peer.users.has(id) === online) return;
        if (online) peer.users.add(id);
        else peer.users.delete(id);
        this.change(id, online ? 1 : -1);
    }

    replace(origin: string, users: string[], now = Date.now()) {
        const previous = this.peers.get(origin)?.users ?? new Set<string>();
        const next = new Set(users);
        this.peers.set(origin, { users: next, seen: now });
        for (const id of previous) if (!next.has(id)) this.change(id, -1);
        for (const id of next) if (!previous.has(id)) this.change(id, 1);
    }

    expire(now = Date.now()) {
        for (const [origin, peer] of this.peers) {
            if (now - peer.seen < 30000) continue;
            this.peers.delete(origin);
            for (const id of peer.users) this.change(id, -1);
        }
    }
}
