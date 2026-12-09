# Capability matrix

This matrix compares what the backend (`backend/`), the browser client (`client/`) and the mobile
client (`mobile/`) can actually do today. Every row was read out of the code that is in the tree:
the backend rows are checked against `backend/src/http/routes.ts` (86 HTTP routes) and the WebSocket
frame switch in `backend/src/ws/handlers/messageHandler.ts`; the browser rows against
`client/src/services/api.ts`, `client/src/services/ws.ts` and the components in
`client/src/components/`; the mobile rows against `mobile/src/services/api.ts`,
`mobile/src/services/ws.ts`, `mobile/src/context/AppContext.tsx` and `mobile/src/screens/`.
Nothing here is aspirational. Where a feature is a stub, a simulation or a hardcoded value, the row
says so and the reason is named. `docs/APP_GAP_PLAN.md` is the planning document; this file is the
verified state.

**Re-verified 2026-11-29, after the app-gap implementation wave** (Phases 1–5 of
`docs/APP_GAP_PLAN.md`). The mobile column now reflects the parity work — fifteen sub-tranches of
mobile features plus mobile security — and the backend additionally exposes the four
member-management routes. The header carries the date; the rows do not.

**Two rows were re-verified on 2026-12-02:** *Member management (add/remove/leave)*. The browser
client now has the administration UI as well (it had the routes but never called them), so the row
is `yes` on all three columns. The dead `backend/src/services/channel.service.ts` — the second,
never-imported implementation of the channel rules — was deleted in the same pass; the live rules
are in `backend/src/services/chatAdmin.service.ts` and `backend/src/services/chat.service.ts`.

**Two more rows were added on 2026-12-03:** *Moderator message removal* and *Ban and unban a
member*. The backend had served the ban routes and had already let an owner or an admin remove
somebody else's message, but neither client offered either — the browser could only remove its own
messages and the phone knew about neither. Both clients now drive the real routes, and the
backend's `viewer_role` on every chat-list row lets them know what the signed-in account may do
without a second round trip per chat.

**Two rows were re-verified and three were added on 2026-12-05**, after the device pass on a vivo
I2202 (Expo Go SDK 57): *File attachments* (the native picker was opened and a real `content://`
document was picked, uploaded and sent), *AI smart replies* (the route now answers
`{ replies, reason }` and **both clients render the caption from the server's reason**) and
*Message history pagination* (the phone's anchoring is a pure function in
`mobile/src/services/conversationScroll.ts`). The new rows are *Honest load failures* (a failed
fetch is never rendered as an empty list), *In-app back navigation* (the Android back gesture stays
inside the app) and *Capability notices with entry points* (the phone explains, in the place the
user asks, why calls and push are unavailable).

**Two rows were re-verified on 2026-12-07**, after the last device sweep on the same I2202:
*Voice notes* — the phone records `audio/mp4` and the **server had refused it** (*"File type not
allowed: audio/mp4"*); the browser never surfaced the bug because the browser records `audio/webm`.
The server now accepts `audio/mp4` / `audio/x-m4a` and **verifies the bytes** (an ISO-box signature
check, so a renamed text file is still refused), the phone's copy of the allow-list follows it, and
`mobile/__tests__/voiceNoteService.test.ts` pins the phone's recording type to the server's list.
The voice note was then recorded, uploaded and sent from the device (`msg_a3919b4cdd8e4e97`,
`type = VOICE`, 386 577 bytes) and the bubble renders with its duration and a play affordance.
And *Message history pagination* — the **physical scroll** was driven on the hardware this time
(50 → 50 → 28 rows, `has_more` true → true → false) and the reader stayed on the message under
their eyes instead of being thrown to the newest one.

**Three rows were re-framed on 2026-12-07** — the free-provider wave, which replaced a *framing* with
code: *One-time-code sign-in* (now **one `identifier` field, two channels** — email over SMTP is the
**free default**, SMS `webhook`/`test` are free, `twilio`/`vonage` are **paid and optional**), the
new *Media storage backend* row (**local disk is the free default**, an **S3-compatible** backend is
optional), and *WebRTC voice and video calls* (the **bundled coturn** is the free default;
`METERED_API_KEY` is optional). The **push** row was **not** changed: the implementation was already
**VAPID Web Push** — free by definition — and the old *"FCM/APNs credentials are paid and blocking
us"* framing was simply wrong; the *mobile* blocker is a native dependency and a custom build.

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
| Chat list paging | yes | yes | yes | `GET /chats?limit&offset` returns `{chats, total, has_more}`, and the browser adds three things on top of it: a **server-side filter** (`filter=all\|direct\|groups\|channels\|unread`), a **server-side search** (`GET /chats/search?q=`) and an **opaque keyset cursor** (`cursor`, the `updated_at\|id` ordering key — `chats.updated_at` has second resolution, so the id is the tie-break; a cursor that cannot be read is a `400`, never a silent restart). The browser loads **one page at a time** (50 rows) and asks for the next one on demand (`client/src/App.tsx` — `loadChatPages` / `loadMoreChats`); a conversation that is not on the loaded page is still openable through `GET /chats/:id`, which answers the same row shape (`client/src/services/api.ts` — `getChatsPage`, `searchChats`, `getChat`). The filter and the search are on the server because a paged list cannot be filtered over the rows a client happens to hold. The phone walks the legacy offset pages in `ApiService.getChats` (`mobile/src/services/api.ts`) — that path is unchanged. |
| Clear chat history | yes | yes | yes | `POST /chats/:id/clear`; the browser calls it from the chat context menu (`client/src/App.tsx`); the mobile client from `ChatSettingsSheet` (`mobile/src/services/chatSettings.service.ts`). The route deletes every message for everyone on every device, and both UIs say so before they do it. |
| Delete message | yes | yes | yes | WebSocket frame `chat:delete_message` (`backend/src/ws/handlers/editHandler.ts`). Only the **sender** may delete. The browser sends it (`client/src/App.tsx`); the mobile client through `mobile/src/services/messageActions.service.ts` (`MessageActionsService.remove`), and it handles the `chat:message_deleted` broadcast. |
| Disappearing messages | yes | yes | yes | `PUT /chats/:id/disappearing` (whole seconds, `0` = off, max 31536000; the route answers with the server-confirmed TTL) plus the 15-second sweep in `backend/src/server.ts` that deletes expired rows. The browser exposes it in `DisappearingTimerModal`; the mobile client in `ChatSettingsSheet`. The phone also **honours** the timer it receives: `mobile/src/services/messageExpiry.ts` reads the server's SQLite-UTC `messages.expires_at` stamp, drops expired messages from a loaded history, and the offline cache (`mobile/src/services/offlineStorage.ts`) refuses to hand out an expired body. |
| Edit message | yes | partial | partial | WebSocket frame `chat:edit_message` (`backend/src/ws/handlers/editHandler.ts`) carries a **plaintext** body. The browser sends it unguarded (`client/src/App.tsx`), so an edit inside a sealed chat hands the body to the server; the mobile client refuses it (`allowEdit={!encrypted}`) and says why: "Editing is not available in encrypted chats — the server would receive the message in the clear." Both clients are `partial` for that reason: the edit works, but not without leaking the body. |
| Forward message | yes | yes | yes | `POST /messages/forward`. The backend refuses to copy a ciphertext unchanged (`message.service.ts` requires fresh per-destination ciphertext), the browser supplies it in `ForwardMessageModal`, and the mobile client in `mobile/src/services/forward.service.ts` + `ForwardPickerModal.tsx` — it decrypts the body locally and seals a **fresh** ciphertext for every destination, refuses a placeholder body and refuses a destination that cannot receive an encrypted forward. |
| Global message search | yes | yes | yes | `GET /messages/search` (SQLite FTS5 with a `LIKE` fallback, scoped to the caller's chats). The browser uses it in `GlobalSearchModal`; the mobile client in `mobile/src/services/search.service.ts` + `SearchScreen.tsx`. **Plaintext only** — the server stores ciphertext, so FTS5 can only match plaintext chats; the mobile UI says so instead of pretending. |
| Message history pagination | yes | yes | yes | `GET /chats/:id/messages?limit&cursor` hands out an **opaque** cursor for the page before the one the client holds (`MessageService.getChatMessagesPage`), and answers `{ messages, has_more, next_cursor }`. The cursor carries `created_at` **and** the `rowid` tie-break — `messages.created_at` is `datetime('now')`, so it only has second resolution and a bare timestamp skips a burst of messages. The legacy `before` parameter still works. The browser fetches the older page when the reader reaches the top of the loaded history and offers a "Load older messages" button (`client/src/components/MessageArea.tsx`); the mobile client on `onStartReached` plus the same button (`mobile/src/screens/ChatScreen.tsx`). Both prepend the page and **anchor the viewport** across the prepend, so the reader is not thrown to the newest message. The phone's anchoring is a **pure function** (`mobile/src/services/conversationScroll.ts` — `isFollowing`, `decideScroll`, `FOLLOW_THRESHOLD_PX = 80`): an older page prepended → the viewport is put back where it was (`anchor.offset + grew`, the *net* content change, so the disappearing "Load older messages" header is accounted for); the reader is following the newest message → `scrollToEnd`; the reader is reading the history → the offset is shifted by the content delta. **Driven on the hardware on 2026-12-07:** 50 → 50 → 28 rows, `has_more` true → true → false, and the reader reached the oldest message **without a jump to the newest**. |
| Message pinning | yes | yes | yes | WebSocket frame `chat:pin_message` (`backend/src/ws/handlers/pinHandler.ts`); a toggle, and any member may pin. The browser sends it and re-renders on `chat:message_pinned`; the mobile client through `MessageActionsService.pin` and handles the `chat:message_pinned` broadcast in `AppContext`. |
| Mute chat | yes | yes | yes | `POST /chats/:id/mute` and `POST /chats/:id/unmute`. The browser toggles it from the chat context menu; the mobile client from `ChatSettingsSheet`. The mute is **per member** and muted chats are excluded from push dispatch (`push.service.ts`); the mobile UI says "Notifications muted for you". |
| Offline outbox and retry | n/a | yes | no | The browser queues unsent messages in `client/src/services/storage.ts` and flushes them on reconnect (`meshService.flushOutbox`). The mobile client caches decrypted bodies for reading but does not queue outgoing messages. **What it does instead is refuse honestly**: `mobile/src/services/ws.ts` — `send()` returns a `boolean` (did the frame leave the device?), so a send made while the socket is closed is **refused before the body is sealed** (the composer keeps the text, `SET_SEND_ERROR` carries the reason, and **no bubble appears**); a frame that fails to leave **takes its bubble back** (`REMOVE_MESSAGE` + `DROPPED_SEND_ERROR`); a send to a conversation that is not loaded is refused with a reason instead of in silence. The refusals have **their own slot** (`state.sendError`, banner `send-error-banner`), separate from the encryption banner, so a background key-publication failure cannot overwrite the user's own reason. Proven on a real phone (2026-12-06, a vivo I2202): with the backend stopped the banner reads *"Message not sent: you are offline. Check the connection and try again."* |
| Polls | yes | yes | yes | `POST /polls/create` and `POST /polls/vote`, stored by `MessageService.createPoll` / `votePoll`. The browser creates and votes in `CreatePollModal` / `PollCard`; the mobile client in `mobile/src/services/poll.service.ts` + `PollCard` / `PollComposer`, now **mounted** in `ChatScreen` and `MessageInput`. The poll **quiz** is real: `POST /polls/create` accepts and validates `correctOptionIndex`, and the browser maps its editor index into the filtered option list before sending. No route closes a poll, so neither client can close one. |
| Presence (online/offline) | yes | yes | yes | `presence:update` frames from `backend/src/ws/handlers/presenceHandler.ts`. Both clients subscribe; the browser renders it as `UserStatusBadge`, the mobile client records it in app state. |
| Read receipts | yes | yes | yes | `chat:read_receipt` in, `chat:receipt_update` out. Both clients send the receipt and render the tick states (`StatusTicks`). The backend also exposes `POST /chats/:id/read-all`, used by both clients. |
| Real-time delivery (WebSocket) | yes | yes | yes | `backend/src/ws/gateway.ts` plus 19 frame types in the switch in `backend/src/ws/handlers/messageHandler.ts`. The browser client is in `client/src/services/ws.ts`, the mobile one in `mobile/src/services/ws.ts`; both reconnect with backoff and re-authenticate. The server now **notices a dead connection**: it pings every socket every 30 s (`HEARTBEAT_INTERVAL_MS`) and **terminates** the ones that do not answer — a half-open connection (a lift, a dropped network) used to stay "open" on both sides for ever, so a send was handed to a socket that went nowhere. The interval is `unref`'d and cleared on close, and `setupWebSocketGateway(server, { heartbeatIntervalMs })` takes an options argument so the regression suite (`backend/src/test/ws_heartbeat.test.ts`, 6 checks) can drive it in milliseconds — the production default is untouched. |
| Reactions | yes | yes | yes | WebSocket frame `chat:react` (`backend/src/ws/handlers/reactionHandler.ts`); a toggle, and any member may react. The browser sends it and renders the reactions; the mobile client in `mobile/src/components/ReactionBar.tsx` + `MessageActionMenu.tsx`, and it handles the `chat:reaction_updated` broadcast. |
| Reply to a message | yes | yes | yes | The backend stores `reply_to_message_id`; the browser threads replies through the normal send path (so they are sealed); the mobile client now has a reply bar in `MessageInput`, sends `reply_to_id` through the same sealed path (`AppContext`), and `MessageBubble` renders the quoted sender and body. |
| Scheduled messages | yes | yes | partial | `POST /chats/:id/schedule`, `GET /chats/:id/scheduled`, `DELETE /scheduled-messages/:id`; the server dispatches due messages every 15 seconds (`backend/src/server.ts`). The browser manages them in `ScheduledMessagesModal`; the mobile client in `mobile/src/services/scheduled.service.ts` + `ScheduleMessageSheet` / `ScheduledMessagesSheet` — but it **refuses** to schedule into a chat it can seal, because the backend keeps the queued body in `scheduled_messages.content_text` in the clear and the sweep sends it unencrypted. |
| Semantic search | yes | yes | yes | `POST /ai/semantic-search` is implemented by keyword/concept-cluster scoring in `backend/src/services/ai.service.ts`, not by a model. The browser offers it in `GlobalSearchModal`; the mobile client in `mobile/src/services/ai.service.ts` + `mobile/src/screens/SearchScreen.tsx`, reachable from the chat list's **Search all messages** entry point. |
| Send acknowledgement | yes | yes | yes | The server answers `chat:message_ack` with the stored message; both clients replace their optimistic bubble with the acknowledged one. A send that **leaves** the device but is **never acknowledged** is marked `FAILED` after ten seconds (`ACK_TIMEOUT_MS`) — the browser and the phone agree — so a bubble never claims a delivery that did not happen. |
| Threads (reply chains) | yes | yes | yes | `GET /threads/:parentMessageId`. The browser opens `ThreadModal` and sends replies through the normal (sealed) send path; the mobile client in `mobile/src/services/thread.service.ts` + `mobile/src/components/ThreadView.tsx`. |
| Typing indicators | yes | yes | yes | `chat:typing` / `chat:user_typing`. Both clients announce typing, and both stop it the moment the composer is emptied rather than waiting for the idle timer. |

## Chats, groups and channels

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| Channel analytics dashboard | yes | yes | yes | `GET /channels/:chatId/analytics` computes the numbers from the channel's own data — member count from `chat_members`, posts and reactions from `messages` / `message_reactions`, view counters from the Redis `views:<id>` keys that are incremented when a member reads the messages. `backend/src/services/analytics.service.ts` was rewritten: the fabricated fallback is gone and a number that does not exist is shown as `—`, never as an invented figure. The browser renders it in `ChannelAdminDashboardModal`; the phone renders it in `mobile/src/components/ChannelAnalyticsSheet.tsx` (entry point in the chat header, offered for a **channel** only), driven by `mobile/src/services/channelAnalytics.service.ts`, which refuses a `2xx` answer that does not carry the numbers instead of showing an empty channel. |
| Channel creation | yes | yes | yes | `POST /groups/create` takes `type`, and `GroupService.createGroup` accepts `'CHANNEL'`. The browser's `CreateGroupModal` offers a channel/supergroup choice; the mobile `NewChatModal` has three tabs (direct / group / channel) and creates a channel through the same route with `type: 'CHANNEL'`. |
| Channel post restriction | yes | n/a | n/a | `ChatService.isAllowedToSend` returns `false` for a `CHANNEL` unless the sender's role is `OWNER` or `ADMIN`. It is enforced on the WebSocket send path (`ws/handlers/messageHandler.ts`), on `MessageService.createMessage` and on `MessageService.forwardMessage`, so a subscriber cannot post by forwarding either. |
| Direct chats | yes | yes | yes | `POST /chats/direct`. The browser opens it from `NewChatModal`; the mobile client opens it from its own `NewChatModal`. |
| Group chats | yes | yes | yes | `POST /groups/create` with `type: 'GROUP'`/`'SUPERGROUP'`. Both clients have a create-group flow. |
| Group member list | yes | yes | yes | `GET /chats/:id/members`. The browser reads it through `ApiService.getChatMembers`; the mobile client reads it to provision group sender keys and renders it in `mobile/src/components/GroupMembersSheet.tsx`. |
| Member management (add/remove/leave) | yes | yes | yes | Four routes: `POST /chats/:id/members`, `DELETE /chats/:id/members/:userId`, `PUT /chats/:id/members/:userId`, `POST /chats/:id/leave` — backed by `backend/src/services/chatAdmin.service.ts` and covered by 40 checks. One rule set for `GROUP`/`SUPERGROUP`/`CHANNEL`: the owner or an admin may add, remove and re-role; an admin may not touch another admin or the owner; only the owner hands over ownership (the previous owner becomes an admin); the owner cannot be removed or demoted; nobody removes themselves through the removal route. A roster change is broadcast as `chat:updated`. The **browser** drives it from `client/src/components/GroupMembersModal.tsx` (behind the header's *Members & Administration* button): it lists the roster with the roles, promotes and demotes, removes, hands the ownership over and leaves, and it refuses locally exactly what the server would refuse — the server has the last word and its reason is shown verbatim. The **phone** does the same in `mobile/src/services/groupAdmin.service.ts` + `GroupMembersSheet.tsx`. The browser also keeps the member count in the chat list honest: the `chat:updated` broadcast carries the whole roster, and `client/src/hooks/useRealtimeSubscriptions.ts` applies it, so the header count changes for the other members without a reload. The **phone** applies the same frame since 2026-12-03 (`mobile/src/context/AppContext.tsx`), so a roster changed by somebody else shows up on the phone without a refetch. The roster frame only reaches the members who are **still** in the chat, so the account that lost the chat is told by a frame of its own — `chat:removed` (`broadcastChatRemoved`), which both clients handle by dropping the conversation, its messages and its paging state. |
| Moderator message removal | yes | yes | yes | The existing `chat:delete_message` WebSocket frame. `MessageService.deleteMessageAsModerator()` backs it and `backend/src/ws/handlers/deleteHandler.ts` admits the chat's `OWNER` or `ADMIN` for somebody else's message (the sender may always remove their own). The row is marked `is_deleted = 1`; the read paths filter `is_deleted = 0`, so the content is out of the history for everybody. The **browser** shows the button only when the viewer's role allows it — the backend sends `viewer_role` on every chat-list row, so the client does not need a member-list round trip — and it waits for the server: an `error` frame carrying the same `correlation_id` puts the message back and shows the server's reason (`client/src/App.tsx`). The **phone** is server-driven: a message disappears only on the `chat:message_deleted` frame, and a refusal raises the new `state.wsError` banner (`mobile/src/context/AppContext.tsx`) instead of failing silently. |
| Ban and unban a member | yes | yes | yes | `GET /chats/:id/bans`, `POST /chats/:id/bans`, `DELETE /chats/:id/bans/:userId` — backed by `ChatAdminService` and the new `chat_bans` table, covered by 50 checks in `backend/src/test/chat_moderation.test.ts`. A **ban is a removal with a consequence**: the person is out of the chat and the row in `chat_bans` is what keeps them out when "add people" is tried again. Lifting a ban does **not** add the person back — that is the separate add action. The rules mirror the removal rules plus: nobody may ban themselves, the owner cannot be banned, an admin may not ban another admin (only the owner may), and a person already banned is not banned twice. The banned account is told with `chat:removed` (`reason: 'banned'`), so it drops the conversation. The **browser** offers the ban from `client/src/components/GroupMembersModal.tsx` and lists the banned people in the same modal; the **phone** does the same in `mobile/src/services/groupAdmin.service.ts` + `GroupMembersSheet.tsx`. Both refuse locally only what the server would refuse anyway, and both show the server's reason verbatim. |
| Pinned-message read | partial | n/a | n/a | `GroupService.getPinnedMessage` exists but is not exposed by a route; both clients learn the pinned message from the `chat:message_pinned` WebSocket frame instead. |

## Security and identity

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| Block and unblock users | yes | yes | yes | `POST /users/:id/block`, `POST /users/:id/unblock`, `GET /users/blocked`. The browser manages the block list in `SettingsModal`; the mobile client in `mobile/src/services/block.service.ts` + `BlockContactSheet` / `BlockedContactsSheet`, with a block button on a direct chat. The backend applies the block on the WebSocket send path and in the WebRTC call handler (`ws/handlers/webrtcHandler.ts`). The contract: blocking is symmetric for delivery, the conversation is **not** deleted and the other side is **not** told. The phone hides the blocked conversation from the chat list, refuses a send to it ("Message not sent: you blocked this contact.") before anything is sealed, and brings it back when the contact is unblocked. |
| End-to-end encryption, direct chats | partial | yes | yes | The backend stores only public halves (`identity_keys`, `signed_prekeys`, `one_time_prekeys`); it cannot read a sealed message. Both clients run the Signal protocol and hold the private keys locally. The backend is `partial` by construction — it is the relay, not the participant. The send gates now agree: the browser uses `E2EEService.isSealable()` and the phone uses `E2EEService.canSeal(chat)` — the same rule. The old phone gate read the `chat.is_e2ee` database column, and the two clients disagreed on the seeded direct chat `chat_alice_bob_101` (`is_e2ee = 0`): the browser encrypted it and the phone sent it in the clear. |
| End-to-end encryption, groups | partial | yes | yes | Group sender keys are stored as opaque per-recipient wraps in `group_sender_keys`. **The wraps are unsigned**, so a malicious server could substitute a wrap under another member's `sender_id` (see the banner in `backend/src/services/senderKey.service.ts`). Both clients use the wrap, and the browser re-reads the published chains when a decrypt fails (`refreshPeerKeys`). The phone refuses to schedule or to edit inside a sealed chat, because both of those paths carry plaintext. |
| Multi-device installation registry | yes | partial | yes | `POST /devices` (with a stable `install_id`), `GET /devices`, `GET /devices/:deviceId`, `DELETE /devices/:deviceId`. The browser registers its installation and now lists the **real** devices instead of the simulated QR pairing it used to render; the mobile client does the same in `mobile/src/components/DeviceManagementSheet.tsx` and refuses to revoke its own device (`DEVICE_SELF_REVOKE`). There is still **no pairing route** on the server — the server-allocated device id plus `install_id` is the real mechanism — so the browser stays `partial` here. |
| Password sign-in and registration | yes | yes | yes | `POST /auth/login`, `POST /auth/register`, `POST /auth/demo-login`, `GET /auth/demo-users`. The browser's `AuthModal` and the mobile `LoginScreen` both offer the one-click demo switcher. |
| One-time-code sign-in (phone **or** email) | partial | yes | yes | `POST /auth/request-otp` and `POST /auth/verify-otp`; the browser offers them in `AuthModal` and the mobile client in `mobile/src/services/otp.service.ts` + `mobile/src/screens/LoginScreen.tsx` (the Password/Phone-or-email modes). **One field, two channels** (re-framed 2026-12-07): the clients send an **`identifier`** — an address with an `@` goes **by email**, a number by **SMS**; `backend/src/services/identifier.service.ts` classifies it, the answer carries the **`channel`** the server used, and the legacy `phoneNumber` field still works. **Email is the free default**: `EMAIL_PROVIDER=smtp` sends the code over SMTP with a **hand-written client** on `node:net` / `node:tls` (`backend/src/services/email.service.ts`) — no gateway, no per-message bill; `console` is the provider outside production. The SMS providers are `webhook` (free) and `test`, with `twilio`/`vonage` **paid and optional**. `SMS_PROVIDER=none` is rejected outright, `SMS_PROVIDER=test` is refused in production, and the test provider only logs the OTP to the console. **Real delivery has not been verified** — neither a real mailbox nor a real handset. The email account lives in the schema (`users.email TEXT UNIQUE`, `users.phone_number` nullable — migrated with a foreign-key-safe table rebuild). The phone's flow was checked against the **real** backend (a live server on port 4455 answered the request, the verify and a wrong code), but it was **not driven on the real phone**. The phone reuses the browser's 2FA challenge sheet for the challenge the OTP route may answer, and it only hands a **real session** to the session store — a challenge is not a session. |
| Profile editing | yes | yes | yes | `PUT /users/profile`. The browser edits it in `SettingsModal`; the mobile client in `mobile/src/services/profile.service.ts` + `ProfileEditorSheet.tsx` (display name ≤ 64, bio ≤ 200, username `/^[a-z0-9._-]{3,32}$/`). |
| Push notifications | yes | yes | partial | `POST /push/subscribe`, `DELETE /push/subscribe`, `GET /push/config`, with a real `web-push`/VAPID dispatch in `push.service.ts`, wired into the send path through `notifyOfflineMessage` (offline, unmuted members only, and the payload carries no message text). The browser registers a service worker and subscribes. The mobile client calls the **same routes** (`mobile/src/services/push.service.ts`) and reports the real error codes (`PUSH_NO_PUBLIC_KEY`, `PUSH_INVALID_SUBSCRIPTION`, `PUSH_INVALID_ENDPOINT`, `PUSH_RESPONSE_INVALID`) — but `expo-notifications` is **not** a dependency and Expo Go does not deliver remote push on Android, so the capability is unavailable: the phone shows an honest notice (`PushUnavailableNotice`) that messages still arrive over the WebSocket while the app is open, and that a custom development build with `expo-notifications` is needed for background push. The backend itself stays inert until `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` are set, or it answers `provider_not_configured`. |
| Rate limiting | yes | n/a | n/a | Dedicated limiters on auth, 2FA, upload and the WebSocket (`authRateLimiter`, `twofa*Limiter`, `uploadRateLimiter`, `backend/src/ws/rateLimiter.ts`). This is the limit the chat-list preview bug once exhausted. |
| Request-body validation | yes | n/a | n/a | Every body the server accepts is described **once** and read by one helper. `backend/src/http/bodySchemas.ts` holds a schema for each of the **41** bodies (the kind of a field, whether it is required, its bounds, its length limits); `backend/src/http/validation.ts` reads it (`validateBody` answers with the first problem it finds, `readBody` answers the refusal itself). All **41** `req.body` reads in `backend/src/http/routes.ts` go through `readBody`. **The wording is a contract**: a missing value keeps the route's exact wording and its exact code (`VALIDATION_00x`, `TRANSFER_00x`, `KEYS_00x`, `DEVICE_00x`, `CHAT_ADMIN_ERROR_CODES`, and the plain-worded messages like `'targetUserId is required'`); a **wrong type** gets a precise wording of its own (`phoneNumber must be a string`), because the old ad-hoc checks called a value that was there "is required" or leaked an internal error message. The rules that are **not** about the body still come first (a non-admin gets `403`, not a `400`). One route is deliberately left permissive — `POST /ai/call-summary`, which fills its own gaps and never 400s on a bad body. Suite: `backend/src/test/request_validation.test.ts` (172 checks). |
| Refresh-token rotation | yes | yes | yes | `POST /auth/refresh` issues a new refresh token and revokes the old one. The browser refreshes on a 419 and keeps a scheduled auto-refresh; the mobile client refreshes on a 419 with a single-flight guard and writes the rotated pair back to the keystore through `api.onSessionRenewed`. |
| Safety-number verification | yes | yes | yes | `GET /keys/identity/:userId/:deviceId` (non-consuming) and `GET /keys/devices/:userId`. Both clients compute the same number (SHA-256 over the two Ed25519 identity keys in lexicographic hex order) and pin per device link. Both have a `SafetyNumberModal`; the mobile one is opened from the shield button of a direct chat. |
| Session list and revocation | yes | yes | yes | `GET /users/sessions` and `POST /users/sessions/:id/revoke`. The browser lists and revokes sessions in `SettingsModal`; the mobile client in `mobile/src/services/sessions.service.ts`, reached from the Settings screen's "Devices and sessions" row. A **session** is a signed-in client; a **device** holds key material — the phone keeps the two lists apart. |
| Two-factor authentication (TOTP + backup codes) | yes | yes | yes | `POST /auth/2fa/enable`, `POST /auth/2fa/verify`, `POST /auth/2fa/challenge`, `POST /auth/2fa/disable`, `POST /auth/2fa/backup-codes`, and `GET /auth/2fa/status`. The browser manages the whole lifecycle in `TwoFactorModal`; the mobile client in `mobile/src/services/twoFactor.service.ts` + `TwoFactorSetupSheet.tsx` (enrol, verify, disable, regenerate the ten backup codes) and `TwoFactorChallengeModal.tsx` (the sign-in challenge, which the app context adopts as the session). A wrong code is a normal rejection (`valid: false`), not an error; the secret, the challenge token and the backup codes are never logged. |
| User search | yes | yes | yes | `GET /users/search`. The browser uses it in `NewChatModal` and `CreateGroupModal`; the mobile client in its `NewChatModal`. |

## Media, files and AI

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| AI call summary | partial | yes | no | `POST /ai/call-summary` returns a canned summary assembled from the supplied transcript, not a model output. The browser shows it in `CallSummaryModal`, which derives only from the duration and the participants — no invented sentences. The mobile client **deliberately** has no entry point: there are no phone calls to summarise, so a call-summary button could only be a lie. |
| AI chat summary | partial | yes | yes | `POST /ai/summarize` picks sentences by keyword clusters in `ai.service.ts`; there is no model behind it. The browser calls it from `AIAssistantBar`; the mobile client from `mobile/src/components/AISummarySheet.tsx` (opened from the phone's AI bar). The service now derives **everything** from the readable text and says so when it cannot read: a sealed chat gets an honest "no readable messages" summary with **empty** key points and action items, and a chat whose only readable messages are **system notices** (a group's creation greeting) gets "there is no conversation in this chat yet". |
| AI content moderation | partial | partial | yes | `POST /ai/moderate` applies regex/pattern matching for phishing and toxicity and returns a verdict. The browser's `AIModerationModal` used to render a hardcoded `mockAuditLogs` array and never call the endpoint; it now calls the real route and shows the server's verdict (its sensitivity settings are still local-only). The mobile client calls the same route from `mobile/src/components/AIModerationSheet.tsx` and **moderates on send** as well (`AppContext.sendMessageAction`): the gate is `E2EEService.canSeal(chat)`, a classifier failure is skipped so the send continues, and a `DELETE` verdict refuses the send and **keeps the text** in the composer. The three levels mean what their labels say on both clients: **LOW** = phishing lures only, **MEDIUM** = + toxic language as a warning, **STRICT** = toxicity as a delete and every link flagged. |
| AI copilot in chat (`@ai` mention) | partial | partial | yes | The backend intercepts a `chat:send_message` whose **plaintext** starts with `@ai` and replies with `AIService.generateBotResponse` (keyword matching over the chat history). It reads `message.content_text`, which is empty for a sealed message. The browser therefore only triggers it in a **non-E2EE** chat — every chat created through `POST /chats/direct` is `is_e2ee = 1` (`ChatService.createDirectChat`), so in a new chat the browser seals the body and sends an empty `content`, and the server never sees the prefix. The **phone** offers the trigger explicitly (the attach menu's "Ask Aether AI" entry) and says plainly when the conversation is sealed that the server cannot see it. Both clients' limitation is the protocol, not the UI. |
| AI group topic suggestions | partial | yes | yes | `POST /ai/suggest-topics` scores the chat's own words for topic keywords. The browser calls it through `ApiService.suggestGroupTopics` and renders the tags in the header; the mobile client through `mobile/src/components/AITopicBar.tsx`. The fixed `#WebRTC / #Security / #MeshRelay / #Architecture` fallback is **gone** — the topics come from the text, and a chat whose only readable messages are **system notices** gets **no** topics (a greeting naming the group is not a conversation). |
| AI smart replies | partial | yes | yes | `GET /ai/smart-replies/:chatId` returns template strings chosen by keyword rules, and it answers `{ replies, reason }` — `reason` is one of `available`, `no_messages`, `unreadable`, `no_human_message`, `own_message`. The browser's reader was wrong (it declared `{ replies: string[] }`, so the pills **never appeared**) and is fixed. The mobile client calls the same route from `mobile/src/services/ai.service.ts` and refetches when an incoming message lands — the phone's own sends do not empty the bar. A quick reply on the phone **fills the composer** instead of sending straight away. An empty list is honest, and **the server says why**: both clients render the caption from the server's `reason` (a code → caption map per client), never from a client-side guess — a legacy bare array is tolerated (`reason = 'unknown'` → a neutral caption, never a false claim). |
| AI translation | partial | yes | yes | `POST /ai/translate` prefixes the text with the target-language tag (`[ES] …`) — it does not translate. The browser's `MessageArea` has a "translate" action that calls it (through both `translateMessage` and `translateText`, which hit the same endpoint). The mobile client has the same action in `MessageActionMenu` → `MessageBubble` → `mobile/src/components/AITranslateSheet.tsx`. |
| AI voice transcription | partial | yes | no | `POST /ai/transcribe-voice` returns a canned transcript. The browser calls it via `ApiService.transcribeVoice`; the mobile client **deliberately** has no entry point — a canned transcript is not a transcription. |
| File attachments | yes | yes | yes | `POST /media/upload` accepts any base64 payload with a MIME type. The browser attaches files from `MessageInput`; the mobile client from `mobile/src/services/documentPicker.service.ts` (`expo-document-picker` ~57.0.3, `getDocumentAsync` with **`copyToCacheDirectory: false`** — a cache copy of a document URI is what makes the unified `File` reader refuse it on some providers — read through the SDK 54+ `File.base64()`), then sends the same `type: 'FILE'` message with `media_metadata { file_name, mime_type, size }`. A cancelled pick is a quiet no-op and a refused upload leaves **no bubble**; the server's 50 MB / type limits are applied on the phone **before** the upload. The body is **empty** (an attachment has no text body to seal). **Driven on a real phone** (a vivo I2202, Expo Go SDK 57): the native picker dialog was opened and a real `content://` document was picked, uploaded and sent. Media is **not encrypted** (same as the browser). |
| Image and video attachments | yes | yes | yes | The same upload endpoint. The browser uploads from `MessageInput`; the mobile client uses `expo-image-picker` for images and videos. |
| Link previews | yes | yes | yes | `POST /links/preview` fetches and caches the page metadata. The browser renders it in `LinkPreview`; the mobile client in `mobile/src/services/linkPreview.service.ts` + `mobile/src/components/LinkPreviewCard.tsx`. |
| Voice notes | yes | yes | yes | The upload endpoint stores audio and an optional waveform. The browser records with `MediaRecorder` plus an `AudioContext` waveform; the mobile client with `expo-audio` (`mobile/src/services/voiceNote.service.ts` + `VoiceRecorder.tsx` / `VoiceNotePlayer.tsx`) and the same upload contract: `{ base64Data, fileName, mimeType, waveform }`, then `type: 'VOICE'` with `media_metadata { duration, waveform, mime_type, file_name }`. Media is **not encrypted**. **Re-verified 2026-12-07:** the phone records `audio/mp4` and the server had **refused** that type (*"File type not allowed: audio/mp4"*) — the browser never surfaced it, because the browser records `audio/webm`. The server now accepts `audio/mp4` / `audio/x-m4a` and **verifies the bytes** (`looksLikeMp4Audio` — an ISO-box signature check, so a renamed text file is still refused); the phone's copy of the allow-list follows it and `mobile/__tests__/voiceNoteService.test.ts` pins the two together. The voice note was recorded, uploaded and sent from the device (`msg_a3919b4cdd8e4e97`, 386 577 bytes) and renders as "0:24" with a play affordance. |
| Media retrieval | yes | yes | yes | `GET /media/:filename` and `GET /uploads/:filename`, both authenticated. The browser appends the bearer token to the media URL; the mobile client resolves the absolute URL from `api.getApiOrigin()`. |
| Media storage backend | yes | n/a | n/a | **Local disk is the free default**; `MEDIA_BACKEND=s3` points the uploads at any S3-compatible store (**MinIO** self-hosted, **Cloudflare R2** free tier) through a hand-written **SigV4** client (`backend/src/services/media-storage.service.ts`). The **authorisation rules did not change** — upload ownership plus shared-chat membership. There is still **no CDN**. The S3 backend was exercised against an in-process stub; no live bucket has been used. |

## Platform / experimental features

| Feature | Backend | Browser | Mobile | Notes |
| --- | --- | --- | --- | --- |
| Health, readiness and metrics | yes | n/a | n/a | `GET /health`, `GET /ready`, `GET /metrics`. |
| Honest load failures | n/a | yes | yes | A load that never reached the server is **not** an empty list. The mobile API layer raises a **typed** transport failure (`mobile/src/services/api.ts` — `ApiError` with `code = NETWORK_ERROR_CODE` = `'NETWORK_UNREACHABLE'` and `status === undefined`); `isTransportFailure` matches **that code only**, and the request body is serialized **before** the fetch so a body that cannot be serialized is not reported as "could not reach the server". The phone keeps the conversations and the messages it already has and shows *"Connection lost — this list may be out of date."* / *"Connection lost — the history may be out of date."* with a **Retry** (`mobile/src/components/LoadFailureNotice.tsx`); the browser says "Connection lost" + "Retry" too. The failures live in the app state (`chatsError`, `messageErrors` keyed by chat id) and are cleared when a load succeeds. **Driven on the phone**: with the adb tunnel removed the phone showed the notice and **no** "No chats yet". |
| In-app back navigation | n/a | n/a | yes | The **browser's** settings are a modal (`SettingsModal`), so it never has a dead end. The phone had one: the Android back gesture **left the app** from the chat screen and from the settings screen. `mobile/src/screens/SettingsScreen.tsx` takes an optional `onBack` and renders `testID="settings-back"` ("Back to chats") — without an `onBack` there is no back control, and the prop is what makes the control honest — and `mobile/src/navigation/AppNavigator.tsx` registers a `BackHandler` `hardwareBackPress` listener: it returns to the chat list from any nested screen and returns `false` at the root, so the platform still closes the app at the top. **Driven on the phone**: the visible control and the gesture both return to the chat list. |
| Capability notices with entry points | n/a | n/a | yes | A capability the build does not have must be explainable **where the user asks for it**. The phone's **direct-chat header** carries a call button (`open-call-notice`) that opens `CallUnavailableNotice` ("Calls are not available in this build" / "Calls need a custom development build" / the `react-native-webrtc` detail), and the **settings screen** carries a "Notifications → Push notifications — Not available in this build" row that opens `PushUnavailableNotice`. The chat-settings sheet states the push limitation next to the mute switch (the mute is still saved — the phone just does not promise to silence a notification it never had). The browser has the real capabilities, so it has no such notice. |
| History transfer between devices | yes | yes | yes | **Eleven routes**: `POST /history-transfer/initiate`, `POST /history-transfer/sign`, `POST /history-transfer/authorize`, `GET /history-transfer/status/:transferId`, `GET /history-transfer/list`, `GET /history-transfer/batches/:transferId`, `GET /history-transfer/batch/:transferId/:batchSeq`, `POST /history-transfer/batch/:transferId`, `POST /history-transfer/ack/:transferId`, `POST /history-transfer/cancel/:transferId`, `POST /history-transfer/complete/:transferId`. The server is the **challenge authority and the relay** and never holds a key that can open a batch: the two devices exchange a fresh ephemeral X25519 pair and derive `HKDF-SHA256(salt = transfer_id, IKM = X25519(...), info = "history-transfer-v1", 64 bytes)`, while their **Ed25519 identity keys authenticate** the exchange (both sign the server's challenge; the destination checks the source's signature against the identity key the directory publishes for that device). The batches are **AES-256-GCM** (`IV || ciphertext || tag`, AAD `transferId:batchSeq`) with `total_batches` inside the encrypted plaintext; 100 messages per batch. The browser drives it in `HistoryTransferModal` and the phone in `HistoryTransferSheet` (`mobile/src/components/HistoryTransferSheet.tsx`, entered from the settings screen) — both **paste a code** instead of pretending to scan a device, and both show a **fingerprint** (ten groups of five digits over `transferId:challenge`) to compare out of band. A body this device could not open is **left out of the export and counted** rather than shipped as a placeholder. The pairing step is manual by design: there is no QR scanner in this build. |
| Federation / Matrix bridge | partial | partial | partial | `GET /federation/status` is served by `FederationBridgeService.getBridgeStatus()`, which reports **the truth**: `enabled: false`, `federationConnected: false`, `syncedEventsCount: 0`, `lastSyncTime: null` and a note saying no homeserver or gateway is configured. No bridge exists and no event is actually synced — but nothing claims otherwise any more. `relayToMatrix` stays as the seam a real bridge would implement and returns `{ success: false, reason: ... }` with a warning, not a fake success. The browser's `FederationBridgeModal` renders the server's answer, and the phone's `FederationSheet` (`mobile/src/components/FederationSheet.tsx`) renders it too — a `null` reads as "Not configured" (never a zero), the server's note is repeated verbatim, and an answer that is not the promised shape is a **failure** rather than an unconfigured bridge. |
| Live wallpaper / cosmetic animations | n/a | yes | no | Purely local to the browser: `LiveWallpaper` renders CSS-animated particles from `wallpaper.service` and stores the choice in `localStorage`. Nothing about it touches the server. |
| Mesh / BLE / LoRa transport | no | no | no | There is **no backend route** for mesh transport. `client/src/services/mesh.ts` declares `MESH_TRANSPORT_AVAILABLE = false`: the Web Bluetooth and Web Serial prompts are real, but the service invents no peers, `relayPacket` logs that "no radio transport is implemented", and the packet never leaves the tab. The radar modal reports the real scan outcome (`unsupported`, `cancelled`, `no-transport`) instead of a fake device, and the mesh and LoRa modals carry an experimental banner. The mobile client has no mesh code. |
| Multi-device QR pairing | no | no | no | No pairing route exists on the server, and there is no QR scan any more — the browser's `MultiDeviceLinkModal` now lists the **real** devices instead of simulating a scan (locally generated token, 1.5-second timer, fake success screen). Real device linking happens implicitly through `POST /devices` and `install_id`, not through this dialog. |
| Stories | no | no | no | **No story route, table or service exists on the backend.** The browser used to render a hardcoded `DEMO_STORIES` array of stock images in `StoriesBar`; that component was **deleted**. The mobile client has no stories feature. |
| WebRTC voice and video calls | yes | yes | no | The backend carries the five `webrtc:*` frames and hands out TURN credentials from `GET /turn-credentials` — **real coturn HMAC-SHA1 credentials** from the shared secret, with the managed Metered API **optional** (`METERED_API_KEY`; the bundled coturn is the free default and was already in `docker-compose.coturn.yml`). The browser implements the full call flow in `WebRTCManager`. **The mobile client cannot make calls**: `react-native-webrtc` is a native module that Expo Go does not include, so it needs a custom development build (or a release build) with that module added before any call UI can exist. The phone is honest about it (`mobile/src/services/calls.service.ts` → `CALLS_UNSUPPORTED`, `mobile/src/components/CallUnavailableNotice.tsx`) — it shows the notice, never a fake call screen. |

## The honest gaps

- **The phone has no push notifications.** The mobile client calls the real push routes and reports
  the real error codes, but `expo-notifications` is absent and Expo Go does not deliver remote push
  on Android, so the capability is unavailable and the phone says so. Separately, the backend itself
  is inert until `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` are set — otherwise it
  answers `provider_not_configured`. The blocker is a native dependency and a custom build.

- **Mobile calls are impossible in Expo Go.** `react-native-webrtc` is a native module and Expo Go
  does not bundle it. The blocker is a custom development build (or a release build) with
  `react-native-webrtc` added; until then there is no call UI to write against, and the phone shows
  an honest notice instead.

- **Phone sign-in by code exists on both clients now, but the code still has to reach a mailbox or a
  handset.** The backend exposes `POST /auth/request-otp` and `POST /auth/verify-otp`, the browser
  offers them in `AuthModal`, and the phone has its own phone-or-email mode
  (`mobile/src/services/otp.service.ts` + `mobile/src/screens/LoginScreen.tsx`). What is **not**
  proven is the last mile: a real mailbox only receives the code with a live SMTP account, and a
  handset only with a live SMS provider — so the delivery path is untested end to end (see "Real
  one-time-code delivery is unproven" below).

- **The phone has the AI surface now; what it cannot do is read a sealed chat.** The phone calls the
  same routes the browser does — smart replies, summary, moderation (plus moderation-on-send),
  translation, semantic search, group topics and the `@ai` trigger. The remaining limit is the
  protocol: the server stores ciphertext, so it cannot derive anything from a sealed conversation,
  and the phone says so on the screen instead of pretending.

- **The `@ai` copilot cannot fire inside a sealed chat — on either client.** The backend detects the
  trigger in the plaintext of `chat:send_message`, but both clients seal the body and send an empty
  `content`, so the server never sees the `@ai` prefix. The browser reaches it only in a non-E2EE
  chat (the seeded `chat_alice_bob_101`); every chat created through `POST /chats/direct` is
  `is_e2ee = 1`. The phone offers the trigger explicitly and states the limit. The blocker is a
  design mismatch between the trigger and the E2EE send path.

- **Every AI endpoint is deterministic string manipulation, not a model.** `POST /ai/summarize` picks
  sentences by keyword clusters, `GET /ai/smart-replies/:chatId` returns template strings,
  `POST /ai/translate` only prefixes the text with `[ES]`-style tags, `POST /ai/transcribe-voice` and
  `POST /ai/call-summary` return canned text, and `POST /ai/moderate` is regex matching. The blocker
  is that no model provider is wired in at all.

- **The phone has the channel dashboard now; what it cannot do is count more than the server does.**
  `mobile/src/components/ChannelAnalyticsSheet.tsx` shows the same real numbers the browser's
  `ChannelAdminDashboardModal` shows. A view is a **read**, not a unique reader, and a channel nobody
  opened has no views at all — the sheet says how each figure is counted rather than implying more
  precision than the data has.

- **The federation bridge is a status page, and it says so.** `GET /federation/status` answers
  `enabled: false`, `federationConnected: false`, `syncedEventsCount: 0` and `lastSyncTime: null`,
  with a note naming the protocols the bridge is *planned* for. `relayToMatrix` returns
  `{ success: false, reason: ... }` and logs the drop. The browser modal renders that answer
  verbatim, and so does the phone's `FederationSheet`. The blocker is unchanged: no protocol adapter
  (Matrix or otherwise) has been implemented.

- **The history transfer has been driven on the real phone.** The flow is implemented on both clients and
  the server (see the row above), the browser's half was proven against the **running backend** with a
  live end-to-end probe — two real devices with real libsignal Ed25519 identity keys, the whole protocol,
  27 checks green — and the **phone's** half was driven on a **second Android device** (a **V2146**,
  `adb -s 1378543485000NN`, Expo Go SDK 57) in all three directions: the phone as the **source**, the
  phone as the **destination** against another account, and a **same-account** run that proved a
  recovered body is **visible** in the chat list and in the message bubble. The device run also closed
  three defects the suites could not see — the "Bundle Splitting — Metro disconnected" crash, the
  imported body being silently dropped by the local cache, and the imported body being invisible
  because the chat list and an open conversation are server-driven. The remaining limits are the
  **manual pairing** (there is no QR scanner in this build). The phone's **settings screen back
  control** — which was a dead end while the gesture left the app — is **fixed** (see the
  *In-app back navigation* row).

- **Mesh and LoRa transport do not move a byte.** The browser service says so outright
  (`MESH_TRANSPORT_AVAILABLE = false`), the radar modal reports the real scan outcome instead of a
  fake device, and `relayPacket` logs that no radio transport is implemented. The blocker is
  unchanged: no GATT characteristic write and no Meshtastic serial frame protocol, and no backend
  route for mesh traffic.

- **Stories are entirely fabricated server-side.** There is still no story table, service or route;
  the browser's constant array of stock images was removed. The blocker is that the whole feature is
  unimplemented server-side.

- **There is no QR device-pairing protocol.** The browser's real multi-device support is the
  server-allocated device id plus `install_id`, not a pairing scan; the dialog that used to
  simulate one now lists the real devices. The blocker is a missing pairing protocol.

- **Editing and scheduling are refused inside a sealed chat.** The `chat:edit_message` frame and
  the scheduled-message queue both carry plaintext; the phone refuses both in a chat it can seal,
  and the browser's edit frame is plaintext too. Forwarding is not affected — the client re-seals a
  fresh ciphertext per destination. The blocker is that the edit and schedule protocols have no
  encrypted payload.

- **Real one-time-code delivery is unproven.** The OTP path now has **two channels**: **email over
  SMTP** (the free default — `EMAIL_PROVIDER=smtp`, the server's own hand-written client) and SMS
  through `webhook` (free) or `test`; `twilio`/`vonage` are **paid and optional**. The server refuses
  `SMS_PROVIDER=none` and the test provider in production — and a provider that cannot even be
  created now **deletes the stored code and the resend cooldown**, so a code that was never sent can
  never sign someone in. What is **not** proven is the last mile: **no real mailbox has received a
  code** (the SMTP client was exercised against an in-process mail server) and **no real handset has
  received an SMS**. The blocker is an end-to-end trial against a live mail server or carrier, not a
  paid provider.

- **Group sender-key wraps are unsigned.** A malicious server can substitute a wrap under another
  member's `sender_id`, and the client cannot detect it. The blocker is that the wrap is not signed
  by the sender's identity key — the format would have to change before a client could verify it.

- **A message to a peer that has not published its pre-key bundle is refused after 30 seconds.** The
  browser client waits for the peer's bundle (re-reading it every 2 s) and then fails the send with
  *"The recipient has not published encryption keys yet — message not sent"*. The wait is deliberately
  bounded: the alternative was a promise that never settled, and the message was **lost without a
  trace** (no bubble, no error, no report, and the composer's text was already gone). The blocker is
  that a peer has to publish its keys before it can be written to; the client's own keys are published
  at connect, so this only affects a peer that never completed a handshake.

- **A message that arrives before its Signal session exists is retried for a bounded window (~3.4 s),
  and not beyond.** A plain message (type 1) can only be opened after the pre-key message (type 3)
  that establishes the session, and the two travel as separate frames — the socket hands a frame to
  its handler without waiting, so the two opens can reach the cipher in either order. The open is
  now retried (200/400/800/1000/1000 ms) with the wait outside the session queue, so the pre-key
  message waiting behind it is still processed. If the session still has not arrived when the
  schedule is exhausted, the bubble stays *"[Unable to decrypt this message]"*. The blocker is that
  there is no durable "the session is late" signal — the server could acknowledge a session before
  delivering the first plain message, or the client could queue the body until the session exists.

- **"Views in the last 24 hours" means "views of posts published in the last 24 hours".** The view
  counter is a plain Redis integer with no timestamp, so the server cannot say *when* a post was
  viewed; `analytics.service.ts` documents this and buckets by the hour the post was published. The
  blocker is that view events are counted, not timestamped.

- **The Docker stack has never been started.** The `Dockerfile` and the Compose files are correct by
  inspection and by the deployment-configuration gate (`npm run verify:deploy` — **46** file-level
  checks
  plus 4 production-seed scenarios), but **Docker is not installed on the development machine**, so the
  image build, the container start-up and the Redis wiring are unverified. The deployment path was
  audited and four real defects were fixed (an auto-loaded `docker-compose.override.yml` that pinned a
  development TURN secret, the demo accounts being seeded into production, the AI bot having a
  password, and local `.env` files entering the build context) — see `QA_REPORT.md` §
  "Cloud-deployment audit — 2026-12-01". The blocker is that the stack has to be started once on the
  target host and `/api/health` checked before a domain points at it.

- **A production deployment needs a reverse proxy, a one-time-code channel and a TURN server.** The
  image serves the browser client, `/api` and `/ws` from one Express process, so TLS belongs in front
  of it (nginx/Caddy/Traefik). **None of the three needs a paid service**: the one-time code goes
  **by email over SMTP** (`EMAIL_PROVIDER=smtp` — the server's own client; `SMS_PROVIDER` is
  optional and `twilio`/`vonage` are paid-only), push is **VAPID Web Push** (free by definition —
  the old "FCM/APNs credentials" framing was wrong; the *mobile* blocker is a custom build), media
  lives on **local disk** by default with an **S3-compatible** backend optional
  (`MEDIA_BACKEND=s3` — MinIO or Cloudflare R2, both free tiers), and TURN is the **bundled coturn**,
  included explicitly with
  `docker compose -f docker-compose.yml -f docker-compose.coturn.yml up -d` (`METERED_API_KEY` is
  optional). What a deployment still needs from the operator: a TLS terminator, an SMTP account (or
  a free SMS webhook), the VAPID trio for push, and the coturn secret shared by the backend and
  coturn.
