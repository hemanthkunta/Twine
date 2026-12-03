import { test, expect, Page } from '@playwright/test';
import { TestAgent, createTestAgents } from './base';

/**
 * The browser's moderation features, driven against the live server.
 *
 * The backend already served the ban routes and already let an owner or an
 * admin remove somebody else's message over the existing `chat:delete_message`
 * frame — but the browser offered neither, so the moderation feature was
 * "known-incomplete" on the desktop client.
 *
 * These checks are the *end-to-end* half: the backend suite proves the rules
 * (`backend/src/test/chat_moderation.test.ts`) and the vitest suite proves the
 * component (`client/tests/moderation.test.tsx`); this one proves the two are
 * actually wired together in the running app.
 */
test.describe('Moderation Tests', () => {
  /** The member-management modal, scoped by its title. */
  function membersModal(page: Page) {
    return page.locator('div.fixed.inset-0.z-50').filter({ hasText: 'Group members' }).first();
  }

  test('the owner can ban a member and the banned member loses the chat', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;

    try {
      for (const agent of agents) {
        await agent.navigateToApp();
      }
      await alice.login('alice');
      await bob.login('bob');
      await Promise.all(agents.map((a) => a.waitForWebSocketConnection()));

      const groupName = `Ban Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance']);
      await bob.selectGroup(groupName);

      // Bob is in the group.
      await expect(bob['page'].locator('main header').getByText('2 members')).toBeVisible();

      // Alice bans Bob. The app asks first, so the harness has to confirm.
      await alice['page'].click('button[title="Members & Administration"]', { timeout: 15000 });
      const modal = membersModal(alice['page']);
      await modal.waitFor({ state: 'visible', timeout: 15000 });
      await expect(modal.locator('[data-member-id="usr_bob_002"]')).toBeVisible();

      alice.acceptDialogs();
      await modal.locator('[data-testid="ban-member-usr_bob_002"]').click();

      // Bob is out of the member list…
      await expect(modal.locator('[data-member-id="usr_bob_002"]')).toHaveCount(0);
      // …and the ban is listed, so the owner can lift it.
      await modal.locator('[data-testid="show-banned-people"]').click();
      await expect(modal.locator('[data-testid="unban-member-usr_bob_002"]')).toBeVisible();

      // Bob's own chat list drops the conversation: the server tells him he
      // is out of the chat (`chat:removed`), so the stale entry goes away
      // without a reload.
      await expect(bob['page'].locator(`text=${groupName}`)).toHaveCount(0, { timeout: 20000 });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('a banned member cannot be added back until the ban is lifted', async ({ browser }) => {
    const [alice] = await createTestAgents(browser, 1, ['alice']);

    try {
      await alice.navigateToApp();
      await alice.login('alice');
      await alice.waitForWebSocketConnection();

      const groupName = `Ban Readd ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance']);

      await alice['page'].click('button[title="Members & Administration"]', { timeout: 15000 });
      const modal = membersModal(alice['page']);
      await modal.waitFor({ state: 'visible', timeout: 15000 });

      alice.acceptDialogs();
      await modal.locator('[data-testid="ban-member-usr_bob_002"]').click();
      await expect(modal.locator('[data-member-id="usr_bob_002"]')).toHaveCount(0);

      // Adding Bob again is refused — the ban is what keeps them out. The
      // server's own reason is shown.
      await modal.getByRole('button', { name: 'Add people' }).click();
      await modal.getByPlaceholder('Search for a person').fill('Bob');
      await modal.getByRole('button', { name: 'Search' }).click();
      await modal.locator('[data-user-id="usr_bob_002"]').click();
      await modal.getByRole('button', { name: 'Add 1 person' }).click();
      await expect(modal.getByText(/banned/i).first()).toBeVisible();

      // Back to the roster, then into the ban list.
      await modal.getByRole('button', { name: 'Back', exact: true }).click();
      await modal.locator('[data-testid="show-banned-people"]').click();
      await expect(modal.locator('[data-testid="unban-member-usr_bob_002"]')).toBeVisible();

      // Lifting the ban does not add Bob back — that is the separate
      // "add people" action, and it works again now.
      alice.acceptDialogs();
      await modal.locator('[data-testid="unban-member-usr_bob_002"]').click();
      await expect(modal.locator('[data-testid="unban-member-usr_bob_002"]')).toHaveCount(0);

      await modal.locator('[data-testid="bans-back"]').click();
      await modal.getByRole('button', { name: 'Add people' }).click();
      await modal.getByPlaceholder('Search for a person').fill('Bob');
      await modal.getByRole('button', { name: 'Search' }).click();
      await modal.locator('[data-user-id="usr_bob_002"]').click();
      await modal.getByRole('button', { name: 'Add 1 person' }).click();

      await expect(modal.locator('[data-member-id="usr_bob_002"]')).toBeVisible();
    } finally {
      await alice.close();
    }
  });

  test('the owner can remove a message another member sent', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;

    try {
      for (const agent of agents) {
        await agent.navigateToApp();
      }
      await alice.login('alice');
      await bob.login('bob');
      await Promise.all(agents.map((a) => a.waitForWebSocketConnection()));

      const groupName = `Moderated Group ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance']);
      await bob.selectGroup(groupName);
      await alice.selectGroup(groupName);

      // Bob sends something the owner does not want in the chat.
      const message = `Off topic ${Date.now()}`;
      await bob.sendMessage(message);
      await alice.waitForMessage(message);
      await expect(alice['page'].locator(`text=${message}`).first()).toBeVisible();

      // Alice is the owner: she gets the moderation button on Bob's message.
      // A plain member would only get the delete on their *own* messages.
      const moderate = alice['page'].locator('[data-testid="moderate-delete-message"]');
      await expect(moderate.first()).toBeVisible();

      // The toolbar is revealed on hover and is `pointer-events: none` until
      // then, so the message row has to be hovered first — otherwise the
      // click lands on the row above the bubble.
      const row = alice['page']
        .locator('div.message-pop')
        .filter({ has: alice['page'].locator('[data-testid="moderate-delete-message"]') })
        .first();
      await row.hover();
      await moderate.first().click();

      // The message is gone for everybody.
      await expect(alice['page'].locator(`text=${message}`)).toHaveCount(0, { timeout: 20000 });
      await expect(bob['page'].locator(`text=${message}`)).toHaveCount(0, { timeout: 20000 });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('a plain member is not offered the moderation button', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;

    try {
      for (const agent of agents) {
        await agent.navigateToApp();
      }
      await alice.login('alice');
      await bob.login('bob');
      await Promise.all(agents.map((a) => a.waitForWebSocketConnection()));

      const groupName = `No Moderation ${Date.now()}`;
      await alice.createGroup(groupName, ['Bob Vance']);
      await bob.selectGroup(groupName);

      const message = `Not yours ${Date.now()}`;
      await alice.sendMessage(message);
      await bob.waitForMessage(message);

      // Bob is a plain member: Alice's message carries no moderation button.
      await expect(bob['page'].locator('[data-testid="moderate-delete-message"]')).toHaveCount(0);
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });
});
