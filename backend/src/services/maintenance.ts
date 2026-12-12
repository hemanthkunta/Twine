import { ScheduledMessageService } from './scheduledMessage.service.js';
import { PresenceService } from './presence.service.js';
import { MetricsService } from './metrics.service.js';

// Independent loops keep a slow dispatch from delaying TTL or socket cleanup.
export function startJob(name: 'dispatch' | 'expiry' | 'connections', interval: number,
                         work: () => number | Promise<number>) {
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    let running: Promise<void>;
    async function run() {
        const start = Date.now();
        try {
            MetricsService.recordJob(name, await work());
        } catch (error) {
            MetricsService.recordJob(name, null);
            console.error('[maintenance]', name, error);
        }
        if (!stopped) {
            timer = setTimeout(() => { running = run(); }, Math.max(100, interval - (Date.now() - start)));
            timer.unref();
        }
    }
    running = run();
    return () => {
        stopped = true;
        clearTimeout(timer);
        return running;
    };
}

export function startMaintenance() {
    const stops = [
        startJob('dispatch', 15000, () => ScheduledMessageService.dispatchDue()),
        startJob('expiry', 15000, () => ScheduledMessageService.deleteExpiredMessages()),
        startJob('connections', 30000, () => PresenceService.cleanupDeadConnections()),
    ];
    return () => Promise.all(stops.map(stop => stop()));
}
