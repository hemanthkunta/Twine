import { test, expect } from '@playwright/test';
import { TestAgent, DEMO_USERS, SELECTORS, createTestAgents } from './base';

test.describe('Direct Messaging Tests', () => {
  test('encrypted edit reaches both browsers without text on the wire', async ({browser}) => {
    const agents = await createTestAgents(browser, 2, ['alice','bob']);
    const [alice,bob] = agents;
    const edits: string[] = [];
    try {
      alice['page'].on('websocket', socket => socket.on('framesent', ({payload}) => {
        const frame = String(payload);
        if (frame.includes('chat:edit_message')) edits.push(frame);
      }));
      await alice.navigateToApp();
      const prior = process.env.TWINE_PRIOR_WEB_DIST;
      let receivedEdit: {id:string;ciphertext_payload:string} | undefined;
      if (prior) bob['page'].on('websocket', socket => socket.on('framereceived', ({payload}) => {
        const frame = JSON.parse(String(payload));
        if (frame.type === 'chat:message_edited' && frame.payload.message.ciphertext_payload) receivedEdit = frame.payload.message;
      }));
      if (prior) await bob['page'].goto(new URL('/prior.html',process.env.PW_BASE_URL!).href);
      else await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      await alice.waitForWebSocketConnection();
      await bob.waitForWebSocketConnection();
      await alice.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');
      const original = 'Before revision ' + Date.now();
      const revised = 'After revision ' + Date.now();
      await alice.sendMessage(original);
      await bob.waitForMessage(original);
      const bubble = alice['page'].locator('.msg-bubble').filter({hasText:original});
      await bubble.hover();
      await alice['page'].locator('.message-pop').filter({has:bubble}).locator('button[title="Edit"]').click();
      const composer = alice['page'].locator('textarea:visible').last();
      await expect(composer).toHaveValue(original);
      await composer.fill(revised);
      await composer.press('Enter');
      if (prior) {
        await expect.poll(() => Boolean(receivedEdit)).toBe(true);
        if (process.env.TWINE_TEST_WEB_UPGRADE === '1') {
          await bob.waitForMessage('[Encrypted edit — refresh Twine to read the update]');
          await expect(bob['page'].locator('.msg-bubble').filter({hasText:original})).toHaveCount(0);
          // Wait for the old writer to commit. Navigating sooner can cancel
          // the transaction and give a false pass on a clean history fetch.
          await bob['page'].waitForFunction(({id,ciphertext_payload}) => new Promise<boolean>((resolve,reject) => {
            const open = indexedDB.open('aerogram_offline_db');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const read = db.transaction('messages').objectStore('messages').get(id);
              read.onsuccess = () => resolve(read.result?.ciphertext_payload === ciphertext_payload);
              read.onerror = () => reject(read.error);
              db.close();
            };
          }), receivedEdit!);
          // Keep the same profile, local message cache and Signal installation.
          await bob.navigateToApp();
          await bob.waitForWebSocketConnection();
          await bob.selectChat('Alice Walker');
        }
      }
      await bob.waitForMessage(revised);
      if (prior && process.env.TWINE_TEST_WEB_UPGRADE === '1') {
        await bob['page'].reload();
        await bob.waitForWebSocketConnection();
        await bob.selectChat('Alice Walker');
        await bob.waitForMessage(revised);
      }
      await alice.waitForMessage(revised);
      expect(edits).toHaveLength(1);
      expect(edits[0]).not.toContain(revised);
      const body = JSON.parse(edits[0]).payload;
      expect(body.ciphertext_payload).toBeTruthy();
      expect(body.previous_ciphertext_payload).toBeTruthy();
      expect(body.ciphertext_payload).not.toBe(body.previous_ciphertext_payload);
      for (const agent of agents) {
        await expect(agent['page'].locator('.msg-bubble').filter({hasText:original})).toHaveCount(0);
      }
    } finally {
      for (const agent of agents) await agent.close();
    }
  });
  test('alice sends message to bob', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await alice.waitForWebSocketConnection();
      await bob.waitForWebSocketConnection();
      
      await alice.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');
      
      const message = `Hello from Alice ${Date.now()}`;
      await alice.sendMessage(message);
      
      await alice.waitForMessage(message);
      await expect(alice['page'].locator(`text=${message}`).first()).toBeVisible();
      
      await bob.waitForMessage(message);
      await expect(bob['page'].locator(`text=${message}`).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('bob replies to alice', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await alice.waitForWebSocketConnection();
      await bob.waitForWebSocketConnection();
      
      // Both sides must open the conversation: a delivered message updates the
      // chat-list preview, but only renders as a bubble in the open chat. Alice
      // otherwise stays on the default Saved Notes view and no .msg-bubble exists.
      await alice.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');
      
      const message = `Reply from Bob ${Date.now()}`;
      await bob.sendMessage(message);
      
      await bob.waitForMessage(message);
      await expect(bob['page'].locator(`text=${message}`).first()).toBeVisible();
      
      await alice.waitForMessage(message);
      await expect(alice['page'].locator(`text=${message}`).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('bidirectional conversation', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await alice.waitForWebSocketConnection();
      await bob.waitForWebSocketConnection();
      
      await alice.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');
      
      for (let i = 0; i < 5; i++) {
        const fromAlice = `Alice message ${i} - ${Date.now()}`;
        await alice.sendMessage(fromAlice);
        await alice.waitForMessage(fromAlice);
        await bob.waitForMessage(fromAlice);
        
        const fromBob = `Bob reply ${i} - ${Date.now()}`;
        await bob.sendMessage(fromBob);
        await bob.waitForMessage(fromBob);
        await alice.waitForMessage(fromBob);
      }
      
      const aliceMessages = await alice['page'].locator(SELECTORS.messageBubble).count();
      const bobMessages = await bob['page'].locator(SELECTORS.messageBubble).count();
      
      expect(aliceMessages).toBeGreaterThanOrEqual(5);
      expect(bobMessages).toBeGreaterThanOrEqual(5);
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('message delivery receipts', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await alice.waitForWebSocketConnection();
      await bob.waitForWebSocketConnection();
      
      await alice.selectChat('Bob Vance');
      await bob.selectChat('Alice Walker');
      
      const message = `Test receipts ${Date.now()}`;
      await alice.sendMessage(message);
      
      await alice.waitForMessage(message);
      await bob.waitForMessage(message);
      
      await expect(alice['page'].locator(SELECTORS.statusTicks).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('multiple concurrent conversations', async ({ browser }) => {
    const agents = await createTestAgents(browser, 4, ['alice', 'bob', 'charlie', 'diana']);
    const [alice, bob, charlie, diana] = agents;
    
    try {
      // Each account owns a separate browser context. Start them together
      // so setup on slower engines doesn't consume the delivery test's budget.
      const names = ['alice', 'bob', 'charlie', 'diana'];
      await Promise.all(agents.map(async (agent, i) => {
        await agent.navigateToApp();
        await agent.login(names[i]);
        await agent.waitForWebSocketConnection();
      }));
      await Promise.all([
        alice.selectChat('Bob Vance'),
        bob.selectChat('Alice Walker'),
        charlie.selectChat('Diana Prince'),
      ]);
      await diana.selectChat('Charlie Smith');

      const msg1 = `Alice->Bob ${Date.now()}`;
      const msg2 = `Charlie->Diana ${Date.now()}`;
      
      await Promise.all([
        alice.sendMessage(msg1),
        charlie.sendMessage(msg2),
      ]);
      
      await Promise.all([
        bob.waitForMessage(msg1),
        diana.waitForMessage(msg2),
      ]);
      
      await expect(bob['page'].locator(`text=${msg1}`).first()).toBeVisible();
      await expect(diana['page'].locator(`text=${msg2}`).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });
});
