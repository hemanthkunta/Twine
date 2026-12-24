import { test, expect } from '@playwright/test';
import { createTestAgents, SELECTORS } from './base';

test('settings preserves rejected edits and applies every theme on a narrow screen', async ({ browser }) => {
  const [alice] = await createTestAgents(browser, 1, ['alice'], { serviceWorkers: 'block' });
  const page = alice['page'];
  try {
    await page.route('**/api/users/profile', route => route.request().method() === 'PUT'
      ? route.fulfill({ status: 503, json: { error: 'Temporary outage' } })
      : route.continue());
    await alice.navigateToApp();
    await alice.login('alice');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.getByTitle('Settings & Preferences').click();
    const field = page.locator('#profile-bio');
    await field.fill('Unsaved profile');
    await page.getByRole('button', { name: 'Save Profile Changes' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(field).toHaveValue('Unsaved profile');
    await page.getByText('Themes', { exact: true }).click();
    const themes = [
      ['Midnight OLED', 'midnight_oled'], ['Cyberpunk Neon Cyan', 'cyberpunk_cyan'],
      ['Obsidian Emerald', 'obsidian_emerald'], ['Solar Sunset', 'solar_sunset'],
      ['Arctic Snow Light', 'snow_light'], ['Aerogram Classic Dark', 'classic_dark'],
    ];
    for (const [name, id] of themes) {
      const button = page.getByRole('button', { name: new RegExp(name) });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('html')).toHaveAttribute('data-theme', id);
      expect(await button.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await page.getByRole('button', { name: /Arctic Snow Light/ }).click();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'snow_light');
    await page.getByTitle('Settings & Preferences').click();
    for (const [tab, endpoint, empty, response] of [
      ['Blocked', 'blocked', 'No Blocked Contacts', { blockedUserIds: [] }],
      ['Sessions', 'sessions', 'No active sessions found.', { sessions: [] }],
    ] as const) {
      let rejected = true;
      await page.route('**/api/users/' + endpoint, route => rejected
        ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
        : route.fulfill({ json: response }));
      await page.getByRole('button', { name: tab, exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('Could not load');
      await expect(page.getByText(empty, { exact: true })).toHaveCount(0);
      rejected = false;
      await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByText(empty, { exact: true })).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
    }
  } finally {
    await alice.close();
  }
});

test('compact account switcher keeps the phone tab clear of the close button', async ({ browser }) => {
  const [alice] = await createTestAgents(browser, 1, ['alice']);
  const page = alice['page'];
  try {
    await alice.navigateToApp();
    await alice.login('alice');
    await page.getByTitle('Switch User Account').click();
    const close = page.getByTitle('Close', { exact: true });
    const phone = page.getByRole('button', { name: 'Phone or Email', exact: true });
    for (const viewport of [{ width: 320, height: 568 }, { width: 667, height: 320 }]) {
      await page.setViewportSize(viewport);
      await expect(phone).toBeInViewport({ ratio: 0.99 });
      const [a, b] = await Promise.all([close.boundingBox(), phone.boundingBox()]);
      expect(a && b && (a.y + a.height <= b.y || b.x + b.width <= a.x)).toBeTruthy();
    }
    await phone.click();
    await expect(phone).toHaveAttribute('aria-pressed', 'true');
    await close.click();
    await expect(phone).toBeHidden();
  } finally {
    await alice.close();
  }
});

test('compact group picker supports keyboard selection and the radar fits a narrow screen', async ({ browser }) => {
  const [alice] = await createTestAgents(browser, 1, ['alice']);
  const page = alice['page'];
  try {
    await alice.navigateToApp();
    await alice.login('alice');
    await alice.waitForWebSocketConnection();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.locator(SELECTORS.newGroupButton).click();
    const modal = page.locator('.glass-modal').filter({ has: page.getByLabel('Close group creation') });
    const bob = modal.getByRole('button', { name: /Bob Vance/ });
    await bob.press('Space');
    await expect(bob).toHaveAttribute('aria-pressed', 'true');
    await bob.press('Enter');
    await expect(bob).toHaveAttribute('aria-pressed', 'false');
    await page.setViewportSize({ width: 667, height: 320 });
    const submit = modal.getByRole('button', { name: 'Create Supergroup' });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport({ ratio: 0.99 });
    await modal.getByLabel('Close group creation').click();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.locator('button[title*="Open Couple P2P Mesh Radar"]').click();
    const radar = page.locator('.glass-modal').filter({ hasText: 'ECDH Trust Anchor' });
    await expect(radar).toBeVisible();
    expect(await radar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  } finally {
    await alice.close();
  }
});

test('deleting a quiz answer requires a new choice and a failed save keeps it', async ({ browser }) => {
  // Intercept the first publish before a service worker can handle it.
  const [alice] = await createTestAgents(browser, 1, ['alice'], { serviceWorkers: 'block' });
  const page = alice['page'];
  try {
    await alice.navigateToApp();
    await alice.login('alice');
    await alice.waitForWebSocketConnection();
    await alice.createGroup(`Quiz ${Date.now()}`, ['Bob Vance']);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.locator('button[title^="More options"]').click();
    await page.getByText('Create Poll or Quiz', { exact: true }).click();
    await page.getByLabel('Question', { exact: true }).fill('Lunch?');
    await page.getByRole('textbox', { name: 'Option 1', exact: true }).fill('Rice');
    await page.getByRole('textbox', { name: 'Option 2', exact: true }).fill('Soup');
    await page.getByText('Add an Option').click();
    await page.getByRole('textbox', { name: 'Option 3', exact: true }).fill('Cake');
    await page.getByLabel('Quiz Mode').check();
    await page.getByLabel('Mark option 3 correct').click();
    await page.getByLabel('Remove option 3').click();
    const submit = page.getByRole('button', { name: 'Create Poll', exact: true });
    await submit.click();
    await expect(page.getByText('Choose a non-empty option as the correct answer.')).toBeVisible();
    const answer = page.getByLabel('Mark option 2 correct');
    await answer.click();
    await page.route('**/api/polls/create', route => route.fulfill({status: 503, json: {error: 'Temporary failure'}}), { times: 1 });
    await submit.click();
    await expect(page.getByText(/Could not publish/)).toBeVisible();
    await expect(answer).toHaveAttribute('aria-pressed', 'true');
    const request = page.waitForRequest('**/api/polls/create');
    await submit.click();
    expect((await request).postDataJSON()).toMatchObject({correctOptionIndex: 1, options: ['Rice', 'Soup']});
    await expect(submit).toBeHidden();
  } finally {
    await alice.close();
  }
});
