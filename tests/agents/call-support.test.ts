import { test, expect } from '@playwright/test';
import { createTestAgents, SELECTORS } from './base';

test('a browser without WebRTC keeps the draft and never starts a call', async ({ browser }) => {
  const [alice] = await createTestAgents(browser, 1, ['alice']);
  const page = alice['page'];
  try {
    await page.addInitScript(() => {
      // WebKit on Windows already lacks WebRTC. Exercise the same branch on other engines.
      if (typeof RTCPeerConnection === 'function') {
        Object.defineProperty(window, 'RTCPeerConnection', { value: undefined });
      }
    });
    const frames: string[] = [];
    page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
      if (String(payload).includes('webrtc:')) frames.push(String(payload));
    }));
    await alice.navigateToApp();
    await alice.login('alice');
    await alice.waitForWebSocketConnection();
    await alice.selectChat('Bob Vance');
    await page.setViewportSize({ width: 320, height: 568 });
    const composer = page.locator(SELECTORS.composer);
    await composer.fill('Keep my draft');
    const notice = page.getByRole('dialog', { name: 'Calls unavailable' });
    for (const selector of [SELECTORS.callButton, SELECTORS.videoCallButton]) {
      await page.locator(selector).click();
      await expect(notice).toContainText('WebRTC');
      const close = notice.getByRole('button', { name: 'Back to chat' });
      await expect(close).toBeInViewport({ ratio: 0.99 });
      await close.click();
      await expect(composer).toHaveValue('Keep my draft');
    }
    await page.setViewportSize({ width: 1200, height: 800 });
    await alice.createGroup('Local room ' + Date.now(), ['Bob Vance']);
    await page.getByTitle('Join group video room').click();
    await expect(notice).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(notice).toBeHidden();
    await expect(page.getByRole('dialog', {name: 'Group video room'})).toHaveCount(0);
    expect(frames).toHaveLength(0);
  } finally {
    await alice.close();
  }
});
