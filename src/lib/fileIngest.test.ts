import { describe, it, expect } from 'vitest';
import { ingestFile, MAX_TEXT_CHARS, type IngestedFile } from './fileIngest';

const VISION = { visionSupported: true, maxFrames: 6 };
const NO_VISION = { visionSupported: false, maxFrames: 6 };

function makeFile(name: string, type: string, content: BlobPart): File {
  return new File([content], name, { type });
}

function textOf(result: IngestedFile): string {
  const block = result.blocks[0];
  if (!block || block.type !== 'text') throw new Error(`expected a text block, got ${block?.type ?? 'none'}`);
  return block.text;
}

describe('ingestFile — text', () => {
  it('reads a text file into a single text block prefixed with the filename', async () => {
    const result = await ingestFile(makeFile('notes.md', 'text/markdown', '# Hello\n\nbody'), VISION);

    expect(result.kind).toBe('text');
    expect(result.name).toBe('notes.md');
    expect(result.blocks).toHaveLength(1);
    expect(textOf(result)).toBe('Attached file: notes.md\n\n# Hello\n\nbody');
    expect(result.note).toBeUndefined();
  });

  it('classifies by extension so a .ts source file is not mistaken for MPEG video', async () => {
    const result = await ingestFile(makeFile('store.ts', 'video/mp2t', 'export const a = 1;'), VISION);

    expect(result.kind).toBe('text');
    expect(textOf(result)).toContain('export const a = 1;');
  });

  it('truncates at the per-file character cap and says so in the note', async () => {
    const body = 'x'.repeat(MAX_TEXT_CHARS + 500);
    const result = await ingestFile(makeFile('big.txt', 'text/plain', body), VISION);

    const text = textOf(result);
    expect(result.kind).toBe('text');
    expect(text.startsWith('Attached file: big.txt (truncated)\n\n')).toBe(true);
    expect(text).toHaveLength('Attached file: big.txt (truncated)\n\n'.length + MAX_TEXT_CHARS);
    expect(result.note).toMatch(/Only the first/);
  });
});

describe('ingestFile — unsupported', () => {
  it('reports an unknown MIME type instead of discarding the file', async () => {
    const result = await ingestFile(makeFile('setup.exe', 'application/x-msdownload', new Uint8Array([1, 2, 3])), VISION);

    expect(result.kind).toBe('unsupported');
    expect(result.blocks).toEqual([]);
    expect(result.note).toContain('application/x-msdownload');
  });

  it('reports a file with neither a known extension nor a MIME type', async () => {
    const result = await ingestFile(makeFile('blob', '', new Uint8Array([0])), VISION);

    expect(result.kind).toBe('unsupported');
    expect(result.note).toBeTruthy();
  });

  it('rejects video when the provider has no vision support', async () => {
    const result = await ingestFile(makeFile('clip.mp4', 'video/mp4', new Uint8Array([0])), NO_VISION);

    expect(result.kind).toBe('unsupported');
    expect(result.blocks).toEqual([]);
    expect(result.note).toMatch(/vision/i);
  });

  it('rejects images when the provider has no vision support', async () => {
    const result = await ingestFile(makeFile('shot.png', 'image/png', new Uint8Array([0])), NO_VISION);

    expect(result.kind).toBe('unsupported');
    expect(result.note).toMatch(/vision/i);
  });

  it('rejects an image format the API does not accept', async () => {
    const result = await ingestFile(makeFile('scan.tiff', 'image/tiff', new Uint8Array([0])), VISION);

    expect(result.kind).toBe('unsupported');
    expect(result.note).toContain('image/tiff');
  });
});
