import { expect } from '@playwright/test';
import { test } from './call-fixture';
import { TestAgent, SELECTORS, createTestAgents } from './base';

/**
 * The MEDIA half of a call.
 *
 * `webrtc-calling.test.ts` covers the SIGNALLING (ring, accept, decline,
 * hang up). It never looked at the media, which is why the reported symptom
 * ("the video call video is not working", "in the audio call there are
 * issues") could sit behind a green suite: the old client silently replaced a
 * dead camera or microphone with a synthetic tone/canvas, and declared
 * "Connected" the moment a track arrived - before a single frame was decoded.
 *
 * These checks pin the media itself:
 *
 *   1. a connected video call carries DECODED frames on both sides and a
 *      live remote audio track;
 *   2. a camera that cannot be opened is ANNOUNCED, and the microphone still
 *      works (the old code threw the microphone away with the camera);
 *   3. the relay notice tells the truth about what the server actually
 *      serves - no invented "a relay is configured", and no silence when
 *      there is none.
 *
 * call-fixture.ts configures synthetic media per engine. Permissions or
 * a video-only rejection in createTestAgents exercise the denied camera.
 */
async function signIn(alice: TestAgent, bob: TestAgent) {
  await alice.navigateToApp();
  await bob.navigateToApp();
  await alice.login('alice');
  await bob.login('bob');
  await Promise.all([alice.waitForWebSocketConnection(), bob.waitForWebSocketConnection()]);
  await alice.selectChat('Bob Vance');
}

/** Alice calls Bob, Bob accepts, and the caller's modal is up. */
async function connectCall(alice: TestAgent, bob: TestAgent, kind: 'audio' | 'video') {
  const callButton = alice['page'].locator(
    kind === 'video' ? SELECTORS.videoCallButton : SELECTORS.callButton
  );
  await expect(callButton).toBeVisible({ timeout: 15000 });
  await callButton.click();

  const incoming = bob['page'].locator(SELECTORS.incomingCall);
  await expect(incoming).toBeVisible({ timeout: 20000 });
  await incoming.locator('button:has-text("Accept")').click();

  const modal = alice['page'].locator('[data-testid="call-modal"]');
  await expect(modal).toBeVisible({ timeout: 15000 });
  return { modal, incoming };
}

// Firefox can report zero totalVideoFrames for a live MediaStream.
// A compositor callback directly confirms presentation of a decoded frame.
async function decodedFrames(page: any, testId: string): Promise<number> {
  return page.locator(`[data-testid="${testId}"]`).evaluate((el: HTMLVideoElement) => {
    if (typeof el.requestVideoFrameCallback !== 'function') {
      return el.getVideoPlaybackQuality?.().totalVideoFrames ||
        (el as HTMLVideoElement & { webkitDecodedFrameCount?: number }).webkitDecodedFrameCount || 0;
    }
    return new Promise<number>(resolve => {
      const id = el.requestVideoFrameCallback((_, metadata) => {
        clearTimeout(timer);
        resolve(metadata.presentedFrames);
      });
      const timer = setTimeout(() => {
        el.cancelVideoFrameCallback(id);
        resolve(0);
      }, 1500);
    });
  });
}

/** The live state of the first track of the stream feeding an element. */
async function trackState(page: any, testId: string): Promise<string> {
  return page.locator(`[data-testid="${testId}"]`).evaluate((el: any) => {
    const stream = el.srcObject as MediaStream | null;
    const tracks = stream ? stream.getTracks() : [];
    return tracks.length ? tracks[0].readyState : 'none';
  });
}

test.describe('WebRTC call media', () => {
  test.setTimeout(180000);

  test('three group members receive each other and see a participant leave', async ({ browser }) => {
    const agents = await createTestAgents(browser, 3, ['alice', 'bob', 'charlie'], {
      permissions: ['camera', 'microphone'],
    });
    try {
      const [alice, bob, charlie] = agents;
      await signIn(alice, bob);
      await charlie.navigateToApp();
      await charlie.login('charlie');
      await charlie.waitForWebSocketConnection();
      const title = 'Video room ' + Date.now();
      await alice.createGroup(title, ['Bob Vance', 'Charlie Smith']);
      await bob.selectGroup(title);
      await charlie.selectGroup(title);
      for (const agent of agents) await agent['page'].getByTitle('Join group video room').click();
      for (const agent of agents) {
        const videos = agent['page'].getByRole('dialog', { name: 'Group video room' }).locator('video');
        await expect.poll(() => videos.evaluateAll(els => els.filter(e =>
          (e as HTMLVideoElement).videoWidth > 0).length), { timeout: 30000 }).toBe(3);
      }
      await charlie['page'].getByRole('button', { name: 'Leave room' }).click();
      await expect(alice['page'].getByText('Group video · 2/8')).toBeVisible();
    } finally {
      await Promise.all(agents.map(agent => agent.close()));
    }
  });

  test('a connected video call carries decoded frames and live audio on both sides', async ({
    browser,
  }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob'], {
      permissions: ['camera', 'microphone'],
    });
    const [alice, bob] = agents;

    try {
      await signIn(alice, bob);
      const { modal } = await connectCall(alice, bob, 'video');

      // The peer connection really connected - the status is only reached
      // when the browser reports a connected peer connection.
      await expect(modal.getByText(/Connected \(\d+:\d{2}\)/)).toBeVisible({ timeout: 60000 });

      // The caller's remote video has real dimensions and a live decoder.
      const remoteVideo = alice['page'].locator('[data-testid="call-remote-video"]');
      await expect
        .poll(async () => remoteVideo.evaluate((el: any) => el.videoWidth), { timeout: 60000 })
        .toBeGreaterThan(0);
      await expect
        .poll(async () => remoteVideo.evaluate((el: any) => el.readyState), { timeout: 60000 })
        .toBeGreaterThanOrEqual(2);

      // Frames were DECODED, not merely received.
      await expect.poll(async () => decodedFrames(alice['page'], 'call-remote-video'), {
        timeout: 60000,
      }).toBeGreaterThan(0);

      // The callee sees the caller too - a one-sided video is the same bug.
      const bobRemote = bob['page'].locator('[data-testid="call-remote-video"]');
      await expect
        .poll(async () => bobRemote.evaluate((el: any) => el.videoWidth), { timeout: 60000 })
        .toBeGreaterThan(0);
      await expect.poll(async () => decodedFrames(bob['page'], 'call-remote-video'), {
        timeout: 60000,
      }).toBeGreaterThan(0);

      // The local preview is the camera, not a black placeholder.
      const localVideo = alice['page'].locator('[data-testid="call-local-video"]');
      await expect
        .poll(async () => localVideo.evaluate((el: any) => el.videoWidth), { timeout: 30000 })
        .toBeGreaterThan(0);

      // Decoding alone doesn't prove the layout allocated space for the video.
      for (const video of [localVideo, remoteVideo, bobRemote]) {
        await expect(video).toBeVisible();
        await expect(video).toBeInViewport();
      }

      // The remote audio track is live and the element really plays it.
      const remoteAudio = alice['page'].locator('[data-testid="call-remote-audio"]');
      await expect
        .poll(async () => trackState(alice['page'], 'call-remote-audio'), { timeout: 60000 })
        .toBe('live');
      await expect
        .poll(async () => remoteAudio.evaluate((el: any) => el.currentTime), { timeout: 60000 })
        .toBeGreaterThan(0);

      // Both devices worked, so nothing was substituted and the UI must not
      // claim a degraded call.
      await expect(alice['page'].locator('[data-testid="call-media-notice"]')).toHaveCount(0);
      await expect(bob['page'].locator('[data-testid="call-media-notice"]')).toHaveCount(0);
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('a camera that cannot be opened is announced and the microphone still works', async ({
    browser,
  }) => {
    // Only the microphone is granted: the camera request is refused by the
    // browser, which is what a busy webcam or a revoked permission does.
    const agents = await createTestAgents(browser, 2, ['alice', 'bob'], {
      permissions: ['microphone'],
    });
    const [alice, bob] = agents;

    try {
      await signIn(alice, bob);
      const { modal } = await connectCall(alice, bob, 'video');

      // The caller is told that the camera is gone instead of showing a black
      // rectangle with no explanation.
      const notice = alice['page'].locator('[data-testid="call-media-notice"]');
      await expect(notice).toBeVisible({ timeout: 60000 });
      await expect(notice).toContainText('Camera unavailable');

      // The call still connects, and the peer's audio track is the real
      // microphone - the old code replaced it with a test tone.
      await expect(modal.getByText(/Connected \(\d+:\d{2}\)/)).toBeVisible({ timeout: 60000 });

      await expect
        .poll(async () => trackState(bob['page'], 'call-remote-audio'), { timeout: 60000 })
        .toBe('live');

      // The callee's own camera was refused too, so the callee is told the
      // same thing - the notice is not a one-sided secret.
      await expect(bob['page'].locator('[data-testid="call-media-notice"]')).toBeVisible({
        timeout: 60000,
      });
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });

  test('the relay notice tells the truth about what the server serves', async ({ browser }) => {
    const agents = await createTestAgents(browser, 2, ['alice', 'bob'], {
      permissions: ['microphone'],
    });
    const [alice, bob] = agents;

    try {
      await signIn(alice, bob);
      await connectCall(alice, bob, 'audio');

      // What the server actually hands out. The client only uses a relay when
      // the server sends BOTH a `turn:` URL and the credentials for it.
      const server = await alice['page'].evaluate(async () => {
        const token = localStorage.getItem('auth_token');
        const res = await fetch('/api/turn-credentials', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return { status: res.status, relayUsable: false, urls: [] as string[] };
        const body = await res.json();
        const urls: string[] = Array.isArray(body.urls) ? body.urls : [];
        const relayUrls = urls.filter((u: string) => /^turns?:/i.test(String(u).trim()));
        return {
          status: res.status,
          urls,
          relayUsable: relayUrls.length > 0 && !!body.username && !!body.credential,
        };
      });

      expect(server.status).toBe(200);

      const notice = alice['page'].locator('[data-testid="call-relay-notice"]');
      if (server.relayUsable) {
        // The server offers a usable relay - the UI must not claim otherwise.
        await expect(notice).toHaveCount(0);
      } else {
        // No usable relay - the user is told, instead of watching a call die
        // on a restrictive network with no explanation.
        await expect(notice).toBeVisible({ timeout: 60000 });
        await expect(notice).toContainText('TURN relay');
      }
    } finally {
      for (const agent of agents) {
        await agent.close();
      }
    }
  });
});
