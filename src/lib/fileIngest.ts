import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { ContentBlock, ImageBlock } from './types';

export type IngestKind = 'text' | 'pdf' | 'image' | 'video' | 'unsupported';

export interface IngestedFile {
  name: string;
  kind: IngestKind;
  blocks: ContentBlock[];
  note?: string;
}

export interface IngestOptions {
  visionSupported: boolean;
  maxFrames: number;
}

export const MAX_TEXT_CHARS = 40_000;
export const DEFAULT_FRAME_COUNT = 6;

const MAX_FRAME_COUNT = 16;
const MAX_PDF_PAGE_IMAGES = 5;
const PDF_RENDER_MAX_WIDTH = 1024;
const FRAME_MAX_EDGE = 768;
const JPEG_QUALITY = 0.72;
const SEEK_TIMEOUT_MS = 4000;

const API_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'md', 'markdown', 'mdx', 'rst', 'csv', 'tsv', 'json', 'jsonl', 'ndjson',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties', 'log', 'diff', 'patch',
  'xml', 'svg', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'astro',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'py', 'pyi', 'rb', 'go', 'rs',
  'java', 'kt', 'kts', 'scala', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'php', 'sh',
  'bash', 'zsh', 'fish', 'ps1', 'bat', 'sql', 'graphql', 'gql', 'swift', 'm', 'mm', 'lua',
  'pl', 'pm', 'r', 'dart', 'ex', 'exs', 'erl', 'hs', 'clj', 'gradle', 'gitignore',
  'dockerfile', 'makefile', 'srt', 'vtt',
]);

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'ogv', 'mpeg', 'mpg']);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0) return name.slice(dot + 1).toLowerCase();
  return name.toLowerCase();
}

function looksLikeText(type: string, ext: string): boolean {
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (!type) return false;
  if (type.startsWith('text/')) return true;
  if (type.endsWith('+json') || type.endsWith('+xml')) return true;
  return [
    'application/json',
    'application/xml',
    'application/javascript',
    'application/x-javascript',
    'application/x-yaml',
    'application/x-sh',
    'application/x-httpd-php',
    'image/svg+xml',
  ].includes(type);
}

function errText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}

function formatSeconds(t: number): string {
  return `${t.toFixed(1)}s`;
}

function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

function unsupported(file: File, note: string): IngestedFile {
  return { name: file.name, kind: 'unsupported', blocks: [], note };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.split(',')[1] ?? '');
    };
    reader.onerror = () => reject(reader.error ?? new Error('file could not be read'));
    reader.readAsDataURL(blob);
  });
}

export async function fileToImageBlock(file: File): Promise<ImageBlock> {
  const data = await blobToBase64(file);
  return { type: 'image', source: { type: 'base64', media_type: file.type, data } };
}

/** Reads one attachment into Anthropic content blocks. Never discards a file
 * silently — anything it cannot read comes back as `unsupported` with a note the
 * composer shows on the chip. */
export async function ingestFile(file: File, opts: IngestOptions): Promise<IngestedFile> {
  const type = file.type.toLowerCase();
  const ext = extensionOf(file.name);

  if (looksLikeText(type, ext)) return ingestText(file);
  if (type === 'application/pdf' || ext === 'pdf') return ingestPdf(file, opts);
  if (type.startsWith('image/')) return ingestImage(file, opts);
  if (type.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) return ingestVideo(file, opts);
  if (type.startsWith('audio/')) {
    return unsupported(file, 'Audio is not read as an attachment — use the recorder or attach a transcript.');
  }

  const label = type || (ext ? `.${ext}` : 'This file');
  return unsupported(file, `${label} is not a supported attachment — attach text, PDF, image or video instead.`);
}

async function ingestText(file: File): Promise<IngestedFile> {
  let raw: string;
  try {
    raw = await file.text();
  } catch (err) {
    return unsupported(file, `The file could not be read (${errText(err)}).`);
  }
  const truncated = raw.length > MAX_TEXT_CHARS;
  const body = truncated ? raw.slice(0, MAX_TEXT_CHARS) : raw;
  const header = truncated ? `Attached file: ${file.name} (truncated)` : `Attached file: ${file.name}`;
  return {
    name: file.name,
    kind: 'text',
    blocks: [{ type: 'text', text: `${header}\n\n${body}` }],
    note: truncated
      ? `Only the first ${formatCount(MAX_TEXT_CHARS)} of ${formatCount(raw.length)} characters were attached.`
      : undefined,
  };
}

async function ingestImage(file: File, opts: IngestOptions): Promise<IngestedFile> {
  if (!opts.visionSupported) {
    return unsupported(file, 'The selected model cannot read images — switch to a vision-capable model.');
  }
  const type = file.type.toLowerCase();
  if (!API_IMAGE_TYPES.includes(type)) {
    return unsupported(file, `${type || 'This image format'} is not accepted — convert it to JPEG, PNG, GIF or WebP.`);
  }
  try {
    return { name: file.name, kind: 'image', blocks: [await fileToImageBlock(file)] };
  } catch (err) {
    return unsupported(file, `The image could not be read (${errText(err)}).`);
  }
}

/** pdfjs stays behind a dynamic import so its ~1 MB bundle only loads when a PDF
 * is actually attached, and the worker is pulled from the extension origin so the
 * MV3 `script-src 'self'` policy needs no change (plan 002 AD-8). */
async function loadPdfDocument(file: File): Promise<PDFDocumentProxy> {
  const pdfjs = await import('pdfjs-dist');
  // @ts-expect-error Vite rewrites the `?url` import to the emitted worker asset.
  const worker = await import('pdfjs-dist/build/pdf.worker.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
  const data = new Uint8Array(await file.arrayBuffer());
  return pdfjs.getDocument({ data }).promise;
}

async function ingestPdf(file: File, opts: IngestOptions): Promise<IngestedFile> {
  let doc: PDFDocumentProxy;
  try {
    doc = await loadPdfDocument(file);
  } catch (err) {
    return unsupported(file, `The PDF could not be opened (${errText(err)}).`);
  }

  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map(item => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      pages.push(text);
    }

    const plural = doc.numPages === 1 ? '' : 's';
    const joined = pages
      .map((text, i) => (text ? `--- page ${i + 1} ---\n${text}` : ''))
      .filter(Boolean)
      .join('\n\n');

    if (joined) {
      const truncated = joined.length > MAX_TEXT_CHARS;
      const body = truncated ? joined.slice(0, MAX_TEXT_CHARS) : joined;
      return {
        name: file.name,
        kind: 'pdf',
        blocks: [{ type: 'text', text: `Attached PDF: ${file.name} (${doc.numPages} page${plural})\n\n${body}` }],
        note: truncated
          ? `Only the first ${formatCount(MAX_TEXT_CHARS)} of ${formatCount(joined.length)} extracted characters were attached.`
          : undefined,
      };
    }

    if (!opts.visionSupported) {
      return unsupported(file, 'This PDF has no text layer (it looks scanned) and the selected model cannot read images.');
    }

    const count = Math.min(doc.numPages, MAX_PDF_PAGE_IMAGES);
    const images: ContentBlock[] = [];
    for (let i = 1; i <= count; i++) {
      const image = await renderPdfPage(await doc.getPage(i));
      if (image) images.push(image);
    }
    if (images.length === 0) {
      return unsupported(file, 'This PDF has no text layer and its pages could not be rendered.');
    }
    return {
      name: file.name,
      kind: 'pdf',
      blocks: [
        {
          type: 'text',
          text: `Attached PDF: ${file.name} — no text layer, so ${images.length} of ${doc.numPages} page${plural} are attached as images.`,
        },
        ...images,
      ],
      note:
        images.length < doc.numPages
          ? `Scanned PDF — only the first ${images.length} page${images.length === 1 ? '' : 's'} were rendered.`
          : 'Scanned PDF — pages were attached as images.',
    };
  } catch (err) {
    return unsupported(file, `The PDF could not be read (${errText(err)}).`);
  } finally {
    void doc.destroy().catch(() => {});
  }
}

async function renderPdfPage(page: PDFPageProxy): Promise<ImageBlock | null> {
  const base = page.getViewport({ scale: 1 });
  const fit = base.width > 0 ? PDF_RENDER_MAX_WIDTH / base.width : 1;
  const viewport = page.getViewport({ scale: Math.min(1.6, fit > 0 ? fit : 1) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  const data = canvas.toDataURL('image/jpeg', JPEG_QUALITY).split(',')[1] ?? '';
  return data ? { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } } : null;
}

function waitForMetadata(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
    };
    const onLoaded = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('the browser could not decode this video')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('timed out reading video metadata')); }, SEEK_TIMEOUT_MS * 2);
    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('error', onError);
  });
}

function seekTo(video: HTMLVideoElement, time: number): Promise<boolean> {
  return new Promise(resolve => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve(ok);
    };
    const onSeeked = () => done(true);
    const onError = () => done(false);
    const timer = setTimeout(() => done(false), SEEK_TIMEOUT_MS);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    try {
      video.currentTime = time;
    } catch {
      done(false);
    }
  });
}

async function ingestVideo(file: File, opts: IngestOptions): Promise<IngestedFile> {
  if (!opts.visionSupported) {
    return unsupported(file, 'Video is sampled into image frames, which the selected model cannot read — switch to a vision-capable model.');
  }

  const frames = Math.max(1, Math.min(Math.round(opts.maxFrames) || DEFAULT_FRAME_COUNT, MAX_FRAME_COUNT));
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.src = url;

  try {
    await waitForMetadata(video);
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (!video.videoWidth || !video.videoHeight) {
      return unsupported(file, 'This video has no readable picture track.');
    }

    const scale = Math.min(1, FRAME_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return unsupported(file, 'Video frames could not be captured — no 2D canvas is available.');

    const stamps: number[] = [];
    const images: ContentBlock[] = [];
    for (let i = 0; i < frames; i++) {
      const at = duration > 0 ? (duration * (i + 0.5)) / frames : 0;
      if (!(await seekTo(video, at))) continue;
      ctx.drawImage(video, 0, 0, width, height);
      const data = await blobToBase64(await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY }));
      if (!data) continue;
      stamps.push(video.currentTime);
      images.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
      if (duration === 0) break;
    }

    if (images.length === 0) return unsupported(file, 'No frames could be extracted from this video.');

    const length = duration > 0 ? `${formatSeconds(duration)} long, ` : '';
    const plural = images.length === 1 ? '' : 's';
    return {
      name: file.name,
      kind: 'video',
      blocks: [
        {
          type: 'text',
          text: `Attached video: ${file.name} — ${length}${images.length} frame${plural} sampled at ${stamps.map(formatSeconds).join(', ')}.`,
        },
        ...images,
      ],
      note: `${images.length} frame${plural} sampled at ${width}×${height}.`,
    };
  } catch (err) {
    return unsupported(file, `The video could not be read (${errText(err)}).`);
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
