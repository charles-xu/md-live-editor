/**
 * Pure file-name rules for the image pipeline.
 *
 * Split out of `assets.ts` (which imports `vscode`) so they can be tested with
 * `node --test`. These are the security-relevant checks: the name comes from
 * the renderer, and it decides where the host writes.
 */
import * as path from 'path';
import { EXT_BY_MIME } from '../shared/protocol';

/** Image extensions this pipeline will ever write (no scripts, no HTML). */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp']);

export { EXT_BY_MIME };

export function extensionFor(mime: string): string {
  return EXT_BY_MIME[mime] ?? 'png';
}

/**
 * Make a pasted/dropped file name safe to join into a directory.
 *
 * The regex keeps `\w`, `.`, `-` and CJK, which already rejects path
 * separators; the explicit guards below cover what a regex can miss: `..` as
 * the whole name (path traversal), a leading dot (hidden file), and a name that
 * is only an extension (`.svg`).
 */
export function sanitizeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[^\w.\-一-龥]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .replace(/^\.+/, '');
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return 'image';
  return cleaned.slice(0, 64);
}

/** True when `name` ends in an extension we are willing to write to disk. */
export function hasImageExtension(name: string): boolean {
  const ext = path.extname(name).slice(1).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}