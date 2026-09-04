/**
 * Scroll-pin state for the chat log.
 *
 * The panel should follow streamed output while the reader is sitting at the
 * bottom, and stop the moment they scroll up to re-read something. A log that
 * yanks itself back down mid-read is worse than one that never follows at all,
 * which is why this is a pin rather than an unconditional scrollIntoView.
 *
 * The decision is kept pure so it can be tested without a DOM; useScrollPin
 * owns the listeners and the actual scrolling.
 */

/** Distance from the bottom still counted as "at the bottom", in px. */
export const BOTTOM_SLACK = 32;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function distanceFromBottom(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.scrollTop - m.clientHeight);
}

export function isAtBottom(m: ScrollMetrics, slack: number = BOTTOM_SLACK): boolean {
  return distanceFromBottom(m) <= slack;
}

export interface PinInput {
  /** Current pin state. */
  pinned: boolean;
  /** This scroll event moved the viewport up. */
  movedUp: boolean;
  /** The viewport is within BOTTOM_SLACK of the bottom. */
  atBottom: boolean;
  /** The event came from our own follow-scroll, not from the reader. */
  isSelfScroll: boolean;
}

/**
 * Clause order is load-bearing:
 *
 * - a self-scroll must never change the pin, or every followed token would
 *   re-decide the state we just acted on;
 * - reaching the bottom always re-pins, so scrolling back down resumes
 *   following without a button;
 * - `movedUp` is checked last so a small upward nudge inside the slack zone
 *   stays pinned.
 */
export function nextPinned({ pinned, movedUp, atBottom, isSelfScroll }: PinInput): boolean {
  if (isSelfScroll) return pinned;
  if (atBottom) return true;
  if (movedUp) return false;
  return pinned;
}
