import { describe, expect, it } from '@jest/globals';
import {
  FOLLOW_THRESHOLD_PX,
  decideScroll,
  isFollowing,
} from '../src/services/conversationScroll';

/**
 * The conversation list must not yank the reader around.
 *
 * The phone found it on the device: scrolling up through a long
 * conversation loaded the older pages, and the reader was thrown back to
 * the newest message every time — the scroll anchor was lost the moment
 * the content around the reader changed (the older page was prepended, the
 * "Load older messages" button disappeared when the oldest page was
 * reached).
 *
 * The policy is a pure function, so it is pinned down here rather than on a
 * device: the screen only carries the refs and applies the decision.
 */

describe('is the reader following the conversation', () => {
  it('says yes at the newest message', () => {
    expect(
      isFollowing({ contentOffset: 700, contentSize: 1000, layoutMeasurement: 300 }),
    ).toBe(true);
  });

  it('says yes within the slack below the newest message', () => {
    expect(
      isFollowing({
        contentOffset: 700 - FOLLOW_THRESHOLD_PX,
        contentSize: 1000,
        layoutMeasurement: 300,
      }),
    ).toBe(true);
  });

  it('says no when the reader has scrolled up to read the history', () => {
    expect(
      isFollowing({ contentOffset: 0, contentSize: 1000, layoutMeasurement: 300 }),
    ).toBe(false);
  });
});

describe('where the list goes when its content changes', () => {
  const base = {
    anchor: null,
    prepending: false,
    following: false,
    previousHeight: 1000,
    height: 1000,
    currentOffset: 400,
  };

  it('puts the reader back where they were when an older page is prepended', () => {
    const decision = decideScroll({
      ...base,
      anchor: { offset: 400, height: 1000 },
      prepending: true,
      height: 1600,
    });

    // The content grew by 600 above the reader, so the offset grows by the
    // same amount and the same message stays under the reader's eyes.
    expect(decision).toEqual({ kind: 'offset', offset: 1000 });
  });

  it('leaves the list alone when a prepend did not make it taller', () => {
    const decision = decideScroll({
      ...base,
      anchor: { offset: 400, height: 1000 },
      prepending: true,
      height: 1000,
    });

    expect(decision).toEqual({ kind: 'none' });
  });

  it('goes to the newest message when the reader is following it', () => {
    const decision = decideScroll({
      ...base,
      following: true,
      height: 1200,
    });

    expect(decision).toEqual({ kind: 'end' });
  });

  it('keeps the message in view when the content shrinks above the reader', () => {
    // The "Load older messages" button disappears when the oldest page is
    // reached: the content above the reader gets shorter by 60.
    const decision = decideScroll({
      ...base,
      previousHeight: 1000,
      height: 940,
      currentOffset: 400,
    });

    expect(decision).toEqual({ kind: 'offset', offset: 340 });
  });

  it('keeps the message in view when something below the reader grows', () => {
    const decision = decideScroll({
      ...base,
      previousHeight: 1000,
      height: 1300,
      currentOffset: 400,
    });

    expect(decision).toEqual({ kind: 'offset', offset: 700 });
  });

  it('does nothing when the content did not change', () => {
    expect(decideScroll(base)).toEqual({ kind: 'none' });
  });
});
