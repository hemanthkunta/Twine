# Capability matrix

This matrix compares what the backend (`backend/`), the browser client (`client/`) and the mobile
client (`mobile/`) can actually do today. Every row was read out of the code that is in the tree:
the backend rows are checked against `backend/src/http/routes.ts` (82 HTTP routes) and the WebSocket
frame switch in `backend/src/ws/handlers/messageHandler.ts`; the browser rows against
`client/src/services/api.ts`, `client/src/services/ws.ts` and the components in
`client/src/components/`; the mobile rows against `mobile/src/services/api.ts`,
`mobile/src/services/ws.ts`, `mobile/src/context/AppContext.tsx` and `mobile/src/screens/`.
Nothing here is aspirational. Where a feature is a stub, a simulation or a hardcoded value, the row
says so and the reason is named. `docs/APP_GAP_PLAN.md` is the planning document; this file is the
verified state, and it disagrees with the plan in a few places (the plan is older than the code).

## How to read it

Each cell is one of four values:

- **yes** — the capability exists end to end in that codebase: a route or handler, a client call,
  and a UI or API surface that a user or another client can actually reach.
- **no** — the capability is absent from that codebase. There is no route, no client call, no UI.
- **partial** — part of the capability exists. The `Notes` column says exactly which part and what
  is missing. A partial cell is never rounded up to `yes`.
- **n/a** — the capability does not belong to that layer. For example, a browser client does not
  "implement" the backend's HTTP route table; it only calls it.

The columns are:

- **Backend** — the server: HTTP route, WebSocket frame handler, or service behind them.
- **Browser** — the web client in `client/`.
- **Mobile** — the Expo client in `mobile/`.

Rows are sorted alphabetically by feature name inside each section.

## Messaging and realtime

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| Chat list paging | yes | yes | yes | `GET /chats?limit&offset` returns `{chats, total, has_more}`. The browser pages in `ApiService.getChats`; the mobile client loops pages of 100 in `ApiService.getChats` (`mobile/src/services/api.ts`). |
| Clear chat history | yes | yes | no | `POST /chats/:id/clear`; the browser calls it from the chat context menu (`client/src/App.tsx`). The mobile client has no clear-history action. |
| Disappearing messages | yes | yes | no | `PUT /chats/:id/disappearing` plus the 15-second sweep in `backend/src/server.ts` that deletes expired rows. The browser exposes it in `DisappearingTimerModal`; the mobile client has no timer UI. |
| Edit message | yes | yes | no | WebSocket frame `chat:edit_message` (`backend/src/ws/handlers/editHandler.ts`). The browser sends it (`client/src/App.tsx`); the mobile client has no edit action and no handler for the `chat:message_edited` event. |
| Forward message | yes | yes | no | `POST /messages/forward`. The backend refuses to copy a ciphertext unchanged (`message.service.ts` requires fresh per-destination ciphertext), and the browser supplies it in `ForwardMessageModal`. The mobile client cannot forward. |
| Global message search | yes | yes | no | `GET /messages/search` (SQLite FTS5 with a `LIKE` fallback, scoped to the caller's chats). The browser uses it in `GlobalSearchModal`; the mobile client has no search screen. |
| Message history pagination | yes | partial | partial | `GET /chats/:id/messages?limit&before` supports a cursor. The browser loads only the newest 50; the mobile API accepts `before` but `AppContext.loadMessages` never passes it. Neither client pages deeper into history. |
| Message pinning | yes | yes | no | WebSocket frame `chat:pin_message` (`backend/src/ws/handlers/pinHandler.ts`). The browser sends it and re-renders on the `chat:message_pinned` event; the mobile client has neither. |
| Mute chat | yes | yes | no | `POST /chats/:id/mute` and `POST /chats/:id/unmute`. The browser toggles it from the chat context menu; the mobile client has no mute action. Muted chats are also excluded from push dispatch (`push.service.ts`). |
| Offline outbox and retry | n/a | yes | no | The browser queues unsent messages in `client/src/services/storage.ts` and flushes them on reconnect (`meshService.flushOutbox`). The mobile client caches decrypted bodies for reading but does not queue outgoing messages. |
| Polls | yes | yes | partial | `POST /polls/create` and `POST /polls/vote`, stored by `MessageService.createPoll` / `votePoll`. The browser creates and votes in `CreatePollModal` / `PollCard`. On mobile, `mobile/src/services/poll.service.ts` and the `PollCard` / `PollComposer` components call the same two routes through `api.call`, but **no screen mounts them** — the only importer is `mobile/__tests__/pollCard.test.tsx` — so the feature cannot be reached from the app yet. |
| Presence (online/offline) | yes | yes | yes | `presence:update` frames from `backend/src/ws/handlers/presenceHandler.ts`. Both clients subscribe; the browser renders it as `UserStatusBadge`, the mobile client records it in app state. |
| Read receipts | yes | yes | yes | `chat:read_receipt` in, `chat:receipt_update` out. Both clients send the receipt and render the tick states (`StatusTicks`). The backend also exposes `POST /chats/:id/read-all`, used by both clients. |
| Real-time delivery (WebSocket) | yes | yes | yes | `backend/src/ws/gateway.ts` plus 19 frame types in the switch in `backend/src/ws/handlers/messageHandler.ts`. The browser client is in `client/src/services/ws.ts`, the mobile one in `mobile/src/services/ws.ts`; both reconnect with backoff and re-authenticate. |
| Reactions | yes | yes | no | WebSocket frame `chat:react` (`backend/src/ws/handlers/reactionHandler.ts`). The browser sends it and renders reactions; the mobile client has no reaction UI. |
| Reply to a message | yes | yes | partial | The backend stores `reply_to_message_id`; the browser threads replies through the normal send path (so they are sealed). The mobile API can send `reply_to_id`, but `mobile/src/components/MessageInput.tsx` has no reply trigger (`ChatScreen.tsx` still carries the comment "For a real app, show a reply bar above the input"). |
| Scheduled messages | yes | yes | no | `POST /chats/:id/schedule`, `GET /chats/:id/scheduled`, `DELETE /scheduled-messages/:id`; the server dispatches due messages every 15 seconds (`backend/src/server.ts`). The browser manages them in `ScheduledMessagesModal`; the mobile client cannot schedule. |
| Semantic search | yes | yes | no | `POST /ai/semantic-search` is implemented by keyword/concept-cluster scoring in `backend/src/services/ai.service.ts`, not by a model. The browser offers it in `GlobalSearchModal`; the mobile client has no search at all. |
| Send acknowledgement | yes | yes | yes | The server answers `chat:message_ack` with the stored message; both clients replace their optimistic bubble with the acknowledged one. |
| Threads (reply chains) | yes | yes | no | `GET /threads/:parentMessageId`. The browser opens `ThreadModal` and sends replies through the normal (sealed) send path; the mobile client has no thread view. |
| Typing indicators | yes | yes | yes | `chat:typing` / `chat:user_typing`. Both clients announce typing, and both stop it the moment the composer is emptied rather than waiting for the idle timer. |

## Chats, groups and channels

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| Channel analytics dashboard | yes | yes | no | `GET /channels/:chatId/analytics` computes the numbers from the channel's own data — member count from `chat_members`, posts and reactions from `messages` / `message_reactions`, view counters from Redis `views:<id>` keys that are incremented when a member reads the messages (`routes.ts`). The browser renders it in `ChannelAdminDashboardModal`; the mobile client has no dashboard. |
| Channel creation | yes | yes | no | `POST /groups/create` takes `type`, and `GroupService.createGroup` accepts `'CHANNEL'`. The browser's `CreateGroupModal` offers a channel/supergroup choice; the mobile client always creates a plain group (`api.createGroup` sends no type). |
| Channel post restriction | yes | n/a | n/a | `ChatService.isAllowedToSend` returns `false` for a `CHANNEL` unless the sender's role is `OWNER` or `ADMIN`. It is enforced on the WebSocket send path (`ws/handlers/messageHandler.ts`), on `MessageService.createMessage` and on `MessageService.forwardMessage`, so a subscriber cannot post by forwarding either. |
| Direct chats | yes | yes | yes | `POST /chats/direct`. The browser opens it from `NewChatModal`; the mobile client opens it from its own `NewChatModal`. |
| Group chats | yes | yes | yes | `POST /groups/create` with `type: 'GROUP'`/`'SUPERGROUP'`. Both clients have a create-group flow. |
| Group member list | yes | yes | yes | `GET /chats/:id/members`. The browser reads it through `ApiService.getChatMembers`; the mobile client reads it to provision group sender keys. |
| Member management (add/remove/leave) | partial | no | no | `GroupService.addMember` / `addMembers` and `ChannelService.addMember` / `removeMember` / `leaveChannel` exist, but **no HTTP route calls them** — `ChannelService` is entirely dead code in the current tree. A group or channel can be created with its initial members, but its roster cannot be changed afterwards from any client. |
| Pinned-message read | partial | n/a | n/a | `GroupService.getPinnedMessage` exists but is not exposed by a route; the browser learns the pinned message from the `chat:message_pinned` WebSocket frame instead. |

## Security and identity

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| Block and unblock users | yes | yes | no | `POST /users/:id/block`, `POST /users/:id/unblock`, `GET /users/blocked`. The browser manages the block list in `SettingsModal`. The mobile client has no block UI. The backend applies the block on the WebSocket send path and in the WebRTC call handler (`ws/handlers/webrtcHandler.ts`). |
| End-to-end encryption, direct chats | partial | yes | yes | The backend stores only public halves (`identity_keys`, `signed_prekeys`, `one_time_prekeys`); it cannot read a sealed message. Both clients run the Signal protocol and hold the private keys locally. The backend is `partial` by construction — it is the relay, not the participant. |
| End-to-end encryption, groups | partial | yes | yes | Group sender keys are stored as opaque per-recipient wraps in `group_sender_keys`. **The wraps are unsigned**, so a malicious server could substitute a wrap under another member's `sender_id` (see the banner in `backend/src/services/senderKey.service.ts`). Both clients use the wrap, and the browser re-reads the published chains when a decrypt fails (`refreshPeerKeys`). |
| Multi-device installation registry | yes | partial | partial | `POST /devices` (with a stable `install_id`), `GET /devices`, `GET /devices/:deviceId`, `DELETE /devices/:deviceId`. The browser registers its installation and can list and revoke devices, but its "Link Secondary Device" dialog (`MultiDeviceLinkModal`) is a **simulation** — it renders a locally generated token as a QR code and a button that waits 1.5 s and reports success, with no pairing route on the server. The mobile client registers its own installation automatically but exposes no device-management screen. |
| Password sign-in and registration | yes | yes | yes | `POST /auth/login`, `POST /auth/register`, `POST /auth/demo-login`, `GET /auth/demo-users`. The browser's `AuthModal` and the mobile `LoginScreen` both offer the one-click demo switcher. |
| Phone OTP sign-in | partial | yes | no | `POST /auth/request-otp` and `POST /auth/verify-otp` exist and the browser offers them in `AuthModal`, but delivery depends on a configured provider: Twilio, Vonage or a webhook. `SMS_PROVIDER=none` is rejected outright, `SMS_PROVIDER=test` is refused in production, and the test provider only logs the OTP to the console. **Real carrier delivery has not been verified.** The mobile client has no OTP screen. |
| Profile editing | yes | yes | yes | `PUT /users/profile`. The browser edits it in `SettingsModal`; the mobile client in `SettingsScreen` (including an avatar upload). |
| Push notifications (web) | yes | yes | no | `POST /push/subscribe`, `DELETE /push/subscribe`, `GET /push/config`, with a real `web-push`/VAPID dispatch in `push.service.ts`, wired into the send path through `notifyOfflineMessage` (offline, unmuted members only, and the payload carries no message text). The browser registers a service worker and subscribes. **The mobile client has no push client at all** — no `expo-notifications` integration — and the backend needs `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` set, or it answers `provider_not_configured`. |
| Rate limiting | yes | n/a | n/a | Dedicated limiters on auth, 2FA, upload and the WebSocket (`authRateLimiter`, `twofa*Limiter`, `uploadRateLimiter`, `backend/src/ws/rateLimiter.ts`). This is the limit the chat-list preview bug once exhausted. |
| Refresh-token rotation | yes | yes | yes | `POST /auth/refresh` issues a new refresh token and revokes the old one. The browser refreshes on a 419 and keeps a scheduled auto-refresh; the mobile client refreshes on a 419 with a single-flight guard and writes the rotated pair back to the keystore through `api.onSessionRenewed`. |
| Safety-number verification | yes | yes | yes | `GET /keys/identity/:userId/:deviceId` (non-consuming) and `GET /keys/devices/:userId`. Both clients compute the same number (SHA-256 over the two Ed25519 identity keys in lexicographic hex order) and pin per device link. Both have a `SafetyNumberModal`; the mobile one is opened from the shield button of a direct chat. |
| Session list and revocation | yes | yes | partial | `GET /users/sessions` and `POST /users/sessions/:id/revoke`. The browser lists and revokes sessions in `SettingsModal`. The mobile API client has both methods, but no mobile screen calls them, so the feature is unreachable on the phone. |
| Two-factor authentication (TOTP + backup codes) | yes | yes | partial | `POST /auth/2fa/enable`, `POST /auth/2fa/verify`, `POST /auth/2fa/challenge`, `POST /auth/2fa/disable`, `POST /auth/2fa/backup-codes`, and `GET /auth/2fa/status`. The browser manages the whole lifecycle in `TwoFactorModal`. The mobile client can **complete a 2FA challenge at sign-in** (`api.completeTwoFactorChallenge`), but it cannot enrol, disable or regenerate backup codes — there is no settings screen for it. |
| User search | yes | yes | yes | `GET /users/search`. The browser uses it in `NewChatModal` and `CreateGroupModal`; the mobile client in its `NewChatModal`. |

## Media, files and AI

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| AI call summary | partial | yes | no | `POST /ai/call-summary` returns a canned summary assembled from the supplied transcript, not a model output. The browser shows it in `CallSummaryModal`. The mobile client cannot request one. |
| AI chat summary | partial | yes | no | `POST /ai/summarize` picks sentences by keyword clusters in `ai.service.ts`; there is no model behind it. The browser calls it from `AIAssistantBar`; the mobile client has no AI surface. |
| AI content moderation | partial | partial | no | `POST /ai/moderate` applies regex/pattern matching for phishing and toxicity and returns a verdict. The browser's `AIModerationModal` has a **hardcoded audit log** (`mockAuditLogs`) and saves its sensitivity settings locally only — it never calls the moderation endpoint. The mobile client has none. |
| AI copilot in chat (`@ai` mention) | partial | partial | no | The backend intercepts a `chat:send_message` whose **plaintext** starts with `@ai` and replies with `AIService.generateBotResponse` (keyword matching over the chat history). It reads `message.content_text`, which is empty for a sealed message. The browser therefore only triggers it in a **non-E2EE** chat — every chat created through `POST /chats/direct` is `is_e2ee = 1` (`ChatService.createDirectChat`), so in a new chat the browser seals the body and sends an empty `content`, and the server never sees the prefix. There is no dedicated copilot UI in either client. The mobile client **cannot** trigger it at all: it always seals, so the prefix is never sent. |
| AI group topic suggestions | partial | yes | no | `POST /ai/suggest-topics` scores the chat's own words for topic keywords. The browser calls it through `ApiService.suggestGroupTopics`; the mobile client does not. |
| AI smart replies | partial | yes | no | `GET /ai/smart-replies/:chatId` returns template strings chosen by keyword rules. The browser consumes it; the mobile client does not. |
| AI translation | partial | yes | no | `POST /ai/translate` prefixes the text with the target-language tag (`[ES] …`) — it does not translate. The browser's `MessageArea` has a "translate" action that calls it (through both `translateMessage` and `translateText`, which hit the same endpoint). The mobile client has no translation. |
| AI voice transcription | partial | yes | no | `POST /ai/transcribe-voice` returns a canned transcript. The browser calls it via `ApiService.transcribeVoice`; the mobile client does not. |
| File attachments | yes | yes | no | `POST /media/upload` accepts any base64 payload with a MIME type. The browser attaches files from `MessageInput`. The mobile client's attachment sheet lists "File", but `sendMediaMessage` throws "File attachments are unavailable: expo-document-picker is not installed". |
| Image and video attachments | yes | yes | yes | The same upload endpoint. The browser uploads from `MessageInput`; the mobile client uses `expo-image-picker` for images and videos. |
| Link previews | yes | yes | no | `POST /links/preview` fetches and caches the page metadata. The browser renders it in `LinkPreview`; the mobile client has no preview component. |
| Voice notes | yes | yes | no | The upload endpoint stores audio and an optional waveform. The browser records with `MediaRecorder` plus an `AudioContext` waveform (`VoiceRecorder`). The mobile client has no recording path. |
| Media retrieval | yes | yes | yes | `GET /media/:filename` and `GET /uploads/:filename`, both authenticated. The browser appends the bearer token to the media URL; the mobile client resolves the absolute URL from `api.getApiOrigin()`. |

## Platform / experimental features

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| Health, readiness and metrics | yes | n/a | n/a | `GET /health`, `GET /ready`, `GET /metrics`. |
| History transfer between devices | yes | yes | no | Eight routes: `POST /history-transfer/initiate`, `POST /history-transfer/authorize`, `POST /history-transfer/complete/:transferId`, `POST /history-transfer/cancel/:transferId`, `POST /history-transfer/batch/:transferId`, `POST /history-transfer/ack/:transferId`, plus `GET /history-transfer/status/:transferId` and `GET /history-transfer/list`. The browser drives the whole flow in `HistoryTransferModal`; the mobile client does not implement it. |
| Federation / Matrix bridge | partial | partial | no | `GET /federation/status` is served by `FederationBridgeService.getBridgeStatus()`, which returns **hardcoded** values (`enabled: true`, a fixed synced-event count). No bridge exists and no event is actually synced. The browser's `FederationBridgeModal` faithfully displays that hardcoded status. The mobile client has no federation UI. |
| Live wallpaper / cosmetic animations | n/a | yes | no | Purely local to the browser: `LiveWallpaper` renders CSS-animated particles from `wallpaper.service` and stores the choice in `localStorage`. Nothing about it touches the server. |
| Mesh / BLE / LoRa transport | no | no | no | There is **no backend route** for mesh transport. The browser's `client/src/services/mesh.ts` declares `MESH_TRANSPORT_AVAILABLE = false`: the Web Bluetooth and Web Serial prompts are real, but the service invents no peers, `relayPacket` logs that "no radio transport is implemented", and the packet never leaves the tab. The radar modal reports the real scan outcome (`unsupported`, `cancelled`, `no-transport`) instead of a fake device. The mobile client has no mesh code. |
| Multi-device QR pairing | no | no | no | No pairing route exists on the server, and the browser's `MultiDeviceLinkModal` only simulates a scan (locally generated token, 1.5-second timer, fake success screen). Real device linking happens implicitly through `POST /devices` and `install_id`, not through this dialog. |
| Stories | no | no | no | **No story route, table or service exists on the backend.** The browser's `StoriesBar` renders a hardcoded `DEMO_STORIES` array of Unsplash images; the mobile client has no stories feature. |
| WebRTC voice and video calls | yes | yes | no | The backend carries the five `webrtc:*` frames and hands out TURN credentials from `GET /turn-credentials` (real coturn HMAC-SHA1 credentials, or the Metered API). The browser implements the full call flow in `WebRTCManager`. **The mobile client cannot make calls**: `react-native-webrtc` is a native module that Expo Go does not include, so it needs a custom development build (or a release build) with that module added before any call UI can exist. |

## The honest gaps

- **The mobile client is a partial client, not a phone port of the browser.** It has sign-in, chat
  list, conversation, text and image/video sending, typing, receipts, presence, E2EE and the safety
  number. It has no reactions, edit, delete, pin, forward, threads, scheduled messages,
  disappearing timers, mute, clear history, global search, link previews, voice notes, file
  attachments, calls, push, block/unblock, or any AI surface. Polls are the one exception: the
  client code exists but is not mounted, so they are unreachable too. The blocker is not the
  backend — the routes exist — it is that no mobile screen calls them.

- **Two-factor authentication cannot be *set up* on the phone.** The mobile client can complete a
  2FA challenge when signing in, but there is no screen to enrol TOTP, disable it, or regenerate
  backup codes, so a phone-only user cannot turn the feature on. The blocker is a missing mobile
  settings surface for `POST /auth/2fa/enable` and `POST /auth/2fa/disable`.

- **Mobile session management is unreachable.** `mobile/src/services/api.ts` implements
  `getSessions` and `revokeSession`, but no screen calls them. The blocker is the missing UI, not
  the API.

- **The phone has no push notifications at all.** The backend can deliver a privacy-safe push to
  offline members via VAPID, but `mobile/` has no `expo-notifications` integration and no
  subscription call. The blocker is the missing native dependency and the client code. Separately,
  the backend itself is inert until `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`
  are set — otherwise it answers `provider_not_configured`.

- **Mobile file attachments and voice notes cannot be implemented without native modules.** The
  attachment sheet offers "File", but `expo-document-picker` is not installed, so the code path
  throws. Voice recording needs `expo-av` (or the SDK 57 replacement), which is also absent. The
  blocker is the dependency, not the server: `POST /media/upload` already accepts the payloads.

- **Mobile calls are impossible in Expo Go.** `react-native-webrtc` is a native module and Expo Go
  does not bundle it. The blocker is a custom development build (or a release build) with
  `react-native-webrtc` added; until then there is no call UI to write against.

- **The `@ai` copilot cannot be reached from the phone, and barely works from the browser.** The
  backend detects the trigger in the plaintext of `chat:send_message`, but both clients seal the
  body and send an empty `content`, so the server never sees the `@ai` prefix. The browser only
  reaches it in a non-E2EE chat (the seeded `chat_alice_bob_101`); every chat created through
  `POST /chats/direct` is `is_e2ee = 1`. The blocker is a design mismatch between the trigger and
  the E2EE send path.

- **Every AI endpoint is deterministic string manipulation, not a model.** `POST /ai/summarize` picks
  sentences by keyword clusters, `GET /ai/smart-replies/:chatId` returns template strings,
  `POST /ai/translate` only prefixes the text with `[ES]`-style tags, `POST /ai/transcribe-voice` and
  `POST /ai/call-summary` return canned text, and `POST /ai/moderate` is regex matching. The blocker
  is that no model provider is wired in at all.

- **The browser's AI moderation dialog is a mock.** `AIModerationModal` shows a hardcoded
  `mockAuditLogs` array and stores its sensitivity settings locally; it never calls
  `POST /ai/moderate`. The blocker is that the dialog was built as a visual and never connected.

- **The federation bridge is a hardcoded status page.** `GET /federation/status` returns
  `enabled: true` and a fixed event count from `FederationBridgeService`, with no bridge process
  and no event sync behind it. The blocker is that no protocol adapter (Matrix or otherwise) has
  been implemented.

- **Mesh and LoRa transport do not move a byte.** The browser service now says so outright
  (`MESH_TRANSPORT_AVAILABLE = false`), the radar modal reports the real scan outcome instead of a
  fake device, and `relayPacket` logs that no radio transport is implemented. The blocker is
  unchanged: no GATT characteristic write and no Meshtastic serial frame protocol, and no backend
  route for mesh traffic.

- **Stories are entirely fabricated.** There is no story table, service or route on the backend;
  `StoriesBar` renders a constant array of stock images. The blocker is that the whole feature is
  unimplemented server-side.

- **The "Link Secondary Device" dialog is a simulation.** `MultiDeviceLinkModal` generates a local
  token, draws it as a QR code and reports success after a timer; there is no pairing endpoint, and
  the browser's actual multi-device support comes from the server-allocated device id and
  `install_id` in `POST /devices`. The blocker is a missing pairing protocol.

- **Group and channel rosters cannot be edited.** `GroupService.addMember` / `addMembers` and the
  whole of `ChannelService` exist but no HTTP route calls them, so `ChannelService` is dead code.
  A group is created with its members and that is final. The blocker is missing routes and the
  admin UI that would use them.

- **Real SMS delivery is unproven.** The OTP path supports Twilio, Vonage and a generic webhook,
  and refuses `SMS_PROVIDER=none` and the test provider in production — but no run against a real
  carrier has been recorded, and the test provider only prints the code to the console. The blocker
  is real provider credentials and an end-to-end trial.

- **Both clients only ever load the newest 50 messages.** The backend supports a `before` cursor
  and the mobile API client accepts one, but neither client pages further into history. The blocker
  is the missing scroll-to-load behaviour in both UIs.

- **Group sender-key wraps are unsigned.** A malicious server can substitute a wrap under another
  member's `sender_id`, and the client cannot detect it. The blocker is that the wrap is not signed
  by the sender's identity key — the format would have to change before a client could verify it.

- **Mobile polls are implemented but unreachable.** `mobile/src/services/poll.service.ts`,
  `mobile/src/components/PollCard.tsx` and `mobile/src/components/PollComposer.tsx` call the real
  `POST /polls/create` and `POST /polls/vote` routes, but no screen or component in the app
  imports them — the only importer is a test file. The blocker is the missing wiring in
  `ChatScreen.tsx`, not the code.

- **Mobile has no reply-to UI.** The mobile send path accepts `reply_to_id`, but `ChatScreen.tsx`
  still carries the comment "For a real app, show a reply bar above the input". The blocker is the
  missing composer affordance.

- **"Views in the last 24 hours" means "views of posts published in the last 24 hours".** The view
  counter is a plain Redis integer with no timestamp, so the server cannot say *when* a post was
  viewed; `analytics.service.ts` documents this and buckets by the hour the post was published. The
  blocker is that view events are counted, not timestamped.
