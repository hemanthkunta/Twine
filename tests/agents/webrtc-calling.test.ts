import { test, expect } from '@playwright/test';
import { TestAgent, DEMO_USERS, SELECTORS, createTestAgents } from './base';

// Enabling video mid-call needs a working camera even on a headless CI worker.
test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-device-for-media-stream'] },
});

test.describe('WebRTC Calling Tests', () => {
  test('alice initiates voice call to bob', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      await alice.selectChat('Bob Vance');
      
      const callButton = alice['page'].locator(SELECTORS.callButton);
      await expect(callButton).toBeVisible({ timeout: 10000 });
      
      await callButton.click();
      
      const callModal = alice['page'].locator('[data-testid="call-modal"]');
      await expect(callModal).toBeVisible({ timeout: 10000 });
      
      await bob['page'].waitForSelector('[data-testid="incoming-call"]', { timeout: 15000 });
      
      await alice['page'].waitForTimeout(2000);
      
      await callModal.locator('button:has-text("End Call")').click();
      
      await expect(callModal).not.toBeVisible({ timeout: 5000 });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('alice initiates video call to bob', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      await alice.selectChat('Bob Vance');
      
      const videoCallButton = alice['page'].locator(SELECTORS.videoCallButton);
      await expect(videoCallButton).toBeVisible({ timeout: 10000 });
      
      await videoCallButton.click();
      
      const callModal = alice['page'].locator('[data-testid="call-modal"]');
      await expect(callModal).toBeVisible({ timeout: 10000 });
      
      await bob['page'].waitForSelector('[data-testid="incoming-call"]', { timeout: 15000 });
      
      await expect(callModal.locator('text=Ringing').first()).toBeVisible();
      
      await callModal.locator('button:has-text("End Call")').click();
      
      await expect(callModal).not.toBeVisible({ timeout: 5000 });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('bob accepts incoming call', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      await alice.selectChat('Bob Vance');
      
      const callButton = alice['page'].locator(SELECTORS.callButton);
      await callButton.click();
      
      const incomingCall = bob['page'].locator('[data-testid="incoming-call"]');
      await expect(incomingCall).toBeVisible({ timeout: 15000 });
      
      await incomingCall.locator('button:has-text("Accept")').click();
      
      const callModal = bob['page'].locator('[data-testid="call-modal"]');
      await expect(callModal).toBeVisible({ timeout: 10000 });
      
      await callModal.locator('button:has-text("End Call")').click();
      
      await expect(callModal).not.toBeVisible({ timeout: 5000 });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('bob rejects incoming call', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      await alice.selectChat('Bob Vance');
      
      const callButton = alice['page'].locator(SELECTORS.callButton);
      await callButton.click();
      
      const incomingCall = bob['page'].locator('[data-testid="incoming-call"]');
      await expect(incomingCall).toBeVisible({ timeout: 15000 });
      
      await incomingCall.locator('button:has-text("Decline")').click();
      
      await expect(incomingCall).not.toBeVisible({ timeout: 5000 });
      
      const aliceCallModal = alice['page'].locator('[data-testid="call-modal"]');
      await expect(aliceCallModal.locator('text=Declined')).toBeVisible({ timeout: 5000 });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('call toggle video during call', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob'], {
      permissions: ['camera', 'microphone'],
    });
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      await alice.selectChat('Bob Vance');
      
      const callButton = alice['page'].locator(SELECTORS.callButton);
      await callButton.click();
      
      const incomingCall = bob['page'].locator('[data-testid="incoming-call"]');
      await expect(incomingCall).toBeVisible({ timeout: 15000 });
      await incomingCall.locator('button:has-text("Accept")').click();
      
      const aliceCallModal = alice['page'].locator('[data-testid="call-modal"]');
      await expect(aliceCallModal.getByText(/^Connected \(/)).toBeVisible({ timeout: 20000 });
      const toggleVideo = aliceCallModal.locator('button[title*="camera"]');
      
      await expect(toggleVideo).toHaveAttribute('title', 'Turn on camera');
      await toggleVideo.click();
      await expect(toggleVideo).toHaveAttribute('title', 'Turn off camera', { timeout: 3000 });
      await toggleVideo.click();
      await expect(toggleVideo).toHaveAttribute('title', 'Turn on camera', { timeout: 3000 });
      
      await aliceCallModal.locator('button:has-text("End Call")').click();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('call mute/unmute', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob']);
    const [alice, bob] = agents;
    
    try {
      await alice.navigateToApp();
      await bob.navigateToApp();
      await alice.login('alice');
      await bob.login('bob');
      
      await Promise.all(agents.map(a => a.waitForWebSocketConnection()));
      
      await alice.selectChat('Bob Vance');
      
      const callButton = alice['page'].locator(SELECTORS.callButton);
      await callButton.click();
      
      const incomingCall = bob['page'].locator('[data-testid="incoming-call"]');
      await expect(incomingCall).toBeVisible({ timeout: 15000 });
      await incomingCall.locator('button:has-text("Accept")').click();
      
      const aliceCallModal = alice['page'].locator('[data-testid="call-modal"]');
      // The title flips between 'Mute microphone'/'Unmute microphone' on click,
      // so the locator must match either state or it detaches after the first click.
      const muteButton = aliceCallModal.locator('button[title="Mute microphone"], button[title="Unmute microphone"]');
      const micButton = aliceCallModal.locator('button[title="Mute microphone"]');
      
      if (await micButton.isVisible({ timeout: 3000 })) {
        await muteButton.click();
        await expect(muteButton).toHaveAttribute('title', 'Unmute microphone', { timeout: 3000 });
        await muteButton.click();
        await expect(muteButton).toHaveAttribute('title', 'Mute microphone', { timeout: 3000 });
      }
      
      await aliceCallModal.locator('button:has-text("End Call")').click();
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });
});
