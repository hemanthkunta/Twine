import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 320, height: 568 }, serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/request-otp')) {
      return route.fulfill({ json: { channel: 'email', resendAfterSeconds: 30 } });
    }
    if (path.endsWith('/auth/login')) {
      return route.fulfill({ json: { requiresTwoFactor: true, challengeId: 'test', method: 'totp' } });
    }
    return route.fulfill({ status: 403, json: { error: 'Unavailable' } });
  });
  await page.goto('/');
  await expect(page.getByRole('dialog', { name: 'Twine sign in' })).toBeVisible();
});

test('switching the code destination reveals and selects the address', async ({ page }) => {
  await page.getByRole('button', { name: 'Phone or Email' }).click();
  const field = page.getByLabel('Phone Number or Email Address');
  await field.fill('example@example.invalid');
  await page.getByRole('button', { name: 'Send Verification Code' }).click();
  await page.getByText(/Use a different number/).click();
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.type('replacement');
  await expect(field).toHaveValue('replacement');
});

test('keyboard focus stays in the active dialog and Escape closes only 2FA', async ({ page }) => {
  await page.getByLabel('Username or Phone').fill('qa');
  await page.getByLabel('Password', { exact: true }).fill('example');
  await page.locator('form button[type=submit]').click();
  const challenge = page.getByRole('dialog', { name: 'Two-factor authentication' });
  await expect(challenge).toBeVisible();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await challenge.evaluate(el =>
      document.activeElement === document.body || el.contains(document.activeElement)
    )).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(challenge).toBeHidden();
  await expect(page.getByLabel('Username or Phone')).toBeVisible();
});

test('web installation needs browser confirmation', async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), {
      prompt: async () => {},
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    }));
  });
  await page.getByRole('button', { name: 'Install app', exact: true }).click();
  await expect(page.getByText(/Waiting for your browser/)).toBeVisible();
  await expect(page.getByText('Installed', { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(page.getByRole('button', { name: 'Installed' })).toBeDisabled();
});
