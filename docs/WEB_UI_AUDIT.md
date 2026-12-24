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

The client build succeeded and 195 client tests passed. The compact account
switcher test passed in Chromium, Firefox and Linux WebKit. A focused WebKit
run passed 16 of 16 without retries, including the complete incognito suite,
account switching, group creation, fan-out, replies, simultaneous groups and
second-session chat list sync. These results are from focused reruns after
the earlier full WebKit run had four timeouts in 86 tests.

## Limits

An isolated render can show a collapsed control or an empty list. It does
not exercise every nested action, theme, error response, assistive technology
or real device. Browser tests use the locally built app. Live provider
delivery, physical microphones and cameras, Apple hardware and deployed
Azure behavior are outside this review.
