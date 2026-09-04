import { useEffect, useRef } from 'react';
import { isAtBottom, nextPinned } from '../lib/scrollPin';

/**
 * Keeps a scroll container stuck to its bottom while the reader is there, and
 * lets go the moment they scroll up.
 *
 * Streaming grows the last message in place, so message count is the wrong
 * trigger — the content's height is the signal, which is what the observers
 * below watch. `resetKey` re-pins on a deliberate context change (switching
 * conversations), where the previous pin state is no longer meaningful.
 *
 * Returns the ref to attach to the scrolling element.
 */
export function useScrollPin<T extends HTMLElement>(resetKey?: unknown) {
  const ref = useRef<T>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  /** True while our own scrollTo is still settling; see nextPinned. */
  const selfScroll = useRef(false);

  useEffect(() => {
    const box = ref.current;
    if (!box) return;

    const follow = () => {
      if (!pinned.current) return;
      selfScroll.current = true;
      // The stylesheet sets scroll-behavior: smooth for user-driven jumps; an
      // animated scroll per streamed token would queue up and stutter, so this
      // one is explicitly instant.
      box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
      lastTop.current = box.scrollTop;
      // The scroll event lands in a later task than the assignment.
      requestAnimationFrame(() => {
        selfScroll.current = false;
      });
    };

    const onScroll = () => {
      const top = box.scrollTop;
      // 1px of tolerance: sub-pixel layout reports jitter as movement.
      const movedUp = top < lastTop.current - 1;
      lastTop.current = top;
      pinned.current = nextPinned({
        pinned: pinned.current,
        movedUp,
        atBottom: isAtBottom(box),
        isSelfScroll: selfScroll.current,
      });
    };

    box.addEventListener('scroll', onScroll, { passive: true });
    const mo = new MutationObserver(follow);
    mo.observe(box, { childList: true, subtree: true, characterData: true });
    // Panel resizes and lazily-loaded images reflow without mutating the tree.
    const ro = new ResizeObserver(follow);
    ro.observe(box);

    follow();
    return () => {
      box.removeEventListener('scroll', onScroll);
      mo.disconnect();
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    pinned.current = true;
    const box = ref.current;
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
  }, [resetKey]);

  return ref;
}
