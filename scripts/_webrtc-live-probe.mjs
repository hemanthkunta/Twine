// TEMPORARY live probe — deleted after the run.
// Drives a real video call against the live Azure deployment and reports the
// actual WebRTC state: ICE candidates, connection state and RTP byte counters.
import { chromium } from '@playwright/test';

const BASE = process.env.PROBE_BASE_URL || 'https://twine-app.azurewebsites.net';

function instrument() {
  const probe = {
    pcs: [],
    gum: [],
    console: [],
  };
  window.__probe = probe;

  const NativePC = window.RTCPeerConnection;
  window.RTCPeerConnection = function (cfg) {
    const pc = new NativePC(cfg);
    const rec = {
      iceServers: JSON.parse(JSON.stringify((cfg && cfg.iceServers) || [])),
      candidates: [],
      states: [],
      errors: [],
    };
    probe.pcs.push(rec);
    window.__probePcInstances = window.__probePcInstances || [];
    window.__probePcInstances.push(pc);

    pc.addEventListener('icecandidate', (e) => {
      if (e.candidate) {
        rec.candidates.push({
          type: e.candidate.type,
          protocol: e.candidate.protocol,
          address: e.candidate.address,
          port: e.candidate.port,
        });
      } else {
        rec.candidates.push({ end: true });
      }
    });
    pc.addEventListener('icecandidateerror', (e) => {
      rec.errors.push({ code: e.errorCode, text: e.errorText, url: e.url });
    });
    const snapshot = (why) => {
      rec.states.push({
        why,
        ice: pc.iceConnectionState,
        conn: pc.connectionState,
        sig: pc.signalingState,
      });
    };
    pc.addEventListener('iceconnectionstatechange', () => snapshot('iceconnectionstatechange'));
    pc.addEventListener('connectionstatechange', () => snapshot('connectionstatechange'));
    pc.addEventListener('signalingstatechange', () => snapshot('signalingstatechange'));
    return pc;
  };
  window.RTCPeerConnection.prototype = NativePC.prototype;

  try {
    const md = navigator.mediaDevices;
    const nativeGum = md.getUserMedia.bind(md);
    md.getUserMedia = async (constraints) => {
      try {
        const stream = await nativeGum(constraints);
        probe.gum.push({
          constraints,
          ok: true,
          tracks: stream.getTracks().map((t) => ({ kind: t.kind, label: t.label, state: t.readyState })),
        });
        return stream;
      } catch (err) {
        probe.gum.push({ constraints, ok: false, error: `${err.name}: ${err.message}` });
        throw err;
      }
    };
  } catch (e) {
    probe.gum.push({ fatal: String(e) });
  }
}

async function summarizeStats(page) {
  return page.evaluate(async () => {
    const out = [];
    const pcs = window.__probePcInstances || [];
    for (const pc of pcs) {
      const entry = {
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        signalingState: pc.signalingState,
        inbound: [],
        outbound: [],
        pairs: [],
        localCandidates: [],
        remoteCandidates: [],
      };
      try {
        const report = await pc.getStats();
        report.forEach((r) => {
          if (r.type === 'inbound-rtp') {
            entry.inbound.push({
              kind: r.kind,
              packets: r.packetsReceived,
              bytes: r.bytesReceived,
              framesDecoded: r.framesDecoded,
              framesDropped: r.framesDropped,
              jitter: r.jitter,
              audioLevel: r.audioLevel,
            });
          } else if (r.type === 'outbound-rtp') {
            entry.outbound.push({
              kind: r.kind,
              packets: r.packetsSent,
              bytes: r.bytesSent,
              framesEncoded: r.framesEncoded,
            });
          } else if (r.type === 'candidate-pair' && (r.nominated || r.selected || r.state === 'succeeded')) {
            entry.pairs.push({ state: r.state, nominated: r.nominated, bytesSent: r.bytesSent, bytesReceived: r.bytesReceived });
          } else if (r.type === 'local-candidate') {
            entry.localCandidates.push({ type: r.candidateType, protocol: r.protocol, address: r.address });
          } else if (r.type === 'remote-candidate') {
            entry.remoteCandidates.push({ type: r.candidateType, protocol: r.protocol, address: r.address });
          }
        });
      } catch (e) {
        entry.statsError = String(e);
      }
      out.push(entry);
    }
    return out;
  });
}

async function mediaState(page) {
  return page.evaluate(() => {
    const videos = Array.from(document.querySelectorAll('video')).map((v) => ({
      testid: v.getAttribute('data-testid'),
      cls: v.className,
      hasSrcObject: !!v.srcObject,
      tracks: v.srcObject ? v.srcObject.getTracks().map((t) => ({ kind: t.kind, state: t.readyState, muted: t.muted, enabled: t.enabled })) : [],
      paused: v.paused,
      muted: v.muted,
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
      readyState: v.readyState,
      currentTime: v.currentTime,
    }));
    const audios = Array.from(document.querySelectorAll('audio')).map((a) => ({
      hasSrcObject: !!a.srcObject,
      tracks: a.srcObject ? a.srcObject.getTracks().map((t) => ({ kind: t.kind, state: t.readyState, muted: t.muted })) : [],
      paused: a.paused,
      muted: a.muted,
      readyState: a.readyState,
      currentTime: a.currentTime,
    }));
    const callModal = document.querySelector('[data-testid="call-modal"]');
    return {
      videos,
      audios,
      callModalText: callModal ? callModal.innerText.slice(0, 400) : null,
    };
  });
}

async function login(page, username) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('input[placeholder="Username (e.g. alice or bob)"]').waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('input[placeholder="Username (e.g. alice or bob)"]').fill(username);
  await page.locator('input[placeholder="Password"]').fill('password123');
  await page.locator('button[type="submit"]:has-text("Sign In")').click();
  await page.waitForFunction(
    () => !!document.querySelector('aside') || !!document.querySelector('textarea[placeholder^="Write a message"]'),
    undefined,
    { timeout: 45000 }
  );
  await page.waitForFunction(() => document.documentElement.dataset.wsReady === 'true', undefined, { timeout: 45000 });
}

const browser = await chromium.launch({
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

const report = { base: BASE, users: {} };

async function makeUser(username) {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  await page.addInitScript(instrument);
  const logs = [];
  page.on('console', (m) => {
    const t = m.text();
    if (/WebRTC|CRITICAL|ice|ICE|camera|Camera|mic|Mic|media|Media/i.test(t)) logs.push(`[${m.type()}] ${t}`);
  });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await login(page, username);
  return { context, page, logs };
}

try {
  const alice = await makeUser('alice');
  const bob = await makeUser('bob');
  report.logs = { alice: alice.logs, bob: bob.logs };

  // Open the direct chat
  await alice.page.getByText('Bob Vance', { exact: true }).first().click();
  await alice.page.waitForSelector('textarea[placeholder^="Write a message"]', { timeout: 20000 });

  // Start a VIDEO call
  await alice.page.locator('button[title="Video Call (WebRTC)"]').click();
  await alice.page.waitForSelector('[data-testid="call-modal"]', { timeout: 20000 });
  await bob.page.waitForSelector('div.fixed.inset-0:has-text("Incoming")', { timeout: 30000 });
  await bob.page.locator('button[title="Accept Call"]').click();
  await bob.page.waitForSelector('[data-testid="call-modal"]', { timeout: 20000 });

  // Let ICE settle and media flow
  await alice.page.waitForTimeout(20000);

  report.users.alice = {
    probe: await alice.page.evaluate(() => ({
      pcs: (window.__probe?.pcs || []).map((p) => ({ iceServers: p.iceServers, candidates: p.candidates, states: p.states, errors: p.errors })),
      gum: window.__probe?.gum || [],
    })),
    stats: await summarizeStats(alice.page),
    media: await mediaState(alice.page),
    logs: alice.logs,
  };
  report.users.bob = {
    probe: await bob.page.evaluate(() => ({
      pcs: (window.__probe?.pcs || []).map((p) => ({ iceServers: p.iceServers, candidates: p.candidates, states: p.states, errors: p.errors })),
      gum: window.__probe?.gum || [],
    })),
    stats: await summarizeStats(bob.page),
    media: await mediaState(bob.page),
    logs: bob.logs,
  };

  await alice.context.close();
  await bob.context.close();
} catch (err) {
  report.error = String(err);
  report.logs = report.logs || {};
} finally {
  await browser.close();
}

console.log(JSON.stringify(report, null, 2));
