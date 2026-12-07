# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

## Tests

```bash
npm test          # jest-expo suite (793 checks) — no simulator, no device
npx tsc --noEmit # typecheck (includes __tests__/ and test/)
```

The suite uses the `jest-expo` preset that ships with SDK 57 (see the
"Unit testing with Jest" guide in the versioned Expo docs). `expo-secure-store`,
`expo-crypto`, `@react-native-async-storage/async-storage`, `expo-audio`,
`expo-file-system` and `expo-document-picker` are replaced by in-memory
stand-ins under `mobile/test/mocks/`; everything else — the Signal protocol, the
keystore semantics, the API client — is the real code.

**The suite is pinned to two Jest workers** (`mobile/jest.config.js` →
`maxWorkers: 2`). The component-render suites each render a full React tree;
with Jest's default (`cpus - 1` workers) they competed for the CPU, blew the
5-second per-test timeout and failed on *different* suites on *different* runs.
Two workers make the gate deterministic (793/793, ~70 s). No assertion and no
timeout was changed.

**The suite's discovery must not depend on where the checkout lives.**
`mobile/jest.config.js` matches `**/__tests__/**/*.test.ts?(x)` — a
location-independent glob. A `<rootDir>`-anchored pattern is expanded with
the root's own path, and a checkout under a dot-directory (say
`~/.local/share/opencode/worktree/…`) makes the expansion ask for a literal
backslash before the dot, so the pattern matches **nothing** and Jest reports
"No tests found". Keep the glob relative to the test files, not to the
checkout's path.

## On-device reality (verified 2026-11-28 on a vivo I2202, Expo Go SDK 57)

The app was run on a real phone over adb. The defects below were found there
and are fixed; keep them fixed.

- **`TextDecoder` must support `utf-16le`.** `curve25519-ts` evaluates
  `new TextDecoder('utf-16le')` at *module scope*, and Expo Go's winter
  runtime only knows `utf-8` → `RangeError: Unknown encoding: utf-16le` → the
  key publication fails silently. `src/services/textDecoderPolyfill.ts` adds
  the UTF-16 labels and delegates everything else; it must be installed
  **before** libsignal is loaded (the dynamic import in `src/services/crypto.ts`
  is the choke point).
- **The access token lives 15 minutes.** `src/services/api.ts` renews it
  (a `419` → one refresh → one retry, single-flight) and `src/services/ws.ts`
  asks for a valid token before every reconnect. Without this the phone goes
  silent after a quarter of an hour.
- **The server rotates the refresh token.** Every renewal hands out a *new*
  refresh token and revokes the one that was used, so the renewal has to be
  written back to the keystore (`api.onSessionRenewed` →
  `SessionService.save`). A client that keeps the old token in the keystore
  comes back to a session the server has already invalidated
  ("Invalid or revoked refresh token").
- **A network failure is not the end of the session.** Only a server
  *rejection* of the credentials ends it (`isSessionGoneError`); a dead
  network or a `5xx` keeps the session and the WebSocket keeps retrying.
  This holds on the **resume** path too: a launch that cannot reach the
  backend stays signed in — only a refused refresh token ends the session.
- **The reconnect backoff is in seconds.** The base delays are seconds
  (browser parity: `1000 * 1.5^attempts`, capped at 30 s). Returning the raw
  number reconnects every 1–30 *milliseconds* while the server is
  unreachable, and the counter must survive an automatic reconnect instead of
  falling back to the shortest delay. Keep the mobile schedule **identical**
  to `client/src/services/ws.ts` — the two clients share one backend and one
  network.
- **The backoff is reset only on `auth:ack`.** An open socket only means the
  TCP connection was accepted — the server can still refuse the handshake
  right afterwards (`4001 Unauthorized`). Resetting the counter in `onopen`
  restarted the delay at its shortest value on every refusal, so a refused
  handshake was retried about once a second, forever. The close code and the
  reason are logged (`[WS] closed: code=4001 reason=Unauthorized`), and the
  socket URL is derived from `EXPO_PUBLIC_API_BASE_URL` unless
  `EXPO_PUBLIC_WS_URL` is set explicitly (`src/services/endpoints.ts`).
  **Proven on the device** against a stand-in server that refuses every
  handshake: the gaps between the attempts grow 1.5 s → 2.2 s → 3.2 s → … →
  27 s instead of staying flat at ~1 s.
- **A sign-out cancels the pending reconnect.** A reconnect has to ask the
  session for a fresh token first, and that await takes time. If the user
  signs out in the meantime, the reconnect must not wake up later and open a
  socket nobody owns — a live, authenticated socket that no one can close.
  `src/services/ws.ts` carries a generation counter: `disconnect()` bumps it
  and a reconnect that comes back with a stale generation gives up (and does
  not report an expired session).
- **A renewal that finished after a sign-out is dropped.** The server
  **rotates** the refresh token, so a stale answer applied to a newer session
  is not cosmetic: it would put the previous account's credentials into the
  current one. `src/services/api.ts` carries a session epoch; `setSession()`
  and `clearSession()` bump it and a renewal drops its answer when it
  changed.
- **Only a credential rejection ends the session.** `isSessionGoneError`
  counts **401** (an invalid or revoked refresh token) and **419** (every
  authentication failure) — the two statuses the backend uses for a
  credential rejection. A 403 ("not a member of this chat", "device has been
  revoked"), a 404 or a 400 says nothing about the session and must not
  delete the stored refresh token.
- **A sign-out ends the session on the server too** (`api.logout()`), and it
  must not renew on the way out: a renewal rotates the refresh token and
  reports a renewed session while the user is leaving.
- **The session is persisted** in `expo-secure-store` under `session.v1`
  (`src/services/session.ts`) and resumed on launch.
- **An outage empties the chat list unless something refetches it.** The
  socket's connect handler reloads the list and the open conversation when it
  is a **reconnect** or when the list was **never loaded** (the launch
  happened during the outage), and it resolves the Signal device id the
  launch could not. The list is loaded **once at a time**, so the screen
  mount, the socket and a refresh cannot decrypt every preview three times.
- **A decrypted body is single-use.** The server only holds the ciphertext,
  so the body has to survive a restart: `src/services/offlineStorage.ts`
  keeps it in AsyncStorage, and it is written in the `persistPlaintext`
  callback — *before* the ratchet that spends the message key is committed.
  A placeholder never overwrites a body that is already known.
- **The chat-list preview is the message body** and is decrypted with
  `provisionGroupKeys: false` — group keys are the conversation pane's job,
  or every refresh would fire a member request per chat.
- **The message history is not reversed.** The server returns oldest → newest;
  `AppContext.loadMessages` must not reverse it again.
- **The phone gates the send path on what it can *seal*, not on the server's
  flag.** `E2EEService.canSeal(chat)` is the browser's rule
  (`client/src/services/e2ee.ts`): a direct chat with a peer and a group are
  encrypted, a saved-messages chat is not. The old gate read
  `chat.is_e2ee` — the database column — and the two clients disagreed: the
  seeded direct chat `chat_alice_bob_101` carries `is_e2ee = 0`, so the
  browser encrypted it and the phone sent it in the clear. The browser was
  intentionally left as it is; the phone was changed to match it
  (`mobile/__tests__/sendGate.test.tsx`).

## Feature parity (Phase 5, closed 2026-11-29)

The phone now uses the backend capabilities it used to ignore. The contracts
below are the ones that are easy to break:

- **Where the features live.** `ChatScreen.tsx` is the hub for everything that
  belongs to a conversation (search, members, chat settings, polls, schedule,
  the scheduled list, forward, threads, reactions, link previews, voice notes,
  block contact). `SettingsScreen.tsx` holds the account-wide ones (profile,
  two-factor, devices and sessions, blocked contacts). `AppContext.tsx` owns
  the state and the outbound actions (`sendMessage`, `sendMediaMessage`,
  `sendVoiceNote`, `reactToMessage`, `editMessage`, `deleteMessage`,
  `pinMessage`, `blockUser`, `unblockUser`) and the four inbound broadcasts.
  Each feature has its own service module under `mobile/src/services/`; the
  services use the public `ApiService.call<T>(method, path, body, allowRefresh)`
  seam, so a feature never talks to `fetch` itself.

- **Forwarding re-seals per destination.** The server rejects a missing or a
  reused payload (`backend/src/services/message.service.ts`), so the client
  decrypts the body locally and seals a **fresh** ciphertext for every
  destination. A placeholder body ("Open and decrypt this message before
  forwarding it.") and a destination that cannot receive an encrypted
  forward are refused.
- **Search is plaintext-only.** The server stores ciphertext, so FTS5 can only
  match plaintext chats (`searchMessages` excludes ciphertext rows). The UI
  says so instead of pretending.
- **A scheduled message is refused in an encrypted chat.** The backend stores
  a queued body in `scheduled_messages.content_text` in the clear and the
  sweep sends it unencrypted, so the phone refuses to schedule there. The
  flag it uses is `E2EEService.canSeal(chat)` — **not** `chat.is_e2ee`.
- **Editing is refused in an encrypted chat.** The `chat:edit_message` frame
  carries a **plaintext** body, so an edit inside a sealed chat would hand
  the body to the server and destroy the ciphertext the recipient still
  needs. The action menu takes an `allowEdit` flag and says why.
- **Blocking is symmetric.** The server refuses the delivery in both
  directions, the conversation is **not** deleted and the other side is **not**
  told. The phone hides the conversation, refuses a send to it ("you blocked
  this contact") and brings it back when the contact is unblocked.
- **The disappearing timer reaches the cache.** `messages.expires_at` is a
  SQLite UTC stamp written without a zone; `parseServerTimestamp` reads it
  the way the backend reads its own stamps. An expired message is dropped
  from the history and its body is no longer handed out by the offline cache.
- **Media is not encrypted.** Voice notes, photos and files travel in the
  clear, exactly as in the browser.
- **Calls need a custom dev build.** `react-native-webrtc` cannot run in
  Expo Go, so the phone shows an honest "not available in Expo Go" state
  (`services/calls.service.ts`) — never a fake call screen.

## Group member administration (the browser got it 2026-12-02)

The backend has always had the member routes; the phone's
`GroupMembersSheet.tsx` has always called them. The **browser** was the only
client that never did — it now does, and the rules are the server's
(`backend/src/services/chatAdmin.service.ts`), not a second set of client
rules.

- **The phone follows `chat:updated` now.** The server broadcasts
  `chat:updated` with the new member list after every administration action
  (`broadcastMembersUpdated`, `backend/src/http/routes.ts`). The browser
  applied it to the chat list's `member_count`
  (`client/src/hooks/useRealtimeSubscriptions.ts`); until 2026-12-03 the
  phone ignored the frame entirely, so a member list changed by *someone
  else* did not update the phone's chat list until the next fetch. The phone
  applies it now (`mobile/src/context/AppContext.tsx`): the member count and
  the disappearing timer (`chat:updated` carries both). The shared `Chat`
  type declares `disappearing_ttl_seconds` — the server sends it on every
  chat row and the browser's type already declared it.
- **The server has the last word.** The client refuses locally only what the
  server would refuse anyway (a member cannot promote themselves, cannot
  remove the owner, cannot remove themselves — leaving is its own action).
  Everything else is sent, and a refusal is shown with the server's own
  message.
- **A removed member is told.** The roster broadcast only reaches the members
  who are **still** in the chat — by the time it is sent, the removed member
  is off that list, so the frame never reached them and their chat list kept
  a conversation they could no longer open. The protocol now has the other
  half: `chat:removed` (`broadcastChatRemoved`), sent to the account that
  lost the chat, on every device it has open. The phone drops the
  conversation, its messages and its paging state; the browser does the same.
  Leaving sends the same frame with the reason `left`.

## Group and channel moderation (2026-12-03)

The backend could ban a member and let an owner or an admin remove somebody
else's message; the **phone knew about neither**. It now drives both, and the
rules are the server's (`backend/src/services/chatAdmin.service.ts`), not a
second set of client rules.

- **A ban is a removal with a consequence.** The row in the new `chat_bans`
  table is what keeps the person out when "add people" is tried again. The
  phone offers the ban from the member sheet (`ban-<userId>`), lists the
  banned people in the same sheet (`open-banned-members` → `unban-<userId>`),
  and lifting a ban does **not** add the person back — that is the separate
  "add people" action, and it works again once the ban is lifted.
- **The rules mirror the removal rules, plus four more.** Nobody may ban
  themselves; the owner cannot be banned; an admin may not ban another admin
  (only the owner may); and a person already banned is not banned twice. The
  client refuses locally only what the server would refuse anyway, and the
  server's refusal is shown verbatim.
- **The moderator's message removal reuses the existing frame.** The phone
  already sent `chat:delete_message` for its own messages; the server now
  admits the chat's `OWNER` or `ADMIN` for somebody else's. The phone's list
  is server-driven — a message disappears only on the `chat:message_deleted`
  frame — so a refusal leaves the message visible. That used to be silent; the
  app context now carries `state.wsError` and the chat screen shows a banner
  (`ws-error-banner`) with the server's reason.
- **The phone knows the viewer's role.** The server sends `viewer_role` on
  every chat-list row (`cm.role` from the joined viewer's `chat_members`
  row), so the sheet can decide what to offer without a second round trip
  per chat.
- **A banned account is told.** `chat:removed` with the reason `banned`
  reaches the account that lost the chat, so the phone drops the
  conversation, its messages and its paging state.

## Message history paging (2026-12-03)

The phone could only ever show the newest 50 messages of a conversation.
`GET /chats/:id/messages?limit=50` answered with the newest 50 and there was
no way to ask for the page *before* them, so a long conversation simply
ended there.

- **The cursor is the server's, and it is opaque.** The server hands out a
  cursor for the page before the one the client holds
  (`MessageService.getChatMessagesPage`) and answers
  `{ messages, has_more, next_cursor }`. The phone passes it back **verbatim**
  (`mobile/src/services/api.ts` → `getMessagePage`): the token encodes the
  server's real ordering key, `created_at` **and** the `rowid` tie-break —
  `messages.created_at` is `datetime('now')`, so it only has second
  resolution and a phone-built cursor would skip a burst of messages. A
  cursor that cannot be read is a **400**, not a silent fallback to the
  newest page.
- **The page is prepended, and the viewport is anchored across the prepend.**
  The older page belongs *above* the messages on screen. The FlatList's
  "scroll to the end on every content change" would have thrown the reader
  to the newest message — exactly the one they were reading a moment ago —
  so the scroll offset is recorded before the fetch and restored by the
  growth of the content (`mobile/src/screens/ChatScreen.tsx`).
- **Two affordances, one fetch.** The list loads the older page on
  `onStartReached` and offers a "Load older messages" button
  (`testID="load-older-messages"`). A ref guards the fetch, so two taps in
  the same tick ask for one page, not two.
- **The state is per chat.** `historyCursor`, `hasOlderMessages` and
  `loadingOlderMessages` live in the app state, keyed by chat id, and
  `REMOVE_CHAT` takes them with the conversation.

## Phone-code sign-in (2026-12-03)

The backend and the browser already had the OTP routes; the phone had **no
screen for them at all** — sign-in was password-only. The phone now signs in
with a phone number and a code.

- **The service is `src/services/otp.service.ts`.** `requestCode(identifier)`
  asks the server to send a code; `verifyCode(identifier, code)` hands the
  code in. Both calls are **unauthenticated** — they go through
  `ApiService.call<T>(method, path, body, allowRefresh)` with `allowRefresh`
  **false**, because a refresh would be meaningless before a session exists.
  (Before 2026-12-07 the parameter was named `phoneNumber`; it is now
  `identifier` — a number **or** an email address. See the next section.)
- **The answer is told apart into two kinds.** `OtpVerificationOutcome` is
  `{ kind: 'session' | 'challenge' }`. The backend may answer
  `POST /auth/verify-otp` with a **2FA challenge**
  (`{ requiresTwoFactor: true, challengeId, method }`) instead of a session —
  the phone must not hand a challenge to the session store.
- **A challenge is not a session, and a 2xx answer that carries neither is a
  failure.** `OTP_RESPONSE_INVALID` is raised; it is never treated as a
  successful sign-in. Only a real session reaches `adoptSession`, which hands
  it to the shell.
- **The screen has two modes.** `LoginScreen.tsx` offers Password and Phone
  code (`login-mode-password`, `login-mode-phone`); the phone-code mode asks
  for an identifier (a number **or** an address — see the next section), shows
  the code field (`otp-code-input`), and offers a resend once the server's
  cooldown has passed. A **2FA challenge opens the same
  `TwoFactorChallengeModal`** the password path uses — one sheet, two ways in.
- **The server's own words are shown.** `ApiService.request` throws an
  `ApiError` carrying `.status` and `.code`, so the phone can show the
  backend's refusal (e.g. `Invalid or expired OTP`) rather than a generic
  failure. The form is kept so the code can be typed again.
- **The development code is a hint, not a secret.** Outside production the
  backend echoes `devCode`; the phone shows it as an explicit development hint
  (`otp-dev-code`). In production the backend does not send it, so the hint
  simply never appears — the phone never invents one.
- **A code is normalised before it is sent.** The whitespace a person types
  goes (`' 123 456 '` → `'123456'`). A number that is not six digits is
  refused **before** the request — a seven-digit number is *not* truncated into
  six, which would silently send the wrong code to the server.
- **The regression suite is `__tests__/otpLogin.test.tsx`** (19 checks) — the
  service's contract and the screen's wiring. Keep it green.

## One identifier, two channels — the free-provider wave (2026-12-07)

The platform was framed as if the one-time code needed a **paid SMS gateway**.
It did not: the server now sends it **by email over SMTP** with its own client
(no gateway, no per-message bill), and `twilio`/`vonage` are **paid and
optional**. The phone's sign-in surface follows that contract.

- **One field.** The phone asks for an **`identifier`** — an address with an
  `@` goes **by email**, a number by **SMS**. The server classifies it
  (`backend/src/services/identifier.service.ts`) and answers with the
  `channel` it used; the phone shows that channel rather than guessing.
- **The local refusals are the server's rules.** `OTP_INVALID_IDENTIFIER` is
  raised for an identifier that is neither a phone number nor an address, and
  the request is refused **before** it leaves the device — a code is never
  sent to something the server would refuse anyway.
- **The server's own words are shown** on a refusal (an SMTP provider that is
  not configured, a gateway that cannot be reached, a wrong code) — the
  `ApiError`'s `.message` is what the user reads.
- **The dev-code hint is still gated on the server.** Outside production the
  backend echoes `devCode`; the phone shows it as an explicit development hint
  (`otp-dev-code`) and in production the hint simply never appears.
- **The suite grew 14 → 19 checks** with no new test file, so the file count
  stays **71** and the total is **793/793**.

**Not verified, and not claimed:** no real mailbox has received a code and no
handset has received an SMS — the SMTP client and the webhook provider were
driven against in-process servers (`backend/src/test/free_providers.test.ts`,
84 checks). The phone's code sign-in was still **not driven on the real
phone** in this wave.

## The AI surface (2026-12-04)

The phone had **no AI surface at all** — the browser had quick replies, a
summary, moderation, translation, semantic search and group topics, and the
phone had none of them. The phone now has all of them, with the same honest
limits the browser states.

- **Where it lives.** `src/services/ai.service.ts` is the phone's AI service
  (six routes: summarize, smart-replies, suggest-topics, translate,
  semantic-search, moderate). The screens are `AIAssistantBar.tsx` (the bar with
  the quick-reply pills), `AISummarySheet.tsx`, `AIModerationSheet.tsx`,
  `AITranslateSheet.tsx` and `AITopicBar.tsx`. `ChatScreen.tsx` is the hub.
- **The scope mirrors the browser's *UI* surface, deliberately.** `transcribeVoice`
  (canned transcripts) and `getCallSummary` (no phone calls exist) are **not**
  on the phone — an entry point that can only lie is not shipped.
- **A quick reply fills the composer; it does not send.** The browser sends the
  suggestion straight away. The phone puts the words in the composer: a
  suggestion the user never read is not theirs to send.
- **The insertion has a mode.** A quick reply and an `@ai` trigger are **whole
  messages** and *replace* the composer; a topic tag is a **fragment** and is
  *appended* to the sentence being written. The command carries the mode
  explicitly (`replace` / `append`).
- **Moderation-on-send applies to plaintext chats only.** The gate is
  `E2EEService.canSeal(chat)` — the browser's rule. A classifier failure is
  **skipped** (the send continues), and a `DELETE` verdict refuses the send via
  an `Alert` and returns `false`, so the composer's text is **kept**.
- **The server cannot read a sealed chat, and the phone says so.** The `@ai`
  trigger lives in the **plaintext**, so it cannot fire inside a sealed chat.
  The AI bar's empty reason depends on the conversation: *"No suggestions — the
  server cannot read this conversation."* only when the chat really is sealed,
  otherwise *"No suggestions for now."* A false explanation is a defect.
- **The quick replies are fetched again when a message arrives** (the browser's
  behaviour), driven by `state.lastIncomingMessageId` — **not** by the length of
  the message list, so the phone's own sends do not empty the bar and the
  history arriving after the conversation was opened is not mistaken for a new
  message.
- **`Alert.alert` keeps only three buttons on Android.** React Native's
  Android implementation ignores the rest (*"At most three buttons … Ignore
  rest."*), and the phone's attach menu has seven — the poll composer, the
  scheduled-message composer, the pending-scheduled list and the `@ai` trigger
  were **unreachable**. `src/components/AttachMenuSheet.tsx` is now a real
  `Modal` sheet on Android (iOS keeps `ActionSheetIOS`), and the "File" entry
  is offered **only** when an `onSendFile` handler exists (the conversation
  screen passes one — the phone can pick a file now, see "File attachments"
  below; an entry with no picker behind it could only fail, so it is not
  shown).
- **The regression suites are `__tests__/aiSurface.test.tsx`** (30 checks) and
  **`__tests__/attachMenu.test.tsx`** (6 checks). Keep them green.

## The channel dashboard (2026-12-04)

The backend computed a channel's real numbers (subscribers, views, reactions,
posts, an hourly histogram) and the browser showed them. The phone had **no
dashboard at all** — the numbers existed, the route existed, and the phone
could not reach them. The phone now has one.

- **Where it lives.** `src/services/channelAnalytics.service.ts` reads
  `GET /channels/:chatId/analytics` through the public `ApiService.call` seam;
  `src/components/ChannelAnalyticsSheet.tsx` renders the sheet; the entry point
  is the chat header's `open-channel-analytics` button.
- **A channel only.** The button is offered when `chat.type === 'CHANNEL'`.
  The browser offers its dashboard for channels only too — "subscribers" makes
  no sense for a group, and offering it there would be a number the server
  computes for the wrong thing.
- **A number the server could not compute is a dash, not a zero.** The
  engagement rate of a channel with no posts is `null` on the wire and `—` on
  the screen. "No posts" is **not** "0% engagement" — rounding the unknown down
  to a zero is the lie the backend's rewrite removed.
- **A `2xx` answer that does not carry the numbers is a failure.** The service
  raises `CHANNEL_ANALYTICS_RESPONSE_INVALID` rather than handing the sheet a
  half-filled dashboard. The sheet then shows the failure — it never shows a
  channel with no subscribers and no posts because the server answered
  something else.
- **The server's refusal is shown verbatim.** The route needs the caller to be
  a member; a non-member gets a `403` and the phone shows the backend's own
  words, not a generic failure.
- **The bars are scaled against the channel's own busiest bucket**, so the
  histogram shows the real shape of the traffic whatever its size.
- **The regression suite is `__tests__/channelAnalytics.test.tsx`** (15 checks)
  — the service's contract, the sheet's rendering and the header's wiring.
  Keep it green.

## The federation bridge status (2026-12-04)

The backend reports the state of the bridge honestly: there is **no** Matrix
homeserver configured, no XMPP gateway is reachable and no event has ever been
relayed. The browser showed that answer; the phone had **no federation surface
at all**, so the honest answer was only visible on the desktop.

- **Where it lives.** `src/services/federation.service.ts` reads
  `GET /federation/status` through the public `ApiService.call` seam;
  `src/components/FederationSheet.tsx` renders the sheet; the entry point is the
  chat header's `open-federation-status` button.
- **A group-like chat only.** The button is offered for `GROUP`, `SUPERGROUP`
  and `CHANNEL` — a bridge carries a *room*, and a one-to-one conversation is
  not one. The browser offers it for the same chats.
- **A `null` means "the server has no value for this".** It reads as
  **"Not configured"** — never as a zero, an empty server or a failure. A
  `lastSyncTime: null` reads as **"Never"**, and `syncedEventsCount` is shown
  as it is (a real `0` is a zero, not a dash).
- **The badge is the server's answer, not a guess.** It reads **NOT CONFIGURED**
  unless the server says the bridge is enabled *and* connected.
- **The server's `note` is repeated verbatim.** The note is the honest part of
  the answer ("no Matrix homeserver or XMPP gateway is configured, so nothing is
  bridged") and the phone must not paraphrase it into something more cheerful.
- **A `2xx` answer that is not the promised shape is a failure.** The service
  raises `FEDERATION_STATUS_RESPONSE_INVALID` rather than handing the sheet a
  half-filled bridge; the sheet shows the failure — it never shows an
  unconfigured bridge because the server answered something else.
- **The regression suite is `__tests__/federationStatus.test.tsx`** (17 checks)
  — the service's contract, the sheet's rendering and the header's wiring.
  Keep it green.

## The history transfer (2026-12-05)

The capability matrix listed the device-to-device history transfer as **partial
in the browser and absent on the phone** — and the phone's half of it could not
have worked either: the server discarded the batch envelope, the server
generated the source's ephemeral key pair (so the source held no private half),
the browser signed the challenge with ECDSA P-256 while the server verifies
Ed25519, and the browser fed an Ed25519 identity private key into an X25519
ECDH, which WebCrypto refuses outright. The phone now has the feature, with the
same cryptography as the browser.

- **Where it lives.** `src/services/historyTransferCrypto.ts` is the
  cryptography; `src/services/historyTransfer.service.ts` is the flow (the
  eleven routes, the pairing code, the source and destination halves and the
  export); `src/components/HistoryTransferSheet.tsx` is the sheet; the entry
  point is the settings screen's `open-history-transfer` row.
- **The key agreement is the ephemeral exchange, not the identity keys.** An
  Ed25519 key cannot do X25519, so the two devices exchange a fresh ephemeral
  pair: `shared = X25519(my_ephemeral_private, peer_ephemeral_public)` and
  `transfer = HKDF-SHA256(salt = transfer_id, IKM = shared, info =
  "history-transfer-v1", 64 bytes)` — the first 32 bytes are the AES-256-GCM key
  and the last 32 the authentication key. **The X25519 scalar is clamped per
  RFC 7748** in both clients — libsignal's curve does not clamp during ECDHE.
- **The identity keys authenticate the exchange.** Both devices sign the
  **server's** challenge with their Ed25519 identity key; the destination
  checks the source's signature **locally** against the key the directory
  publishes for that device (`api.getDeviceIdentity`) instead of trusting the
  pasted blob. The server issues the challenge, so a self-generated one cannot
  be replayed.
- **`total_batches` travels inside the encrypted plaintext.** The envelope is
  sealed as it is (`IV ‖ ciphertext ‖ tag`, AAD `transferId:batchSeq`) —
  mutating it after the encryption would change bytes the receiver cannot
  authenticate. The batch sequence is bound to the AAD anyway.
- **The export policy is real.** The actual chat list decides what is included
  (`DIRECT` is a direct chat, everything else is a group) and the date range
  filters on the message timestamp. A body that could not be opened is **left
  out and counted** — shipping a placeholder would put a message on the new
  device that reads like a real one.
- **The destination fails closed.** It checks the pasted code against its own
  account **and** the server's status against `destUserId` — the status is the
  authority, and a status naming a different destination is refused
  (`HISTORY_TRANSFER_PAYLOAD_INVALID`).
- **Every wait has a deadline.** The approval wait, the acknowledgement wait and
  the batch-receive loop are all bounded; the receive loop stops after ten
  minutes with `HISTORY_TRANSFER_TIMEOUT` instead of polling forever.
- **The pairing is manual by design.** There is no QR scanner in this build, so
  the code is pasted or copied through `expo-clipboard`, and both clients show
  a **fingerprint** — ten groups of five digits over `transferId:challenge` — so
  the two devices can be compared out of band.
- **The regression suites are `__tests__/historyTransfer.test.ts`** (65 checks —
  the cryptography against the **same fixed interop vector** the browser uses,
  the wire contract, both halves end to end, the export and the import) and
  **`__tests__/historyTransferSheet.test.tsx`** (16 checks — the sheet and the
  settings entry point). Keep them green.
- **Driven on a real phone (2026-12-05, a V2146, `adb -s 1378543485000NN`,
  Expo Go SDK 57).** The phone's half was exercised in all three directions: the
  phone as the **source**, the phone as the **destination** against another
  account, and a **same-account** run that proved a recovered body is **visible**
  in the chat list and in the message bubble. Three defects came out of it and
  are fixed — keep them fixed:
  - **No async `import()` for libsignal in the transfer crypto.** An async
    `import()` is split by Metro into a second chunk, and the phone crashed with
    "Bundle Splitting — Metro disconnected". `historyTransferCrypto.ts` uses a
    **synchronous** `require('libsignal-protocol-typescript/lib/internal/index.js')`
    inside `getSignalCrypto()`, after `await loadLibsignal()`.
  - **`markChatRead` before `saveMessagesLocally` on the import.** The local
    cache refuses a write to a chat read before the last sign-out, so the
    recovered bodies were dropped without a word.
  - **The import must be announced.** The chat list and an open conversation are
    server-driven, so `HistoryTransferSummary` carries `importedChatIds`, the
    sheet takes an optional `onImported`, and the settings screen reloads the
    list (and the open conversation when it is one of the imported chats).
- **One device fact that was a defect, and one that is not.** The **settings
  screen had no back control** — `SettingsScreen` took no `onBack` prop, so the
  Android back gesture left the app. That is **fixed** (see "The settings screen
  is not a dead end" below). Android `fill` of a long JSON string can still
  **fail its verification while the text still reaches the field**; the
  destination never starts by itself, so the run needs an explicit press of
  `history-transfer-start-dest` ("Receive the history").

## File attachments (2026-12-05)

The capability matrix called the phone's file attachments **absent** and the
send path said so out loud: *"File attachments are unavailable:
expo-document-picker is not installed"*. The attach menu did not even offer
the entry. The phone now picks a document, uploads it and sends a `FILE`
message — the same message the browser sends.

- **Where it lives.** `src/services/documentPicker.service.ts` is the whole
  flow (the picker, the read, the pre-checks, the upload, the message);
  `src/context/AppContext.tsx` → `sendFileMessage` drives it and
  `src/screens/ChatScreen.tsx` passes `onSendFile` to the composer.
- **The dependency is `expo-document-picker` ~57.0.3** — the version the
  SDK 57 docs recommend, plus `expo-asset` ~57.0.22 as a **direct** dependency
  (the picker hands back an asset, and the config plugin in `app.json` keeps the
  asset module in the native build). The picker is called with
  `getDocumentAsync({ type: '*/*', copyToCacheDirectory: false, multiple: false })`.
  The **cache copy is deliberately not requested**: the Android picker answers
  with a `content://` URI, and a cache copy of a document URI is what makes the
  unified `File` reader refuse it on some providers. The asset is read through
  the URI the picker returned.
- **The read is `new File(asset.uri).base64()`** — the SDK 54+ `expo-file-system`
  `File` class, not the legacy `readAsStringAsync` (the legacy reader rejects a
  `content://` URI outright).
- **A cancelled pick is a quiet no-op.** `pick()` answers `null`, nothing is
  uploaded, nothing is sent and nothing appears in the conversation. The user
  changed their mind; the app must not shout at them for it.
- **The server's limits are applied before the upload, in the server's own
  words.** The phone refuses a file that is too big (*"File exceeds the 50 MB
  upload limit"*), a type the server does not accept (*"File type not
  allowed: …"*) and an empty file (*"Uploaded file is empty"*) — so a file the
  server will not take never travels over the network. The list is a **copy**
  of `backend/src/services/media.service.ts`, and
  `__tests__/fileAttachments.test.tsx` checks the copy against the backend's
  source, so a widened server list fails the phone's suite until the phone
  follows.
- **The upload happens before the optimistic message.** A refused upload
  therefore leaves **no bubble**: the user is told why (the server's own
  words, via the `ApiError`) and the conversation does not carry a message that
  was never sent.
- **The body is empty.** An attachment has no text body to seal: the browser
  sends an empty body for a file without a caption too, and the browser seals
  a body that *is* there. The phone has no caption, so it sends nothing — a
  plaintext body in a conversation that is supposed to be encrypted would be
  exactly the leak the seal exists to prevent. The file's name and size travel
  in `media_metadata`, which is where the browser puts them.
- **The media itself travels unencrypted** — the file is on the server's
  disk, not in the ciphertext, in the phone and in the browser alike.
- **The regression suite is `__tests__/fileAttachments.test.tsx`** (21 checks —
  the picker, the limits, the upload, the message and the conversation-level
  rules: a cancelled pick changes nothing, a refused upload leaves no bubble).
  Keep it green.
- **Driven on a real phone (2026-12-05, a vivo I2202, `adb -s 10BCA20PL6000EG`,
  Expo Go SDK 57).** The native picker dialog was opened and a real
  `content://` document was picked, uploaded and sent: the bubble read
  `📄 attachment-smoke-test.txt, 187 B` and the backend row carried
  `type = FILE`, `media_url /uploads/…_attachment-smoke-test.txt` and
  `media_metadata {"file_name":"attachment-smoke-test.txt","mime_type":"text/plain","size":187}`.
  The `content://` URI was read through the unified `File` reader — the legacy
  reader could not have read it.

## The phone says what happened (2026-12-05)

The phone used to answer a server it could not reach with **"No chats yet"**
and **"No messages yet"** — two false claims about the user's data, and no way
to tell "you have no conversations" from "the server is down". The phone now
says what actually happened and offers the one thing that helps: another
attempt.

- **A transport failure is typed.** `src/services/api.ts` raises an
  `ApiError` with `code = NETWORK_ERROR_CODE` (`'NETWORK_UNREACHABLE'`) and
  **`status === undefined`** — the request never reached the server, so there
  is no HTTP status to report. `isTransportFailure(err)` matches **that code
  only**; a `5xx` or a refused request is a different thing and keeps its
  status.
- **The body is serialized before the fetch.** A body that cannot be
  serialized is a bug in the caller, and calling it "could not reach the
  server" would be a false explanation — so `JSON.stringify` runs *outside*
  the `try` that guards the fetch.
- **A failed load never wipes what is on screen.** The chat list keeps its
  conversations and shows *"Connection lost — this list may be out of date."*
  with a **Retry**; the conversation keeps its messages and shows *"Connection
  lost — the history may be out of date."* with a **Retry**. The failures live
  in the app state (`chatsError`, and `messageErrors` keyed by chat id) and are
  cleared when a load succeeds.
- **The notice is one component.** `src/components/LoadFailureNotice.tsx`
  renders the title (*"Connection lost"* for a transport failure, *"Could not
  load"* otherwise), the message and the **Retry** button — browser parity:
  the browser says "Connection lost" + "Retry" too.
- **`describeLoadFailure(err)`** turns the error into
  `{ message, offline }`: the transport caption for an unreachable server, the
  server's own words for a refusal.
- **The regression suite is `__tests__/loadFailure.test.tsx`** (13 checks).
  Nine other suites had pinned the raw `fetch failed` text; they now pin the
  typed contract (`code === NETWORK_ERROR_CODE`, `status === undefined`),
  because the typed contract is the stronger one. Keep them green.

## The AI caption says why (2026-12-05)

The quick-reply bar used to say *"No suggestions — the server cannot read this
conversation."* whenever there was nothing to suggest — including when the
conversation was perfectly readable and the last message was simply the
caller's own. That is a false explanation, and it was **the client's guess**.

- **The server says why.** `GET /ai/smart-replies/:chatId` answers
  `{ replies, reason }`, where `reason` is one of `available`, `no_messages`,
  `unreadable`, `no_human_message`, `own_message`. The client renders the
  caption from the **server's** reason (a code → caption map per client), never
  from a client-side guess.
- **A legacy bare array is tolerated.** A phone that meets an older server
  gets `reason = 'unknown'` and a neutral caption — never a false claim.
- **`AIService.generateSmartReplies(messages, currentUserId)`** stays a thin
  wrapper over `generateSmartRepliesWithReason`; the keyword logic moved into
  a private `repliesFor`.
- **The regression suites are `backend/src/test/ai_contract.test.ts`** (96
  checks — the server's half), **`client/tests/aiSmartReplies.test.tsx`** (4
  checks — the browser's half) and **`mobile/__tests__/aiSurface.test.tsx`**
  (31 checks — the phone's half). Keep them green.

## The capability notices have entry points (2026-12-05)

The phone advertised capabilities it does not have — calls and push — and the
only "honesty" was a sentence in a settings list nobody could reach. The
notices now have **real entry points**, so a user who looks for the feature
finds out what this build can do.

- **The call button is in the direct-chat header** (`open-call-notice`). It
  opens `CallUnavailableNotice`: *"Calls are not available in this build"* /
  *"Calls need a custom development build."* / the `react-native-webrtc`
  detail. It is offered for a **direct** chat only — a call is a call to a
  person.
- **The push notice is a settings row.** "Notifications → Push notifications —
  Not available in this build — tap to see what this build can deliver" opens
  `PushUnavailableNotice`.
- **The chat-settings sheet states the push limitation next to the mute
  switch.** The mute is still saved — the phone just does not promise to
  silence a notification it never had.
- **The regression suite is `__tests__/capabilityEntryPoints.test.tsx`** (11
  checks). Keep it green.

## The settings screen is not a dead end (2026-12-05)

The Android back gesture **left the app** from the chat screen and from the
settings screen. A screen you cannot get out of is a dead end, and the gesture
is the one control every Android user reaches for.

- **`SettingsScreen` takes an optional `onBack`** and renders
  `testID="settings-back"` with the accessibility label *"Back to chats"*.
  Without an `onBack` there is no back control — the prop is what makes the
  control honest.
- **`AppNavigator` registers a `BackHandler` `hardwareBackPress` listener.**
  It returns to the chat list from any nested screen and returns `false` at
  the root, so the platform still closes the app when the user is already at
  the top.
- **The chat-list settings button** carries `testID="open-settings"` and the
  accessibility label *"Settings"*.
- **The regression suite is `__tests__/navigationBack.test.tsx`** (6 checks —
  the control exists, it goes back, there is no control without `onBack`, the
  handler is registered with the platform, the gesture returns to the list
  from the settings, and `false` is returned at the root). Keep it green.

## The conversation keeps its place (2026-12-05)

Loading an older page threw the reader to the **newest** message — the FlatList
scrolled to the end on every content change, so the message under the reader's
eyes was replaced by the newest one. The "Load older messages" header
disappearing at the oldest page had the same effect.

- **The policy is a pure function.** `src/services/conversationScroll.ts`
  holds `isFollowing` (with `FOLLOW_THRESHOLD_PX = 80` of slack) and
  `decideScroll`. The screen only carries the refs and applies the decision,
  so the behaviour is pinned down by a test **without a device**.
- **Three cases, in order.** (1) An older page was prepended → the viewport
  is put back where it was (`anchor.offset + grew`, where `grew` is the *net*
  content change, so the "Load older messages" header disappearing in the same
  change is accounted for). (2) The reader is following the newest message →
  `scrollToEnd`. (3) The reader is reading the history → the offset is shifted
  by the content delta, so the message they were looking at stays exactly
  where it was.
- **The regression suite is `__tests__/conversationScroll.test.ts`** (9 checks).
  Keep it green.

## A message is never lost without a word (2026-12-06)

The phone's send path dropped a message on the floor **silently**. The socket
answered a frame it could not deliver with a `console.warn` and carried on: the
optimistic bubble was added, the frame went nowhere, and the bubble sat there
claiming a delivery that never happened. The browser had two answers to this
(a queued outbox, and a `FAILED` bubble after ten seconds without an
acknowledgement); the phone had none.

- **The transport tells the truth.** `src/services/ws.ts` — `send()` returns a
  `boolean` (did the frame leave the device?) and the service exposes
  `connected`. A send made while the socket is closed is **refused before the
  body is sealed**: the composer keeps the text, `SET_SEND_ERROR` carries the
  reason (`OFFLINE_SEND_ERROR`), and nothing is sealed for a message that
  cannot go out.
- **A frame that fails to leave takes its bubble back.** The optimistic
  message is removed (`REMOVE_MESSAGE`) and the reason is shown
  (`DROPPED_SEND_ERROR`) — a bubble that claims to be sent is a lie.
- **A send that leaves but is never acknowledged is marked failed.** Ten
  seconds after the frame went out, the bubble is `isSending: false`,
  `status: 'FAILED'` (`ACK_TIMEOUT_MS`, browser parity). The server's
  `chat:message_ack` clears the timer.
- **The refusals have their own slot.** `state.sendError` is separate from
  `state.e2eeError`, so a **background** encryption failure can no longer
  overwrite the user's own refusal. The banner is `send-error-banner`; the
  encryption banner is `e2ee-error-banner`.
- **A refusal without a word is the same defect as a lost message.** A send to
  a conversation that is not loaded (the chat list has not arrived, or its load
  failed) now says *"Message not sent: this conversation is not loaded. Reopen
  it and try again."* instead of returning `false` in silence.
- **The key publication's failure is a human sentence.** The banner reads
  *"Encryption keys could not be published — this device may not be able to
  encrypt messages. Try again."*; the raw exception goes to `console.warn` only.
  Nobody can act on *"Cannot read property 'reload' of undefined"*.
- **The Signal library is never a second bundle chunk.** `src/services/
  crypto.ts` loads libsignal with a **synchronous** `require`; the two
  remaining dynamic `import()`s in `src/services/e2ee.ts` now go through the
  same `loadLibsignal()`. A dynamic `import()` asks Metro for a second chunk,
  and a chunk the phone cannot fetch makes the Expo Go development runtime try
  to reload — where `DevSettings` is undefined, and the phone dies with
  *"Cannot read property 'reload' of undefined"*. That is the exact message
  the device showed. **Never write `await import('libsignal-protocol-typescript')`
  in this package** — `__tests__/libsignalBundle.test.ts` fails the build when
  you do.
- **The server now notices a dead connection.**
  `backend/src/ws/gateway.ts` pings every socket every 30 s and **terminates**
  the ones that do not answer: a half-open connection (a lift, a dropped
  network) used to stay "open" on both sides for ever, so a send was handed to
  a socket that went nowhere. The phone's own reconnect then does its work.
- **Driven on the phone (2026-12-06, a vivo I2202, `adb -s 10BCA20PL6000EG`,
  Expo Go SDK 57).** With the backend stopped, the send is refused: the banner
  reads *"Message not sent: you are offline. Check the connection and try
  again."*, the composer keeps the text and **no bubble appears**.
- **The regression suites are `__tests__/offlineSend.test.tsx`** (9 checks — the
  transport contract of the real `WebSocketService`, the refused send, the
  removed bubble, the unreadable conversation, the background failure that must
  not overwrite the refusal, the ten-second acknowledgement deadline and the
  acknowledged message), **`__tests__/sendErrorBanner.test.tsx`** (4) and
  **`__tests__/libsignalBundle.test.ts`** (3). Keep them green.

## The voice note the server refused (2026-12-07)

The phone records `audio/mp4` — the `.m4a` container Expo's recorder produces. The **server
refused** it (*"File type not allowed: audio/mp4"*) and the phone showed *"Voice message
failed"*. **The browser never surfaced it, because the browser records `audio/webm`**, which
the server did accept — the same bug, one client away, and a green browser suite said nothing
about the phone.

- **The fix is on the server.** `backend/src/services/media.service.ts` now allows
  `audio/mp4` and `audio/x-m4a` and maps them to `.m4a`, and it **verifies the bytes**:
  `looksLikeMp4Audio` scans the first 64 bytes in 4-byte steps for an ISO box (`ftyp` /
  `moov` / `mdat`), so a renamed text file is refused. The allow-list is a hint; the
  signature is the proof.
- **The phone's copy follows the server.** `src/services/documentPicker.service.ts` was
  widened to match (plus `m4a: 'audio/mp4'` in its extension map) and
  `__tests__/fileAttachments.test.tsx` checks the copy against the backend's source, so a
  widened server list fails the phone's suite until the phone follows.
- **A contract test keeps the two together.** `__tests__/voiceNoteService.test.ts` reads
  `backend/src/services/media.service.ts` and asserts that the type the phone **records**
  is a type the server **accepts**. Keep it green.
- **The reported "wrong duration" was a false alarm.** The recorder reported 23.688 s for a
  recording the operator believed was ~12 s long; the uploaded file's own `mvhd` box reads
  `timescale=10000 duration=236379 → 23.638 s`. The metadata was right to within one 100 ms
  poll tick. **No code was changed** — a reported defect is verified before it is "fixed".
- **An example in the UI is relative.** The schedule composer's "Send at" field offered a
  **fixed date**, so the day after it was written the example itself was invalid. The new
  exported helper `exampleWhenText(now)` computes tomorrow 09:00 local and drives **both**
  the placeholder and the invalid-date reason — the same rule as the test timestamps below.
- **Driven on the phone (2026-12-07, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go
  SDK 57).** The voice note was recorded, stopped, uploaded and sent: the row is
  `msg_a3919b4cdd8e4e97`, `type = VOICE`, `mime_type audio/mp4`, 386 577 bytes, and the
  bubble renders as "0:24" with a `▶` play affordance. The same sweep drove the rest of
  the operator checklist on the hardware: history paging and the scroll anchor (50 → 50 →
  28 rows, `has_more` true → true → false, scrolled from 5:30 PM back to the first message
  at 8:38 AM **without a jump to the newest**), the action menu, reactions, threads,
  conversation search, a poll created **and** voted, group administration with a **ban**,
  blocking and unblocking, the schedule composer (preset → pending row → cancel),
  edit/forward/translate/pin/delete, a photo sent through the native picker and the
  "Ask Aether AI" trigger.

## Trust model

- The trust pin is keyed by **device link** (`userId:deviceId:peerUserId:peerDeviceId`),
  not by account: two installations of one account hold different identity keys.
- A pin **never moves on its own**. A changed key is refused — that is what a
  server substituting its own key looks like. The way back is the safety
  number: the user compares it out of band and taps "Mark as Verified", which
  adopts the directory's current key as the new pin
  (`SignalStore.pinVerifiedIdentity`). After that the old key is refused too.
- A peer identity must be read through the **non-consuming** identity endpoint
  (`api.getDeviceIdentity`) or the device list — the pre-key bundle endpoint
  spends a one-time pre-key and may answer for a different device.
- A safety number identifies a link between two *devices*: resolve the peer
  device first (`SignalClientService.resolvePeerDeviceForLink`), never hardcode
  device id `1`.
- `computeSafetyNumber()` in `src/services/crypto.ts` must stay byte-identical
  to the browser's number: sort the two identity keys by their **hex**
  representation, concatenate, SHA-256, then 12 groups of 5 digits.

## The open race (fixed 2026-12-01, both clients)

- A Signal session is established by a **pre-key message** (type 3); a plain
  message (type 1) can only be opened afterwards. The two travel as separate
  frames and the socket dispatches them without awaiting the handler, so the
  two opens can reach the cipher in either order. When the plain message wins,
  libsignal reports an opaque error (`aes/pcks5: wrong padding` on the phone,
  `OperationError` in the browser) for a body that opens perfectly once the
  session exists.
- `src/services/openRetry.ts` retries the open on a bounded schedule
  (200/400/800/1000/1000 ms). The wait is **outside** the session queue, so the
  pre-key message waiting behind it is still processed. A spent message key
  (`MessageCounterError`, "counter was repeated", "message key not found") is
  **never** retried — that body is gone for good.
- `SignalClientService.ensureSession` must run through `queueSessionOp`, the
  same per-peer queue as the ratchet operations: the X3DH handshake rewrites the
  whole session record, so running it outside that queue loses an update.
- `__tests__/earlyPlainMessage.test.ts` runs the real Signal stack through the
  exact failing order — a plain message that arrives before the pre-key
  message — and shows the same ciphertext failing once and opening on the
  retry. Keep it: it is the regression test for the race.
- A test timestamp must never be "the day the test was written" — the
  scheduled-message service refuses a time in the past, so a fixed date
  expires the suite. `__tests__/scheduledService.test.ts` uses a relative
  tomorrow.
