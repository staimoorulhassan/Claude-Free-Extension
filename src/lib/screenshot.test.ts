import { describe, it, expect, vi } from 'vitest';
import {
  MAX_BASE64_CHARS,
  MAX_TARGET_PX,
  MAX_TARGET_TOKENS,
  MIN_QUALITY,
  MIN_USABLE_BASE64_CHARS,
  INITIAL_QUALITY,
  budgetFor,
  captureBudgeted,
  chooseQuality,
  stripDataUrl,
  toChromeQuality,
  tokenCost,
} from './screenshot';

// T015 (spec 002 FR-009…FR-012, AD-3). Every chrome call is injected, so these are
// plain unit tests — no globals to stub, no service worker.

/** A payload of exactly `chars` base64 characters. */
function payload(chars: number): string {
  return 'A'.repeat(chars);
}

const OVERSIZED = MAX_BASE64_CHARS + 1;
const USABLE = MIN_USABLE_BASE64_CHARS + 10;

describe('budgetFor', () => {
  it('leaves a size that already fits untouched', () => {
    expect(budgetFor(1024, 768)).toEqual({ width: 1024, height: 768 });
  });

  it('scales a 4K landscape viewport into both budgets', () => {
    const size = budgetFor(3840, 2160);

    expect(size.width).toBeLessThanOrEqual(MAX_TARGET_PX);
    expect(size.height).toBeLessThanOrEqual(MAX_TARGET_PX);
    expect(tokenCost(size)).toBeLessThanOrEqual(MAX_TARGET_TOKENS);
    expect(size.width).toBeGreaterThan(size.height);
  });

  it('keeps the aspect ratio within a pixel when downscaling', () => {
    const size = budgetFor(3840, 2160);

    expect(size.height / size.width).toBeCloseTo(2160 / 3840, 2);
  });

  it('caps a square viewport at the token budget, not the pixel budget', () => {
    // 39 tiles a side is 1521 tokens; 40 would be 1600 — over MAX_TARGET_TOKENS.
    expect(budgetFor(2000, 2000)).toEqual({ width: 1092, height: 1092 });
  });

  it('handles portrait by transposing the landscape solution', () => {
    const portrait = budgetFor(2160, 3840);
    const landscape = budgetFor(3840, 2160);

    expect(portrait).toEqual({ width: landscape.height, height: landscape.width });
    expect(tokenCost(portrait)).toBeLessThanOrEqual(MAX_TARGET_TOKENS);
  });

  it('shrinks an extremely wide strip below the pixel cap', () => {
    const size = budgetFor(5000, 200);

    expect(size.width).toBeLessThanOrEqual(MAX_TARGET_PX);
    expect(tokenCost(size)).toBeLessThanOrEqual(MAX_TARGET_TOKENS);
  });

  it.each([
    [0, 100],
    [100, 0],
    [-10, 10],
    [Number.NaN, 100],
    [Number.POSITIVE_INFINITY, 100],
  ])('returns 0x0 for the unusable size %sx%s', (width, height) => {
    expect(budgetFor(width, height)).toEqual({ width: 0, height: 0 });
  });
});

describe('tokenCost', () => {
  it('counts one token per 28x28 tile, rounding partial tiles up', () => {
    expect(tokenCost({ width: 28, height: 28 })).toBe(1);
    expect(tokenCost({ width: 29, height: 28 })).toBe(2);
    expect(tokenCost({ width: 1092, height: 1092 })).toBe(39 * 39);
  });
});

describe('chooseQuality', () => {
  it('returns null when the payload already fits', () => {
    expect(chooseQuality(MAX_BASE64_CHARS, INITIAL_QUALITY)).toBeNull();
    expect(chooseQuality(0, MIN_QUALITY)).toBeNull();
  });

  it('steps down by 0.05 without floating-point drift', () => {
    expect(chooseQuality(OVERSIZED, 0.85)).toBe(0.8);
    expect(chooseQuality(OVERSIZED, 0.8)).toBe(0.75);
    expect(chooseQuality(OVERSIZED, 0.3)).toBe(0.25);
    expect(chooseQuality(OVERSIZED, 0.15)).toBe(0.1);
  });

  it('returns null once the floor is reached', () => {
    expect(chooseQuality(OVERSIZED, MIN_QUALITY)).toBeNull();
  });

  it('walks the full ladder from 0.85 down to 0.1 in 15 steps', () => {
    const ladder: number[] = [INITIAL_QUALITY];
    let q: number | null = INITIAL_QUALITY;
    while ((q = chooseQuality(OVERSIZED, q)) !== null) ladder.push(q);

    expect(ladder[0]).toBe(0.85);
    expect(ladder.at(-1)).toBe(MIN_QUALITY);
    expect(ladder).toHaveLength(16);
  });
});

describe('toChromeQuality', () => {
  it('converts the 0–1 fraction to chrome\'s 0–100 integer', () => {
    expect(toChromeQuality(0.85)).toBe(85);
    expect(toChromeQuality(0.1)).toBe(10);
    expect(toChromeQuality(0.155)).toBe(16);
  });

  it('clamps out-of-range input', () => {
    expect(toChromeQuality(0)).toBe(1);
    expect(toChromeQuality(5)).toBe(100);
  });
});

describe('stripDataUrl', () => {
  it('strips a data-URL prefix', () => {
    expect(stripDataUrl('data:image/jpeg;base64,AAAB')).toBe('AAAB');
  });

  it('leaves bare base64 alone', () => {
    expect(stripDataUrl('AAAB')).toBe('AAAB');
  });

  it('yields an empty string for a malformed data URL', () => {
    expect(stripDataUrl('data:image/jpeg;base64')).toBe('');
  });
});

describe('captureBudgeted', () => {
  it('returns the first capture when it already fits', async () => {
    const captureVisibleTab = vi.fn(async (_quality: number) => payload(USABLE));

    const result = await captureBudgeted({ captureVisibleTab });

    expect(result).toEqual({
      ok: true,
      data: payload(USABLE),
      mediaType: 'image/jpeg',
      quality: INITIAL_QUALITY,
      via: 'captureVisibleTab',
    });
    expect(captureVisibleTab).toHaveBeenCalledExactlyOnceWith(INITIAL_QUALITY);
  });

  it('strips the data-URL prefix off the returned payload', async () => {
    const captureVisibleTab = vi.fn(async () => `data:image/jpeg;base64,${payload(USABLE)}`);

    const result = await captureBudgeted({ captureVisibleTab });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.startsWith('data:')).toBe(false);
  });

  it('steps down the ladder until the payload fits', async () => {
    const captureVisibleTab = vi.fn(async (quality: number) =>
      payload(quality > 0.7 ? OVERSIZED : USABLE),
    );

    const result = await captureBudgeted({ captureVisibleTab });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.quality).toBe(0.7);
    expect(captureVisibleTab.mock.calls.map(c => c[0])).toEqual([0.85, 0.8, 0.75, 0.7]);
  });

  it('never returns an oversized image once the ladder is exhausted', async () => {
    const captureVisibleTab = vi.fn(async () => payload(OVERSIZED));

    const result = await captureBudgeted({ captureVisibleTab });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('too large to send');
    expect(captureVisibleTab).toHaveBeenCalledTimes(16);
  });

  it('tries captureVisibleTab before cdpCapture', async () => {
    const order: string[] = [];
    const captureVisibleTab = vi.fn(async () => {
      order.push('captureVisibleTab');
      return payload(USABLE);
    });
    const cdpCapture = vi.fn(async () => {
      order.push('cdp');
      return payload(USABLE);
    });

    const result = await captureBudgeted({ captureVisibleTab, cdpCapture });

    expect(order).toEqual(['captureVisibleTab']);
    expect(cdpCapture).not.toHaveBeenCalled();
    if (result.ok) expect(result.via).toBe('captureVisibleTab');
  });

  it('falls back to cdpCapture for a blank frame (v3.9.6)', async () => {
    const captureVisibleTab = vi.fn(async () => payload(120));
    const cdpCapture = vi.fn(async (_quality: number) => payload(USABLE));

    const result = await captureBudgeted({ captureVisibleTab, cdpCapture });

    expect(result).toMatchObject({ ok: true, via: 'cdp', data: payload(USABLE) });
    expect(captureVisibleTab).toHaveBeenCalledOnce();
    expect(cdpCapture).toHaveBeenCalledExactlyOnceWith(INITIAL_QUALITY);
  });

  it('falls back to cdpCapture when the primary path throws', async () => {
    const captureVisibleTab = vi.fn(async () => { throw new Error('debugger detached'); });
    const cdpCapture = vi.fn(async () => payload(USABLE));

    const result = await captureBudgeted({ captureVisibleTab, cdpCapture });

    expect(result).toMatchObject({ ok: true, via: 'cdp' });
  });

  it('keeps a small-but-real captureVisibleTab frame when CDP is unavailable', async () => {
    const captureVisibleTab = vi.fn(async () => payload(120));

    const result = await captureBudgeted({ captureVisibleTab });

    expect(result).toMatchObject({ ok: true, via: 'captureVisibleTab', data: payload(120) });
  });

  it('reports a failure when both paths come back empty', async () => {
    const result = await captureBudgeted({
      captureVisibleTab: vi.fn(async () => ''),
      cdpCapture: vi.fn(async () => { throw new Error('no target'); }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('no image data');
  });

  it('tolerates a capture that resolves null', async () => {
    const result = await captureBudgeted({ captureVisibleTab: vi.fn(async () => null) });

    expect(result.ok).toBe(false);
  });

  it('re-runs the blank-frame fallback at every ladder step', async () => {
    const captureVisibleTab = vi.fn(async () => payload(120));
    const cdpCapture = vi.fn(async (quality: number) =>
      payload(quality > 0.75 ? OVERSIZED : USABLE),
    );

    const result = await captureBudgeted({ captureVisibleTab, cdpCapture });

    expect(result).toMatchObject({ ok: true, via: 'cdp' });
    if (result.ok) expect(result.quality).toBe(0.75);
    expect(cdpCapture.mock.calls.map(c => c[0])).toEqual([0.85, 0.8, 0.75]);
    expect(captureVisibleTab).toHaveBeenCalledTimes(3);
  });
});
