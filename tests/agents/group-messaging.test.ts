import { test, expect } from '@playwright/test';
import { TestAgent, DEMO_USERS, SELECTORS, createTestAgents } from './base';

test.describe('Group Messaging Tests', () => {
  test('alice creates group with bob and charlie', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, ['alice', 'bob', 'charlie']);
    const [alice, bob, charlie] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await charlie.navigateToApp();
      
      await alice.login('alice');
      await bob.login('bob');
      await charlie.login('charlie');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      const groupName = `Test Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance', 'Charlie Smith']);
      
      await expect(alice['page'].locator(SELECTORS.composer)).toBeVisible();
      
      await bob['page'].waitForSelector(`text=${groupName}`, { timeout: 25000 });
      await expect(bob['page'].locator(`text=${groupName}`).first()).toBeVisible();
      
      await charlie['page'].waitForSelector(`text=${groupName}`, { timeout: 25000 });
      await expect(charlie['page'].locator(`text=${groupName}`).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('group message fan-out to all members', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, ['alice', 'bob', 'charlie']);
    const [alice, bob, charlie] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await charlie.navigateToApp();
      
      await alice.login('alice');
      await bob.login('bob');
      await charlie.login('charlie');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      const groupName = `Fanout Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance', 'Charlie Smith']);
      await bob.selectGroup(groupName);
      await charlie.selectGroup(groupName);
      
      const message = `Group message ${Date.now()}`;
      await alice.sendMessage(message);
      
      await alice.waitForMessage(message);
      await bob.waitForMessage(message);
      await charlie.waitForMessage(message);
      
      await expect(alice['page'].locator(`text=${message}`).first()).toBeVisible();
      await expect(bob['page'].locator(`text=${message}`).first()).toBeVisible();
      await expect(charlie['page'].locator(`text=${message}`).first()).toBeVisible();
      const revised = `Group revision ${Date.now()}`;
      const item = alice['page'].locator('.message-pop').filter({hasText:message});
      await item.hover();
      await item.locator('button[title="Edit"]').click();
      const composer = alice['page'].locator('textarea:visible').last();
      await expect(composer).toHaveValue(message);
      await composer.fill(revised);
      await composer.press('Enter');
      for (const agent of agents) {
        await agent.waitForMessage(revised);
        await expect(agent['page'].locator('.msg-bubble').filter({hasText:message})).toHaveCount(0);
      }
      await bob['page'].reload();
      await bob.waitForWebSocketConnection();
      await bob.selectGroup(groupName);
      await bob.waitForMessage(revised);
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('bob replies in group', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, ['alice', 'bob', 'charlie']);
    const [alice, bob, charlie] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await charlie.navigateToApp();
      
      await alice.login('alice');
      await bob.login('bob');
      await charlie.login('charlie');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      const groupName = `Reply Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance', 'Charlie Smith']);
      
      await alice.sendMessage(`Alice starts ${Date.now()}`);
      
      await bob.selectGroup(groupName);
      await charlie.selectGroup(groupName);
      
      const reply = `Bob replies ${Date.now()}`;
      await bob.sendMessage(reply);
      
      await alice.waitForMessage(reply);
      await charlie.waitForMessage(reply);
      
      await expect(alice['page'].locator(`text=${reply}`).first()).toBeVisible();
      await expect(charlie['page'].locator(`text=${reply}`).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('multiple groups simultaneously', async ({ browser }) => {
    const agents = await createTestAgents(browser, 4, ['alice', 'bob', 'charlie', 'diana']);
    const [alice, bob, charlie, diana] = agents;
    
    try {
      for (const agent of agents) {
        await agent.navigateToApp();
      }
      await alice.login('alice');
      await bob.login('bob');
      await charlie.login('charlie');
      await diana.login('diana');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      const group1 = `Group One ${Date.now()}`;
      const group2 = `Group Two ${Date.now()}`;
      
      await alice.createGroup(group1, ['Bob Vance']);
      await charlie.createGroup(group2, ['Diana Prince']);
      
      await Promise.all([
        alice.sendMessage(`Group 1 message ${Date.now()}`),
        charlie.sendMessage(`Group 2 message ${Date.now()}`),
      ]);
      
      await bob['page'].waitForSelector(`text=${group1}`, { timeout: 25000 });
      await diana['page'].waitForSelector(`text=${group2}`, { timeout: 25000 });
      
      await expect(bob['page'].locator(`text=${group1}`).first()).toBeVisible();
      await expect(diana['page'].locator(`text=${group2}`).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('group message delivery receipts', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, ['alice', 'bob', 'charlie']);
    const [alice, bob, charlie] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await charlie.navigateToApp();
      
      await alice.login('alice');
      await bob.login('bob');
      await charlie.login('charlie');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      const groupName = `Receipt Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance', 'Charlie Smith']);
      await bob.selectGroup(groupName);
      await charlie.selectGroup(groupName);
      
      const message = `Receipt test ${Date.now()}`;
      await alice.sendMessage(message);
      
      await alice.waitForMessage(message);
      await bob.waitForMessage(message);
      await charlie.waitForMessage(message);
      
      await expect(alice['page'].locator(SELECTORS.statusTicks).first()).toBeVisible();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  // ── Group member management (browser) ────────────────────────────────
  //
  // The backend served the administration routes and the phone had a sheet
  // for them, but the browser could only read the member list. These two
  // checks drive the browser's own modal against the live server: the first
  // one proves the owner's actions work end to end, the second one proves
  // the change reaches the other members over the socket.

  /** The member-management modal, scoped by its title. */
  function membersModal(page: import('@playwright/test').Page) {
    return page.locator('div.fixed.inset-0.z-50').filter({ hasText: 'Group members' }).first();
  }

  test('the owner can promote, remove and add members in the browser', async ({ browser }) => {
    const [alice] = await createTestAgents(browser, 1, ['alice']);

    try {
      await alice.navigateToApp();
      await alice.login('alice');
      await alice.waitForWebSocketConnection();

      const groupName = `Admin Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance', 'Charlie Smith']);

      // The administration is behind the header's member button.
      await alice['page'].click('button[title="Members & Administration"]', { timeout: 15000 });
      const modal = membersModal(alice['page']);
      await modal.waitFor({ state: 'visible', timeout: 15000 });

      // Everybody is listed, with the roles the server gave them.
      await expect(modal.locator('[data-member-id="usr_alice_001"]')).toBeVisible();
      await expect(modal.locator('[data-member-id="usr_bob_002"]')).toBeVisible();
      await expect(modal.locator('[data-member-id="usr_charlie_003"]')).toBeVisible();
      await expect(modal.getByText('3 people')).toBeVisible();

      // Promote Charlie.
      await modal
        .locator('[data-member-id="usr_charlie_003"] button[title="Make an admin"]')
        .click();
      await expect(
        modal.locator('[data-member-id="usr_charlie_003"]').getByText('Admin', { exact: true })
      ).toBeVisible();

      // Remove Bob (the app asks first, so the harness has to confirm).
      alice.acceptDialogs();
      await modal
        .locator('[data-member-id="usr_bob_002"] button[title="Remove from the chat"]')
        .click();
      await expect(modal.locator('[data-member-id="usr_bob_002"]')).toHaveCount(0);
      await expect(modal.getByText('2 people')).toBeVisible();

      // Add Diana back.
      await modal.getByRole('button', { name: 'Add people' }).click();
      await modal.getByPlaceholder('Search for a person').fill('Diana');
      await modal.getByRole('button', { name: 'Search' }).click();
      await modal.locator('[data-user-id="usr_diana_004"]').click();
      await modal.getByRole('button', { name: 'Add 1 person' }).click();
      await expect(modal.locator('[data-member-id="usr_diana_004"]')).toBeVisible();
      await expect(modal.getByText('3 people')).toBeVisible();
    } finally {
      await alice.close();
    }
  });

  test('a member list change reaches the other members', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'charlie']);
    const [alice, charlie] = agents;

    try {
      for (const agent of agents) {
        await agent.navigateToApp();
      }
      await alice.login('alice');
      await charlie.login('charlie');
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));

      const groupName = `Broadcast Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance', 'Charlie Smith']);
      await charlie.selectGroup(groupName);

      // Charlie's header counts the members of the open group. The chat
      // header is the one inside <main> — the app shell has another <header>
      // above the sidebar, so `header` alone would match that one.
      await expect(charlie['page'].locator('main header').getByText('3 members')).toBeVisible();

      // Alice removes Bob; the other members learn about it over the socket.
      await alice['page'].click('button[title="Members & Administration"]', { timeout: 15000 });
      const modal = membersModal(alice['page']);
      await modal.waitFor({ state: 'visible', timeout: 15000 });
      alice.acceptDialogs();
      await modal
        .locator('[data-member-id="usr_bob_002"] button[title="Remove from the chat"]')
        .click();
      await expect(modal.locator('[data-member-id="usr_bob_002"]')).toHaveCount(0);

      // Charlie's header drops to the new count without a reload.
      await expect(charlie['page'].locator('main header').getByText('2 members')).toBeVisible({
        timeout: 20000,
      });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });
});
