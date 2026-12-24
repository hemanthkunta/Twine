# Twine web UI review

## What was reviewed

The audit covered the 48 TSX files under `client/src/components`. A local
Chromium gallery rendered each with sample data at 320 × 568 and 1280 × 760.
The four two-factor modes brought the total to 102 views. Existing screen
captures provided context for the assembled app. The gallery used synthetic
media, reduced motion and local responses. It checked visible controls for
horizontal overflow and missing names, including titles and placeholders as
fallbacks. That check alone cannot establish screen reader usability.

| Area | Component files |
| --- | --- |
| Access and install | AccountDialog, AuthModal, AndroidDownload, TwoFactorModal |
| Profile and devices | SettingsModal, MultiDeviceLinkModal, HistoryTransferModal, SafetyNumberModal |
| Navigation | ChatList, ChatHeader, MobileBottomNav, GlobalSearchModal, NewChatModal |
| Conversation | MessageArea, MessageInput, ThreadModal, ForwardMessageModal, ScheduledMessagesModal, DisappearingTimerModal, OutboxReview, LinkPreview |
| Groups and polls | CreateGroupModal, GroupMembersModal, ChannelAdminDashboardModal, CreatePollModal, PollCard |
| Calls and recordings | WebRTCManager, GroupRoom, CallSummaryModal, VideoNoteRecorder, VoiceRecorder |
| Shared work and tools | Board, LiveNote, Sketch, QualityTransfer, LocalBotPanel, LocalTranslation, AIAssistantBar, AIModerationModal |
| Connectivity | FederationBridgeModal, LoRaBridgeModal, MeshRadarModal |
| Identity and appearance | BlowingHeartLogo, TwineGlowingLogo, LiveWallpaper, UserAvatar, UserStatusBadge, StatusTicks |

## Findings and regression checks

- At 320 × 568 the account switcher's close button overlapped Phone or Email.
  The header reserves space above the tabs, or beside them in landscape.
  The compact browser test checks both rectangles, selects the phone tab
  and closes the dialog at 667 × 320.
- Several icon buttons had no text alternative. Dialog dismissal, cancelling
  a history transfer, cancelling an edit or reply and sending a thread reply
  now have action names. The poll close button has a render test.
- Profile labels now focus their corresponding controls. Keyboard focus
  outlines sit inside controls so scrolling panels do not clip them.
- The web install action remains separate from the Android download.
  The latter stays unavailable without approved release metadata.
- The standalone project dashboard now has a responsive fallback when the
  external styling script is unavailable. With network requests blocked,
  its loading view had zero horizontal overflow at 320 and 1280 pixels.
- The WebKit group tests now sign in independent users concurrently and
  use smaller, reduced-motion contexts for three or more WebKit peers.
  Two installations of the same account still register in order. The login
  helper passes the timeout as an option and bounds error collection.
  Both encryption suites sign in during setup so a filtered group test also
  starts with authenticated users.

## Local verification

The local production build passed the full browser gate (`tests/agents`
and `tests/web-auth-ui.spec.ts`) on each engine. The final runs were
Chromium 88/88, Firefox 88/88 and Linux WebKit 88/88. Each result comes
from a complete run. Earlier interrupted and failed runs are excluded.

The new narrow-screen test selects all six themes, checks the active
document theme and pressed state, then reloads with Arctic Snow Light.
It also checks that rejected profile edits remain in the form and that
blocked users and sessions distinguish failed requests from empty lists.
Retry must clear the error after a successful response. The WebKit run
exposed a service worker bypassing a simulated failure. The test now
blocks service workers and edits a bio to avoid renaming a shared fixture.
Firefox passed before that test isolation change on the same app build.

The settings handler now applies the selected theme to the page. When
storage is unavailable the selection lasts for the current page only.
The local test proxy uses a fresh upstream connection for login. Composer
tests target the text field directly and still verify the exact sent text.

## Limits

An isolated render can show a collapsed control or an empty list. It does
not exercise every nested action, theme, error response, assistive technology
or real device. Browser tests use the locally built app. Live provider
delivery, physical microphones and cameras, Apple hardware and deployed
Azure behavior are outside this review.
