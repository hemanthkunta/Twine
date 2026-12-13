import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PubSubClusterBroker } from '../services/cluster.service.js';

const nodes = [new PubSubClusterBroker(), new PubSubClusterBroker(), new PubSubClusterBroker()];
const namespace = randomUUID();
const received = [0, 0, 0];
const deadline = setTimeout(() => process.exit(1), 12000);
try {
    await Promise.all(nodes.map(async (node, index) => {
        node.subscribe('delivery', () => { received[index]++; });
        await node.connect({ host: '127.0.0.1', port: 6379 }, index === 2 ? randomUUID() : namespace);
    }));
    nodes[0].publish('delivery', 'frame', { userIds: ['test'], frame: { type: 'test' } });
    for (let i = 0; i < 50 && !received[1]; i++) await delay(50);
    await delay(150);
    assert.deepEqual(received, [1, 1, 0]);
    console.log('PASS Redis delivers once per gateway and isolates namespaces');
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    clearTimeout(deadline);
    nodes.forEach(node => node.disconnect());
}
process.exit(process.exitCode || 0);
