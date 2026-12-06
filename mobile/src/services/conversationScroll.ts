/**
 * Where the conversation list should scroll when its content changes.
 *
 * The phone shows a conversation the way a chat should: the newest message at
 * the bottom, and the reader is pulled there **only when they are already
 * following it**. A reader who has scrolled up to read the history must not
 * be yanked back by something that changes the content around them:
 *
 *  - an older page being prepended (the content grows above them),
 *  - the "Load older messages" button disappearing when the oldest page is
 *    reached (the content shrinks above them),
 *  - a picture finishing its load (the content grows below them).
 *
 * The policy is a pure function so it can be pinned down by a test without a
 * device: the screen only carries the refs and applies the decision.
 */

/**
 * How close to the newest message still counts as "following".
 *
 * A little slack, so a reader who is at the bottom but nudged up by a few
 * pixels is still treated as following — and a reader who has scrolled up to
 * read the history is not.
 */
export const FOLLOW_THRESHOLD_PX = 80;

/** The geometry a scroll event reports. */
export type ScrollGeometry = {
  /** The current viewport offset. */
  contentOffset: number;
  /** The height of the whole content. */
  contentSize: number;
  /** The height of the visible window. */
  layoutMeasurement: number;
};

/**
 * Is the reader still at the newest message?
 *
 * The distance to the bottom of the content is what answers it.
 */
export function isFollowing(geometry: ScrollGeometry): boolean {
  const distanceFromBottom =
    geometry.contentSize - (geometry.contentOffset + geometry.layoutMeasurement);
  return distanceFromBottom <= FOLLOW_THRESHOLD_PX;
}

/** What the list knows when its content size changed. */
export type ContentChange = {
  /**
   * Where the viewport was when the older page was requested — `null` when
   * no older page is on its way.
   */
  anchor: { offset: number; height: number } | null;
  /** True while an older page is on its way. */
  prepending: boolean;
  /** True when the reader is at the newest message. */
  following: boolean;
  /** The content height before the change. */
  previousHeight: number;
  /** The content height after the change. */
  height: number;
  /** The current viewport offset. */
  currentOffset: number;
};

/** What the list should do about it. */
export type ScrollDecision =
  /** Leave the viewport where it is. */
  | { kind: 'none' }
  /** Go to the newest message. */
  | { kind: 'end' }
  /** Go to this offset. */
  | { kind: 'offset'; offset: number };

/**
 * Decide where the list goes after its content changed.
 *
 * Three cases, in order:
 *
 *  1. **An older page was prepended.** The viewport is put back where it
 *     was: the content grew above the reader by the difference, so the
 *     offset grows by the same amount and the same message stays under the
 *     reader's eyes.
 *  2. **The reader is following.** A new message (or a taller bubble) takes
 *     them to the newest message — that is what they are following.
 *  3. **The reader is reading the history.** The content moved around them,
 *     so the offset is shifted by the same amount the content moved. The
 *     message they were looking at stays exactly where it was.
 */
export function decideScroll(change: ContentChange): ScrollDecision {
  const { anchor, prepending, following, previousHeight, height, currentOffset } = change;

  if (anchor && prepending) {
    const grew = height - anchor.height;
    if (grew <= 0) return { kind: 'none' };
    return { kind: 'offset', offset: anchor.offset + grew };
  }

  if (following) return { kind: 'end' };

  const delta = height - previousHeight;
  if (delta === 0) return { kind: 'none' };
  return { kind: 'offset', offset: currentOffset + delta };
}
