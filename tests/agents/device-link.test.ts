import { test, expect } from '@playwright/test';
import { createTestAgents, SELECTORS } from './base';

test('QR approval signs a separate browser into the approving account', async ({ browser }) => {
  const [source, destination] = await createTestAgents(browser, 2, ['source', 'destination']);
  try {
    await source.navigateToApp();
    await source.login('alice');
    await destination.navigateToApp();
    const page = destination['page'];
    const started = page.waitForResponse(r => r.url().endsWith('/auth/device-link/start'));
    await page.getByRole('button', { name: 'Sign in with a QR code' }).click();
    const { id } = await (await started).json();
    await expect(page.getByAltText('Scan with your signed-in browser')).toBeVisible();
    const number = await page.getByText(/^\d{6}$/).innerText();
    const approver = source['page'];
    const approve = (dialog: import('@playwright/test').Dialog) =>
      dialog.type() === 'prompt' && dialog.message().startsWith('Sign another browser')
        ? dialog.accept(number) : dialog.dismiss();
    // This test handles the two expected dialogs instead of the default dismissal.
    approver.removeAllListeners('dialog');
    approver.on('dialog', approve);
    await approver.evaluate(request => { location.hash = 'device=' + request; }, id);
    await expect(page.locator(SELECTORS.chatList)).toBeVisible({ timeout: 25000 });
    await destination.waitForWebSocketConnection();
    await destination.selectChat('Bob Vance');
  } finally {
    await Promise.all([source.close(), destination.close()]);
  }
});
