import { test, expect } from '@playwright/test';
import { SELECTORS, TestAgent, createTestAgents } from './base';

/**
 * Multi-device E2EE behaviour for one account.
 *
 * Every browser profile is a separate installation. On sign-in the client
 * asks the server for the Signal device id of that installation; the server
 * allocates it and remembers the installation by a stable install id. A reload
 * therefore keeps the same device id, and with it the identity key, signed
 * prekey, one-time prekey pool and Signal sessions the installation owns.
 *
 * Key material is scoped to (user, device), so linking another installation
 * does not overwrite the first installation's keys. The account may link
 * several installations, up to the server-side device limit, and the server
 * reports each device as connected while its WebSocket is live.
 *
 * These tests cover the contract that the old one-device-per-user model could
 * not provide: two installations coexist, peers can decrypt messages from
 * both, and reloading one installation does not invalidate its sessions.
 */

/**
 * Read the Signal device id resolved for this installation.
 *
 * The client persists the account-to-device mapping in localStorage. A fresh
 * browser context signs in one account, so the map must contain exactly one
 * entry; anything else means the device id was not resolved (or was resolved
 * for the wrong account) and must fail the test rather than silently fall back
 * to the legacy default of 1.
 */
async function readSignalDeviceId(agent: TestAgent): Promise<number> {
  const raw = await agent['page'].evaluate(() =>
    localStorage.getItem('twine.e2ee.deviceIds')
  );

  if (!raw) {
    throw new Error(
      `${agent.getName()} did not persist a Signal device id in twine.e2ee.deviceIds`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `${agent.getName()} stored malformed device ids in twine.e2ee.deviceIds: ${String(error)}`
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `${agent.getName()} stored malformed device ids in twine.e2ee.deviceIds: ${raw}`
    );
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length !== 1) {
    throw new Error(
      `${agent.getName()} expected one account in twine.e2ee.deviceIds, found ${entries.length}: ${raw}`
    );
  }

  const deviceId = entries[0][1];
  if (!Number.isInteger(deviceId) || (deviceId as number) <= 0) {
    throw new Error(
      `${agent.getName()} stored an invalid Signal device id in twine.e2ee.deviceIds: ${raw}`
    );
  }

  return deviceId as number;
}

/** Assert that a rendered message body is exactly the expected text. */
async function expectExactMessageBody(agent: TestAgent, expected: string) {
  const bodies = await agent['page'].locator(SELECTORS.messageText).allInnerTexts();
  expect(bodies, `expected an exact message body for "${expected}"`).toContain(expected);
}

test.describe('Multi-Device E2EE Tests (one device per installation)', () => {
  test('chat list syncs to a second session of the same user', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, ['alice-session1', 'alice-session2', 'bob']);
    const [alice1, alice2, bob] = agents;

    try {
      await Promise.all(agents.map(agent => agent.navigateToApp()));
      // Register Alice's installations in order while Bob signs in independently.
      await Promise.all([
        alice1.login('alice').then(() => alice2.login('alice')),
        bob.login('bob'),
      ]);

      await Promise.all(agents.map((a) => a.waitForWebSocketConnection()));

      const groupName = `Sync Group ${Date.now()}`;
      await alice1.createGroup(groupName, ['Bob Vance']);

      // Both the user's other session and the invited member see the new chat
      // without reloading: the server fans `chat:created` out to every
      // connection of every member.
      await alice2['page'].waitForSelector(`text=${groupName}`, { timeout: 25000 });
      await expect(alice2['page'].locator(`text=${groupName}`).first()).toBeVisible();

      await bob['page'].waitForSelector(`text=${groupName}`, { timeout: 25000 });
      await expect(bob['page'].locator(`text=${groupName}`).first()).toBeVisible();
    } finally {
      await Promise.all(agents.map(agent => agent.close()));
    }
  });

  test('typing indicator from one session is visible to the peer', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, ['alice-session1', 'alice-session2', 'bob']);
    const [alice1, alice2, bob] = agents;

    try {
      await alice1.navigateToApp();
      await alice2.navigateToApp();
      await bob.navigateToApp();

      await alice1.login('alice');
      await alice2.login('alice');
      await bob.login('bob');

      await Promise.all(agents.map((a) => a.waitForWebSocketConnection()));

      await bob.selectChat('Alice Walker');
      await alice1.selectChat('Bob Vance');
      await alice2.selectChat('Bob Vance');

      await alice1['page'].locator(SELECTORS.composer).fill('Typing from session 1');

      const typingIndicator = bob['page'].locator(SELECTORS.typingIndicator);
      await expect(typingIndicator).toBeVisible({ timeout: 10000 });

      await alice1['page'].locator(SELECTORS.composer).fill('');

      await expect(typingIndicator).not.toBeVisible({ timeout: 10000 });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('message order is consistent for the recipient', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;

    try {
      await alice.navigateToApp();
      await bob.navigateToApp();

      await alice.login('alice');
      await bob.login('bob');

      await Promise.all(agents.map((a) => a.waitForWebSocketConnection()));

      await alice.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');

      const stamp = Date.now();
      const messages = Array.from({ length: 5 }, (_, i) => `Order msg ${i} ${stamp}`);

      for (const msg of messages) {
        await alice.sendMessage(msg);
      }

      await bob.waitForMessage(messages[messages.length - 1]);

      const bobBubbles = await bob['page'].locator(SELECTORS.messageBubble).allInnerTexts();
      const received = bobBubbles
        .filter((text) => messages.some((msg) => text.includes(msg)))
        .map((text) => messages.find((msg) => text.includes(msg)) as string);

      expect(received).toEqual(messages);
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('two installations of the same account receive different Signal device ids', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, [
      'alice-install-a',
      'alice-install-b',
    ]);
    const [aliceA, aliceB] = agents;

    try {
      await aliceA.navigateToApp();
      await aliceB.navigateToApp();

      await aliceA.login('alice');
      await aliceB.login('alice');

      const deviceIdA = await readSignalDeviceId(aliceA);
      const deviceIdB = await readSignalDeviceId(aliceB);

      expect(deviceIdA).not.toBe(deviceIdB);
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('messages from both installations of the same account are readable by the peer', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, [
      'alice-install-a',
      'alice-install-b',
      'bob',
    ]);
    const [aliceA, aliceB, bob] = agents;

    try {
      await aliceA.navigateToApp();
      await aliceB.navigateToApp();
      await bob.navigateToApp();

      await aliceA.login('alice');
      await aliceB.login('alice');
      await bob.login('bob');

      const deviceIdA = await readSignalDeviceId(aliceA);
      const deviceIdB = await readSignalDeviceId(aliceB);
      expect(deviceIdA).not.toBe(deviceIdB);

      await aliceA.selectChat('Bob Vance');
      await aliceB.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');

      const stamp = Date.now();
      const fromA = `From installation A ${stamp}`;
      await aliceA.sendMessage(fromA);
      await bob.waitForMessage(fromA, 30000);
      await expectExactMessageBody(bob, fromA);

      // The second installation must remain addressable at the same time as
      // the first: its device has its own key material and sender session.
      const fromB = `From installation B ${stamp}`;
      await aliceB.sendMessage(fromB);
      await bob.waitForMessage(fromB, 30000);
      await expectExactMessageBody(bob, fromB);

      const bobBodies = await bob['page'].locator(SELECTORS.messageText).allInnerTexts();
      expect(bobBodies).toEqual(expect.arrayContaining([fromA, fromB]));
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('reloading an installation keeps its Signal device id and sessions', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice-install', 'bob']);
    const [alice, bob] = agents;

    try {
      await alice.navigateToApp();
      await bob.navigateToApp();

      await alice.login('alice');
      await bob.login('bob');

      await alice.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');

      const deviceIdBeforeReload = await readSignalDeviceId(alice);

      // This message is sent before the reload. The assertion is deliberately
      // made only after the reload, so the reloaded installation has to load
      // and decrypt the earlier ciphertext with the session it kept.
      const beforeReload = `Sent before reload ${Date.now()}`;
      await bob.sendMessage(beforeReload);

      await alice['page'].reload({ waitUntil: 'domcontentloaded' });
      await alice.waitForWebSocketConnection();

      const deviceIdAfterReload = await readSignalDeviceId(alice);
      expect(deviceIdAfterReload).toBe(deviceIdBeforeReload);

      await alice.selectChat('Bob Vance');
      await alice.waitForMessage(beforeReload, 30000);
      await expectExactMessageBody(alice, beforeReload);

      // The peer must still decrypt a message sent by the reloaded
      // installation: the stable device id kept the Signal session alive.
      const afterReload = `Sent after reload ${Date.now()}`;
      await alice.sendMessage(afterReload);
      await bob.waitForMessage(afterReload, 30000);
      await expectExactMessageBody(bob, afterReload);
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });
});
