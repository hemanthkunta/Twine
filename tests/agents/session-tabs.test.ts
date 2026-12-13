import { test, expect } from '@playwright/test';
import { TestAgent, SELECTORS } from './base';

test('two tabs renew one login and both return to sign-in on logout', async ({ page, context }) => {
  const alice = new TestAgent(page, context, 'alice');
  await alice.navigateToApp();
  await alice.login('alice');
  const second = await context.newPage();
  const tabs = [page, second];
  await second.goto(page.url());
  await expect(second.locator(SELECTORS.chatList)).toBeVisible({ timeout: 20000 });
  const renewals: number[] = [];
  for (const tab of tabs) tab.on('response', response => {
    if (response.url().endsWith('/auth/refresh')) renewals.push(response.status());
  });
  await Promise.all(tabs.map(tab => tab.evaluate(() => window.dispatchEvent(new Event('focus')))));
  await expect.poll(() => renewals.length).toBeGreaterThan(0);
  for (const tab of tabs) {
    await tab.reload();
    await expect(tab.locator(SELECTORS.chatList)).toBeVisible({ timeout: 20000 });
  }
  expect(renewals.every(status => status === 200)).toBe(true);
  await second.getByTitle('Log Out').click();
  for (const tab of tabs) {
    await expect(tab.locator(SELECTORS.authModal)).toBeVisible({ timeout: 20000 });
    await expect(tab.locator(SELECTORS.chatList)).not.toBeVisible();
  }
});
