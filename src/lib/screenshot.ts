/**
 * Screenshot size budgeting (spec 002 FR-009…FR-012, AD-3). Two independent
 * budgets, both taken from the official Claude-for-Chrome build:
 *
 * - **dimensions** — `budgetFor` picks the largest size that costs no more than
 *   1568 image tokens and has no side longer than 1568 px.
 * - **bytes** — `captureBudgeted` walks the JPEG quality ladder until the base64
 *   payload fits under the API's 1_398_100-char image limit.
 *
 * Every chrome API is injected, so vitest drives the whole module without a
 * browser and background.ts keeps ownership of the actual capture calls.
 */

/** Hard cap the API puts on a single base64 image payload. */
export const MAX_BASE64_CHARS = 1_398_100;
/** One image token per 28x28 px tile. */
export const PX_PER_TOKEN = 28;
/** No side of a sent image may exceed this. */
export const MAX_TARGET_PX = 1568;
/** Token budget for one screenshot — the binding constraint for square-ish
 * viewports (39x39 tiles = 1092 px a side). */
export const MAX_TARGET_TOKENS = 1568;

/** JPEG quality ladder, as 0–1 fractions (`toChromeQuality` converts to 0–100). */
export const INITIAL_QUALITY = 0.85;
export const QUALITY_STEP = 0.05;
export const MIN_QUALITY = 0.1;

/** Below this a capture is almost certainly the blank frame Chrome hands back
 * right after a scroll — the v3.9.6 defect that made the CDP path necessary. */
export const MIN_USABLE_BASE64_CHARS = 1000;

export interface Dimensions {
  width: number;
  height: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** `chrome.tabs.captureVisibleTab` wants an integer 0–100, not a fraction. */
export function toChromeQuality(quality: number): number {
  return Math.max(1, Math.min(100, Math.round(quality * 100)));
}

function tilesFor(px: number): number {
  return Math.floor((px - 1) / PX_PER_TOKEN) + 1;
}

/** Image tokens a given size costs. */
export function tokenCost(size: Dimensions): number {
  return tilesFor(size.width) * tilesFor(size.height);
}

function withinBudget(size: Dimensions): boolean {
  if (size.width > MAX_TARGET_PX || size.height > MAX_TARGET_PX) return false;
  return tokenCost(size) <= MAX_TARGET_TOKENS;
}

function isPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * The largest size within both budgets that keeps the source aspect ratio.
 * Returns the input untouched when it already fits — screenshots are never
 * upscaled. Landscape is solved by binary search on width; portrait is the same
 * problem transposed (swap, solve, swap back).
 */
export function budgetFor(width: number, height: number): Dimensions {
  if (!isPositive(width) || !isPositive(height)) return { width: 0, height: 0 };

  const w = Math.round(width);
  const h = Math.round(height);
  if (h > w) {
    const flipped = budgetFor(h, w);
    return { width: flipped.height, height: flipped.width };
  }
  if (withinBudget({ width: w, height: h })) return { width: w, height: h };

  const heightFor = (candidateWidth: number): number =>
    Math.max(1, Math.round((candidateWidth * h) / w));

  let low = 1;
  let high = w;
  let best: Dimensions = { width: 1, height: heightFor(1) };
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate: Dimensions = { width: mid, height: heightFor(mid) };
    if (withinBudget(candidate)) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * The next quality to retry at, or `null` when retrying cannot help — either the
 * payload already fits or `currentQuality` is already at the floor. Callers check
 * the size first, so a `null` after an oversized capture means "ladder
 * exhausted", never "good enough".
 */
export function chooseQuality(base64Length: number, currentQuality: number): number | null {
  if (base64Length <= MAX_BASE64_CHARS) return null;
  const next = round2(currentQuality - QUALITY_STEP);
  return next >= MIN_QUALITY ? next : null;
}

/** Accepts either a bare base64 string or a full `data:image/...;base64,` URL. */
export function stripDataUrl(raw: string): string {
  if (!raw.startsWith('data:')) return raw;
  const comma = raw.indexOf(',');
  return comma === -1 ? '' : raw.slice(comma + 1);
}

export interface CaptureDeps {
  /** Primary path — `chrome.tabs.captureVisibleTab`. Takes a 0–1 quality
   * fraction (use `toChromeQuality` at the call site). May return a data URL, and
   * resolves `null` when Chrome declines the capture. */
  captureVisibleTab: (quality: number) => Promise<string | null>;
  /** v3.9.6 blank-screenshot fallback — CDP `Page.captureScreenshot` with **no**
   * clip. Only consulted when the primary path throws or returns a blank frame;
   * the order matters, CDP-first regressed real pages to grey. */
  cdpCapture?: (quality: number) => Promise<string | null>;
}

export type BudgetedCapture =
  | {
      ok: true;
      /** Bare base64 JPEG, guaranteed <= MAX_BASE64_CHARS. */
      data: string;
      mediaType: 'image/jpeg';
      /** Quality it finally succeeded at, as a 0–1 fraction. */
      quality: number;
      via: 'captureVisibleTab' | 'cdp';
    }
  | { ok: false; error: string };

interface Attempt {
  data: string;
  via: 'captureVisibleTab' | 'cdp';
}

async function callCapture(
  fn: (quality: number) => Promise<string | null>,
  quality: number,
): Promise<string> {
  try {
    return stripDataUrl((await fn(quality)) ?? '');
  } catch {
    return '';
  }
}

/** captureVisibleTab, then CDP when that frame came back blank or failed. Falls
 * back to the longest non-empty payload seen so a small-but-real screenshot is
 * still returned rather than dropped. */
async function captureOnce(deps: CaptureDeps, quality: number): Promise<Attempt | null> {
  const primary = await callCapture(deps.captureVisibleTab, quality);
  if (primary.length >= MIN_USABLE_BASE64_CHARS) {
    return { data: primary, via: 'captureVisibleTab' };
  }

  if (deps.cdpCapture) {
    const cdp = await callCapture(deps.cdpCapture, quality);
    if (cdp.length >= MIN_USABLE_BASE64_CHARS) return { data: cdp, via: 'cdp' };
    if (cdp.length > primary.length) return { data: cdp, via: 'cdp' };
  }
  return primary.length > 0 ? { data: primary, via: 'captureVisibleTab' } : null;
}

/**
 * Captures at 0.85 and steps down the ladder until the payload fits, so an
 * oversized image is never handed to the API (FR-011). Returns `{ ok: false }`
 * when the capture failed outright or the ladder ran out at 0.1.
 */
export async function captureBudgeted(deps: CaptureDeps): Promise<BudgetedCapture> {
  let quality = INITIAL_QUALITY;

  for (;;) {
    const attempt = await captureOnce(deps, quality);
    if (!attempt) {
      return { ok: false, error: 'Screenshot capture failed — no image data was returned.' };
    }
    if (attempt.data.length <= MAX_BASE64_CHARS) {
      return { ok: true, data: attempt.data, mediaType: 'image/jpeg', quality, via: attempt.via };
    }

    const next = chooseQuality(attempt.data.length, quality);
    if (next === null) {
      return {
        ok: false,
        error:
          `Screenshot is too large to send: ${attempt.data.length} base64 chars at quality ` +
          `${MIN_QUALITY} (limit ${MAX_BASE64_CHARS}). Scroll to a smaller region or shrink the window.`,
      };
    }
    quality = next;
  }
}
