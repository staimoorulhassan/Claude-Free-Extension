import { describe, it, expect } from 'vitest';
import { BOTTOM_SLACK, distanceFromBottom, isAtBottom, nextPinned } from './scrollPin';

const box = (scrollTop: number, scrollHeight = 1000, clientHeight = 400) => ({
  scrollTop,
  scrollHeight,
  clientHeight,
});

describe('distanceFromBottom', () => {
  it('measures the gap below the viewport', () => {
    expect(distanceFromBottom(box(0))).toBe(600);
    expect(distanceFromBottom(box(600))).toBe(0);
  });

  it('never reports a negative gap for an over-scrolled box', () => {
    // Elastic/rubber-band scrolling and sub-pixel layout both overshoot.
    expect(distanceFromBottom(box(640))).toBe(0);
  });
});

describe('isAtBottom', () => {
  it('allows slack so a rounded-off pixel does not unpin', () => {
    expect(isAtBottom(box(600 - BOTTOM_SLACK))).toBe(true);
    expect(isAtBottom(box(600 - BOTTOM_SLACK - 1))).toBe(false);
  });

  it('treats a box shorter than its viewport as bottomed out', () => {
    expect(isAtBottom(box(0, 200, 400))).toBe(true);
  });
});

describe('nextPinned', () => {
  const input = (over: Partial<Parameters<typeof nextPinned>[0]> = {}) =>
    nextPinned({ pinned: true, movedUp: false, atBottom: true, isSelfScroll: false, ...over });

  it('keeps following while the reader stays at the bottom', () => {
    expect(input()).toBe(true);
  });

  it('unpins as soon as the reader scrolls up', () => {
    expect(input({ movedUp: true, atBottom: false })).toBe(false);
  });

  it('re-pins when the reader scrolls back down', () => {
    expect(input({ pinned: false })).toBe(true);
  });

  it('stays unpinned while the reader is parked above the bottom', () => {
    expect(input({ pinned: false, atBottom: false })).toBe(false);
  });

  it('ignores our own follow-scroll in both directions', () => {
    // A follow-scroll reports atBottom: true, which would otherwise re-pin a
    // reader who had just scrolled away.
    expect(input({ pinned: false, isSelfScroll: true })).toBe(false);
    expect(input({ pinned: true, isSelfScroll: true, movedUp: true, atBottom: false })).toBe(true);
  });

  it('tolerates a small upward nudge inside the slack zone', () => {
    expect(input({ movedUp: true, atBottom: true })).toBe(true);
  });
});
