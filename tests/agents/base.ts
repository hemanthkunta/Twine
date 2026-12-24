import { networkInterfaces } from 'node:os';
import { captureBrowsers, resolveLocalPeer, webkitCapture } from './webkit-capture';
import { expect, Page, BrowserContext } from '@playwright/test';
import fs from 'node:fs';

export const BASE_URL = process.env.PW_BASE_URL || 'http://localhost:3000';
export const API_URL = process.env.PW_API_URL || 'http://localhost:4000';

export const SELECTORS = {
  authModal: 'dialog[aria-label="Twine sign in"]',
  usernameInput: '#auth-identifier',
  passwordInput: '#auth-password',
  signInButton: 'button[type="submit"]:has-text("Sign In")',
  composer: 'textarea[aria-label="Write a message"], textarea[placeholder="Write a message... (type @ai to query bot)"]',
  sendButton: 'button[title="Send Message (Enter)"]',
  newGroupButton: 'button[title="New Group / Channel"]',
  newChatButton: 'button[title="New Direct Message"]',
  chatList: 'aside',
  messageBubble: '.msg-bubble',
  messageBubbleOut: '.msg-bubble-out',
  /**
   * The rendered body of a message, without the bubble chrome around it
   * (reply button, timestamp, status ticks).
   */
  messageText: '[data-testid="message-text"]',
  /**
   * The typing indicator itself.
   *
   * This used to be `header >> text=typing`, which matched **any** text in
   * the header containing "typing" — including the group's own name. The
   * group-typing check was therefore green without a typing indicator ever
   * appearing: the group was called "Typing Group …" and that title matched.
   * The browser now shows a real typing indicator for a group (it used to
   * show one for a direct chat only), and the locator points at it.
   */
  typingIndicator: 'header >> [data-testid="typing-indicator"]',
  onlineBadge: 'header >> text=online',
  lastSeenBadge: 'header >> text=/last seen/',
  statusTicks: 'span[title="Sent"], span[title="Delivered"], span[title="Read"]',
  callButton: 'button[title="Voice Call (WebRTC)"]',
  videoCallButton: 'button[title="Video Call (WebRTC)"]',
  callModal: 'div.fixed.inset-0:has-text("Call")',
  incomingCall: 'div.fixed.inset-0:has-text("Incoming")',
  acceptCallButton: 'button[title="Accept Call"]',
  declineCallButton: 'button[title="Decline Call"]',
  endCallButton: 'button[title="End Call"]',
  muteButton: 'button[title*="microphone"]',
  videoToggleButton: 'button[title*="camera"]',
  startChatButton: 'button:has-text("Start 1:1 Chat")',
  welcomeHeading: 'text=Welcome to Twine',
  searchUsersInput: 'input[placeholder="Search by name, @username or phone..."]',
  searchChatsInput: 'input[placeholder="Search chats, groups, channels..."]',
};

export const DEMO_USERS = [
  { username: 'alice', password: 'password123', displayName: 'Alice Walker' },
  { username: 'bob', password: 'password123', displayName: 'Bob Vance' },
  { username: 'charlie', password: 'password123', displayName: 'Charlie Smith' },
  { username: 'diana', password: 'password123', displayName: 'Diana Prince' },
];

/**
 * Normalise a message body so it can be compared with the rendered bubble.
 *
 * The renderer turns every source line into its own block, so a line break
 * survives as a block boundary (`innerText` reports it as "\n"), and HTML
 * collapses runs of spaces and tabs into a single space. The `**` markers
 * around a bold run are stripped by the renderer as well, and an empty line
 * carries no content.
 *
 * Normalising both sides the same way keeps the comparison exact where it
 * matters — a bubble that swallowed several messages at once still differs
 * from the message that was sent — without depending on how the browser
 * happens to lay out whitespace.
 */
export function normalizeRenderedText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

export class TestAgent {
  protected page: Page;
  protected context: BrowserContext;
  protected name: string;
  /**
   * Texts of the last dialogs the app raised.
   *
   * The client reports send failures with `alert('❌ Message not sent: …')`.
   * Playwright dismisses dialogs automatically, so without this the reason for
   * a failed send is thrown away and the test only shows a bare timeout.
   */
  private dialogs: string[] = [];

  /**
   * Serialises the composer interactions of this agent.
   *
   * A page has exactly one composer, so two concurrent `sendMessage` calls on
   * the same agent interleave: one call's `fill()` can land between another
   * call's `fill()` and its `Enter`, and the second text is typed into a
   * composer that still holds the first one. The app then sends the two texts
   * concatenated as a single message and the first message is never sent at
   * all. The client is behaving correctly — the harness was racing it.
   *
   * Queueing the typing keeps every message a separate send while the storm
   * itself stays concurrent: the four agents still send at the same time.
   */
  private composerQueue: Promise<unknown> = Promise.resolve();

  /**
   * Recent browser-console output of this agent.
   *
   * The client reports the reason for a failed decrypt on the console
   * (`[E2EE] direct decrypt failed: …` carries the libsignal error name and
   * message). Without this the harness only shows a bare timeout, and the
   * cause of an E2EE failure is thrown away.
   */
  private consoleLogs: string[] = [];

  /**
   * Unhandled promise rejections of this agent.
   *
   * Playwright's `pageerror` event only fires for *uncaught exceptions*, not
   * for a rejected promise nobody awaits. The client runs its send path
   * fire-and-forget (`onSendMessage` is not awaited by the composer), so a
   * rejection inside it — a failed local-cache write, for instance — never
   * reaches the console as an error and the message is simply lost. Without
   * this the harness can only report "the bubble never appeared".
   */
  private rejections: string[] = [];

  /**
   * What the harness does with a `window.confirm` the app raises.
   *
   * `dismiss` is the default: an automated check must not confirm something
   * it did not mean to. A test that exercises the confirmation itself (the
   * member administration asks before it removes somebody) switches to
   * `accept` with `acceptDialogs()`.
   */
  private dialogMode: 'dismiss' | 'accept' = 'dismiss';

  constructor(page: Page, context: BrowserContext, name: string) {
    this.page = page;
    this.context = context;
    this.name = name;
    // The listener has to be installed before the first navigation.
    void this.page.addInitScript(() => {
        (window as any).__agentRejections = [] as string[];
        window.addEventListener('unhandledrejection', (event) => {
            const reason = (event as PromiseRejectionEvent).reason;
            const text = `${reason?.message ?? String(reason)}\n${reason?.stack ?? ''}`;
            (window as any).__agentRejections.push(text);
            console.error(`[unhandledrejection] ${text}`);
        });
    });
    this.page.on('dialog', async (dialog) => {
      this.dialogs.push(dialog.message());
      if (this.dialogs.length > 20) this.dialogs.shift();
      try {
        // The app asks before it does anything irreversible (removing a
        // member, handing over the ownership, clearing a history). The
        // default is to *dismiss* — an automated check must not confirm
        // something it did not mean to. A test that exercises the
        // confirmation itself calls `acceptDialogs()` first.
        if (this.dialogMode === 'accept') {
          await dialog.accept();
        } else {
          await dialog.dismiss();
        }
      } catch {
        // Already handled.
      }
    });
    this.page.on('console', (message) => {
      const text = `[${message.type()}] ${message.text()}`;
      this.consoleLogs.push(text);
      if (this.consoleLogs.length > 300) this.consoleLogs.shift();
    });
    this.page.on('pageerror', (error) => {
      const text = `[pageerror] ${error.message}`;
      this.consoleLogs.push(text);
      if (this.consoleLogs.length > 300) this.consoleLogs.shift();
    });
  }

  /**
   * The most recent console output of this agent.
   *
   * @param filter only keep lines that contain this substring (e.g. `[E2EE]`).
   */
  recentConsole(filter?: string): string[] {
    if (!filter) return [...this.consoleLogs];
    return this.consoleLogs.filter((line) => line.includes(filter));
  }

  /**
   * The unhandled promise rejections this agent's page saw.
   *
   * Read from the page itself: the listener is installed by an init script,
   * so it survives a reload and catches rejections from every document.
   */
  async unhandledRejections(): Promise<string[]> {
    return this.page
      .evaluate(() => ((window as any).__agentRejections ?? []) as string[])
      .catch(() => []);
  }

  /**
   * Close this agent's browser context, bounded by a deadline.
   *
   * `context.close()` is a CDP round trip. If the renderer is wedged — a page
   * stuck in a busy loop, or a browser that stopped answering — the close
   * waits forever, and because the suites run with a single worker that one
   * stalled context blocks the rest of the run (observed once as a 32-minute
   * stall inside a 90-second test). The close is therefore raced against a
   * deadline: on timeout the context is abandoned to the browser fixture's own
   * teardown and the caller learns that the browser stopped responding,
   * instead of the whole suite hanging.
   *
   * @param timeout deadline in milliseconds.
   * @returns `true` when the context closed cleanly.
   */
  async close(timeout = 10000): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeout);
    });
    try {
      const outcome = await Promise.race([
        this.context.close().then(() => 'closed' as const),
        deadline,
      ]);
      if (outcome === 'timeout') {
        console.warn(
          `[harness] ${this.name}: browser context did not close within ${timeout}ms — ` +
            'the browser stopped responding; the context was abandoned.'
        );
        return false;
      }
      return true;
    } catch {
      // Already closed.
      return true;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** The most recent dialog text, if any. */
  protected lastDialog(): string | undefined {
    return this.dialogs[this.dialogs.length - 1];
  }

  /**
   * Confirm the app's `window.confirm` dialogs instead of dismissing them.
   *
   * The harness dismisses them by default, so a test that has to *approve* an
   * action (the member administration asks before it removes somebody or
   * hands the ownership over) calls this first.
   */
  acceptDialogs() {
    this.dialogMode = 'accept';
  }

  /** Go back to dismissing the app's confirmation dialogs. */
  dismissDialogs() {
    this.dialogMode = 'dismiss';
  }

  /**
   * Run `fn` after every previously queued composer interaction has finished.
   *
   * A rejected predecessor must not cancel the next send, so the queue is
   * chained through a promise that swallows the failure.
   */
  private enqueueComposer<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.composerQueue.then(fn, fn);
    this.composerQueue = run.catch(() => undefined);
    return run;
  }

  async navigateToApp() {
    await this.page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  }

  async login(username: string, password: string = 'password123') {
    // The upgrade scenario signs in once using the previous release's form.
    const prior = new URL(this.page.url()).pathname === '/prior.html';
    const modal = this.page.locator(prior
      ? 'div.fixed.inset-0.z-50:has(input[placeholder="Username (e.g. alice or bob)"])'
      : SELECTORS.authModal);
    await modal.waitFor({ state: 'visible', timeout: 30000 });

    await modal.locator(prior ? 'input[placeholder="Username (e.g. alice or bob)"]' : SELECTORS.usernameInput).fill(username);
    await modal.locator(prior ? 'input[placeholder="Password"]' : SELECTORS.passwordInput).fill(password);
    await modal.locator(SELECTORS.signInButton).click();

    try {
      await this.page.waitForFunction(
        () => {
          const chatList = document.querySelector('aside');
          const welcome = Array.from(document.querySelectorAll('h3')).some((el) =>
            el.textContent?.includes('Welcome to Twine')
          );
          const composer = document.querySelector(
            'textarea[aria-label="Write a message"]'
          );
          return Boolean(chatList || welcome || composer);
        },
        undefined,
        { timeout: 45000 }
      );
    } catch (error) {
      const bodyText = (await this.page.locator('body').innerText().catch(() => ''))
        .replace(/\s+/g, ' ')
        .slice(0, 500);
      const authError = await this.page
        .locator('div:has-text("failed"), div:has-text("Invalid")')
        .first()
        .textContent({ timeout: 1000 })
        .catch(() => null);
      throw new Error(
        `Login for "${username}" did not reach the app shell. Auth error: ${authError || 'none'}. Body: ${bodyText}`
      );
    }

    await this.waitForWebSocketConnection();
  }

  /**
   * Wait until this client is actually addressable: WebSocket authenticated and
   * its pre-key bundle published to the directory.
   *
   * `auth:ack` alone is not enough — the server accepts frames seconds before
   * the bundle lands, so a peer that sends in that window seals to the previous
   * session's key and the ciphertext is unreadable. The socket client sets
   * `document.documentElement.dataset.wsReady = 'true'` only after both steps.
   */
  async waitForWebSocketConnection(timeout = 45000) {
    await this.page.waitForFunction(
      () => document.documentElement.dataset.wsReady === 'true',
      undefined,
      { timeout }
    );
  }

  async ensureChatReady() {
    if (await this.page.locator(SELECTORS.composer).isVisible().catch(() => false)) return;
    const startButton = this.page.locator(SELECTORS.startChatButton);
    if (await startButton.isVisible().catch(() => false)) {
      await startButton.click();
      await this.page.locator(SELECTORS.searchUsersInput).waitFor({ state: 'visible', timeout: 15000 });
      await this.page.locator(SELECTORS.searchUsersInput).fill('');
      await this.page.getByText(DEMO_USERS[1].displayName, { exact: true }).first().click();
    }
    await this.page.waitForSelector(SELECTORS.composer, { timeout: 15000 });
  }

  async sendMessage(text: string) {
    // Typing is serialised per agent: the composer is a single shared input,
    // so concurrent fills race each other (see `composerQueue`).
    await this.enqueueComposer(async () => {
      const composer = this.page.locator(SELECTORS.composer);
      await composer.waitFor({ state: 'visible', timeout: 15000 });
      await composer.fill(text);
      await composer.press('Enter');
      await this.page.waitForFunction(
        (sel) => {
          const el = document.querySelector(sel);
          return !!el && (el as HTMLInputElement).value === '';
        },
        SELECTORS.composer,
        // Peer key publication can take 30 seconds. Still require the exact
        // outgoing bubble below, even when the input clears immediately.
        { timeout: 35000 }
      );
    });

    // The composer is cleared before the app seals and appends, so an aborted
    // send (e.g. sealing failed, or the client was rate-limited) still looks
    // "sent" to the caller and only surfaces much later as a remote timeout.
    // The bubble is the actual evidence that the send got past sealing.
    //
    // The bubble must carry this text and nothing else. A substring check
    // would happily accept a bubble that swallowed several messages at once —
    // which is exactly what a raced composer produces — and the lost message
    // would go unnoticed.
    try {
      await this.page.waitForFunction(
        ({ sel, expected }) => {
          const norm = (s: string) =>
            (s ?? '')
              .replace(/\r\n/g, '\n')
              .split('\n')
              .map((line) => line.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim())
              .filter((line) => line.length > 0)
              .join('\n');
          return Array.from(document.querySelectorAll(sel)).some(
            (el) => norm((el as HTMLElement).innerText) === expected
          );
        },
        {
          sel: `${SELECTORS.messageBubbleOut} ${SELECTORS.messageText}`,
          expected: normalizeRenderedText(text),
        },
        { timeout: 30000 }
      );
    } catch {
      const dialog = this.lastDialog();
      const rendered = await this.page
        .locator(`${SELECTORS.messageBubbleOut} ${SELECTORS.messageText}`)
        .evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText))
        .catch(() => [] as string[]);
      // The client logs why a seal failed (`[E2EE] Signal sealing failed: …`).
      // Without it the report only says "Failed to encrypt message", which
      // names the symptom but not the device or the libsignal error behind it.
      const e2eeLogs = this.recentConsole('[E2EE]').slice(-15);
      // The recent console output as a whole: a send can also die in the
      // moderation check, the local-cache write or the WebSocket handshake,
      // and those do not carry the `[E2EE]` marker.
      const recentLogs = this.recentConsole()
        .filter((line) => !line.includes('[vite]') && !line.includes('React DevTools'))
        .slice(-20);
      // A rejected promise inside the fire-and-forget send path never reaches
      // `pageerror`, so it is read from the page directly.
      const rejections = (await this.unhandledRejections()).slice(-5);
      throw new Error(
        `sendMessage("${text}") never produced its own message bubble` +
          (dialog ? ` — the app reported: ${dialog}` : '') +
          (rendered.length
            ? ` — outgoing message bodies: ${JSON.stringify(rendered.slice(-5))}`
            : '') +
          (e2eeLogs.length
            ? ` — client console ([E2EE] lines):\n${e2eeLogs.join('\n')}`
            : '') +
          (rejections.length
            ? ` — unhandled promise rejections:\n${rejections.join('\n---\n')}`
            : '') +
          (recentLogs.length
            ? ` — recent client console:\n${recentLogs.join('\n')}`
            : '')
      );
    }
  }

  /**
   * Wait until the conversation pane shows the expected conversation.
   *
   * The composer alone is not a readiness signal: it is already on screen
   * for the chat that was open before, and the click that switches the chat
   * only re-renders afterwards. A send that fires in that window lands in a
   * pane that is still loading the previous conversation — the message goes
   * to the wrong chat, or into one whose key material is not ready yet. The
   * header carries the name of the chat that is actually open, so it is the
   * signal that says "this conversation is the one you asked for".
   */
  async waitForConversationHeader(name: string, timeout = 15000) {
    await this.page.waitForFunction(
      (expected) => {
        const header = document.querySelector('header h2');
        return header?.textContent?.trim() === expected;
      },
      name,
      { timeout }
    );
  }

  async selectChat(contactName: string) {
    const chatList = this.page.locator(SELECTORS.chatList);
    const existingChat = chatList
      .locator('div.cursor-pointer')
      .getByText(contactName, { exact: true })
      .first();

    // The list re-renders after navigation; give the row a moment to appear
    // instead of deciding "not there" on a single synchronous check.
    try {
      await existingChat.waitFor({ state: 'visible', timeout: 8000 });
      await existingChat.click({ timeout: 15000 });
      await this.page.waitForSelector(SELECTORS.composer, { timeout: 15000 });
    } catch {
      await this.startDirectChat(contactName);
      return;
    }
    await this.waitForConversationHeader(contactName);
  }

  async selectGroup(groupName: string) {
    const group = this.page
      .locator(SELECTORS.chatList)
      .locator('div.cursor-pointer')
      .getByText(groupName, { exact: true })
      .first();
    await group.waitFor({ state: 'visible', timeout: 25000 });
    await group.click({ timeout: 15000 });
    await this.page.waitForSelector(SELECTORS.composer, { timeout: 15000 });
    await this.waitForConversationHeader(groupName);
  }

  async startDirectChat(displayName: string) {
    await this.page.click(SELECTORS.newChatButton, { timeout: 15000 });
    // Scope the picker: a page-wide text match can hit the chat list or the
    // header instead of the modal row and leave the modal open.
    const modal = this.page
      .locator('div.fixed.inset-0.z-50')
      .filter({ hasText: 'Start New Conversation' })
      .first();
    const search = modal.locator(SELECTORS.searchUsersInput);
    await search.waitFor({ state: 'visible', timeout: 15000 });
    await search.fill(displayName);
    await modal.locator('button').filter({ hasText: displayName }).first().click({ timeout: 15000 });
    await this.page.waitForSelector(SELECTORS.composer, { timeout: 15000 });
    await this.waitForConversationHeader(displayName);
  }

  async waitForMessage(text: string, timeout = 20000) {
    // The message body is compared exactly (after the same normalisation the
    // renderer applies) rather than by substring: a substring match would
    // accept a bubble that carries several messages at once, which hides a
    // lost message instead of reporting it.
    try {
      await this.page.waitForFunction(
        ({ sel, expected }) => {
          const norm = (s: string) =>
            (s ?? '')
              .replace(/\r\n/g, '\n')
              .split('\n')
              .map((line) => line.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim())
              .filter((line) => line.length > 0)
              .join('\n');
          return Array.from(document.querySelectorAll(sel)).some(
            (el) => norm((el as HTMLElement).innerText) === expected
          );
        },
        {
          sel: `${SELECTORS.messageBubble} ${SELECTORS.messageText}`,
          expected: normalizeRenderedText(text),
        },
        { timeout }
      );
    } catch (err: any) {
      // Attach the client-side console output: for an E2EE failure it carries
      // the libsignal error, and without it the failure is only a timeout.
      const relevant = this.recentConsole('[E2EE]');
      const tail = relevant.length > 0 ? relevant.slice(-20).join('\n') : '(no [E2EE] console output)';
      throw new Error(
        `waitForMessage("${text}") timed out after ${timeout}ms.\n` +
        `Client console ([E2EE] lines):\n${tail}\n` +
        `Original error: ${err?.message ?? String(err)}`
      );
    }
  }

  async createGroup(groupName: string, members: string[]) {
    await this.page.click(SELECTORS.newGroupButton, { timeout: 15000 });
    const modal = this.page.locator('div.fixed.inset-0:has-text("Create")');
    await modal.waitFor({ state: 'visible', timeout: 15000 });
    await modal.locator('input[type="text"]').first().fill(groupName);

    for (const member of members) {
      await modal.getByText(member, { exact: true }).first().click({ timeout: 10000 });
    }

    await modal.locator('button[type="submit"]').click();

    // CreateGroupModal catches its own errors and only paints them inline, so a
    // rejected create (e.g. HTTP 429) leaves the modal open and returns here as
    // if it had worked. Surface that immediately instead of letting the failure
    // appear much later as a "the other session never saw the group" timeout.
    try {
      await modal.waitFor({ state: 'hidden', timeout: 20000 });
    } catch {
      const inlineError = await modal
        .locator('.text-red-300')
        .first()
        .innerText()
        .catch(() => '');
      throw new Error(
        `createGroup("${groupName}") failed: the modal never closed${
          inlineError ? ` (error shown: ${inlineError.trim()})` : ''
        }`
      );
    }

    await this.page.waitForSelector(SELECTORS.composer, { timeout: 20000 });
  }

  async takeScreenshot(name: string) {
    fs.mkdirSync('test-results/screenshots', { recursive: true });
    await this.page.screenshot({ path: `test-results/screenshots/${this.name}-${name}.png`, fullPage: true });
  }

  getName() {
    return this.name;
  }

  // E2EE Helper Methods
  /**
   * Wait for E2EE key exchange to complete with a peer user.
   * This polls the E2EE status in the chat header until the shield icon appears.
   */
  async waitForKeyExchange(peerDisplayName: string, timeout = 30000): Promise<void> {
    await this.page.waitForFunction(
      (name: string) => {
        const header = document.querySelector('header');
        if (!header) return false;
        const shield = header.querySelector('span:has-text("E2EE"), svg.lucide-shield-check');
        return !!shield;
      },
      peerDisplayName,
      { timeout }
    );
  }

  /**
   * Enable E2EE with a peer user by ensuring both users have published identity keys
   * and initiating the X3DH handshake. In this app, E2EE is automatic once both
   * users have published keys, so this mainly verifies the keys are published.
   */
  async enableE2EEWith(peerDisplayName: string): Promise<void> {
    // Navigate to chat with peer if not already there
    await this.selectChat(peerDisplayName);

    // Wait for E2EE to be established (shield icon in header)
    await this.waitForKeyExchange(peerDisplayName);
  }

  /**
   * Send an encrypted message to the current chat.
   * This is the same as sendMessage since E2EE is transparent to the user.
   */
  async sendEncryptedMessage(text: string): Promise<void> {
    return this.sendMessage(text);
  }

  /**
   * Verify that an encrypted message shows delivery/read receipts.
   * Checks for the status ticks in the message bubble.
   */
  async verifyEncryptedReceipt(messageText: string, expectedStatus: 'sent' | 'delivered' | 'read' = 'delivered', timeout = 20000): Promise<void> {
    const statusMap = {
      sent: 'span[title="Sent"]',
      delivered: 'span[title="Delivered"]',
      read: 'span[title="Read"]'
    };

    const messageBubble = this.page.locator(`${SELECTORS.messageBubble}:has-text("${messageText}")`).first();
    await messageBubble.waitFor({ state: 'visible', timeout });

    // Wait for the expected receipt status
    await expect(messageBubble.locator(statusMap[expectedStatus])).toBeVisible({ timeout });
  }

  /**
   * Open the Safety Number verification modal for the current chat.
   */
  async openSafetyNumberVerification(): Promise<void> {
    await this.page.click('header >> button[title="Verify Safety Number & QR Code"]');
    await this.page.waitForSelector('text=Safety Number', { state: 'visible', timeout: 10000 });
  }

  /**
   * Get the displayed safety number from the verification modal.
   */
  async getSafetyNumber(): Promise<string> {
    const safetyNumberElement = this.page.locator('text=/[0-9]{5}/').first();
    await safetyNumberElement.waitFor({ state: 'visible', timeout: 5000 });
    return await safetyNumberElement.textContent() || '';
  }

  /**
   * Close the Safety Number verification modal.
   */
  async closeSafetyNumberVerification(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await this.page.waitForSelector('text=Safety Number', { state: 'hidden', timeout: 5000 });
  }

  /**
   * Check if the current chat shows E2EE indicator (shield icon).
   */
  async isE2EEEnabled(): Promise<boolean> {
    const shield = this.page.locator('header >> text=E2EE');
    return await shield.isVisible().catch(() => false);
  }

  /**
   * Create a group chat with E2EE enabled (default for groups).
   */
  async createE2EEGroup(groupName: string, members: string[]): Promise<void> {
    return this.createGroup(groupName, members);
  }
}

export class MultiAgentTestRunner {
  private agents: TestAgent[] = [];

  addAgent(agent: TestAgent) {
    this.agents.push(agent);
  }

  getAgents() {
    return this.agents;
  }

  async runAll(fn: (agent: TestAgent) => Promise<void>) {
    await Promise.all(this.agents.map((agent) => fn(agent)));
  }

  async runSequential(fn: (agent: TestAgent, index: number) => Promise<void>) {
    for (let i = 0; i < this.agents.length; i++) {
      await fn(this.agents[i], i);
    }
  }
}

export async function signInPeers(alice: TestAgent, bob: TestAgent) {
  const connect = async (agent: TestAgent, username: string) => {
    await agent.navigateToApp();
    await agent.login(username);
    await agent.waitForWebSocketConnection();
  };
  await Promise.all([connect(alice, 'alice'), connect(bob, 'bob')]);
}

export async function createTestAgents(
  browser: any,
  count: number,
  names: string[],
  options?: { permissions?: string[]; serviceWorkers?: 'block' | 'allow' }
): Promise<TestAgent[]> {
  const agents: TestAgent[] = [];
  for (let i = 0; i < count; i++) {
    const chromium = browser.browserType().name() === 'chromium';
    // Keep multiple software-rendered WebKit peers within a laptop's GPU budget.
    const context = await browser.newContext(chromium ? options : {
      serviceWorkers: options?.serviceWorkers,
      ...((captureBrowsers.has(browser) || (count >= 3 && browser.browserType().name() === 'webkit')) && {
        viewport: { width: 1024, height: 720 },
        deviceScaleFactor: 1,
        reducedMotion: 'reduce' as const,
      }),
    });
    // Firefox fake capture grants both devices. Reproduce the microphone-only
    // case by rejecting video requests while preserving the native audio path.
    if (captureBrowsers.has(browser)) {
      const address = process.env.PW_WEBKIT_LOCAL_IPV4;
      if (address) {
        const local = Object.values(networkInterfaces()).flat().some(n => n?.family === 'IPv4' && n.address === address);
        if (!local) throw new Error('PW_WEBKIT_LOCAL_IPV4 must belong to the local test host');
        await context.addInitScript(resolveLocalPeer, address);
      }
      await context.addInitScript(webkitCapture, !!options?.permissions && !options.permissions.includes('camera'));
    } else if (!chromium && options?.permissions?.includes('microphone') && !options.permissions.includes('camera')) {
      await context.addInitScript(() => {
        const devices = navigator.mediaDevices;
        if (!devices?.getUserMedia) return;
        const capture = devices.getUserMedia.bind(devices);
        devices.getUserMedia = (constraints?: MediaStreamConstraints) => constraints?.video
          ? Promise.reject(new DOMException('Camera denied', 'NotAllowedError'))
          : capture(constraints);
      });
    }
    const page = await context.newPage();
    agents.push(new TestAgent(page, context, names[i] || `agent-${i}`));
  }
  return agents;
}
