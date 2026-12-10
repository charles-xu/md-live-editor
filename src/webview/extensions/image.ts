/**
 * Image node that displays through the webview resource protocol while keeping
 * the Markdown attribute relative.
 *
 * The rule that matters: `attrs.src` is the source of truth for serialization
 * and is NEVER rewritten. Resolution happens only in `renderHTML`, so a paste
 * writes `assets/image-….png` to disk and the file stays portable.
 */
import { mergeAttributes } from '@tiptap/core';
import Image from '@tiptap/extension-image';

let resourceBase = '';

export function setResourceBase(base: string): void {
  resourceBase = base.endsWith('/') ? base : `${base}/`;
}

const ABSOLUTE = /^(https?:|data:|blob:|vscode-webview-resource:|vscode-resource:|file:|\/\/)/i;

export function resolveImageSrc(src: string): string {
  if (!src || ABSOLUTE.test(src) || !resourceBase) return src;
  try {
    return new URL(src, resourceBase).href;
  } catch {
    return src;
  }
}

export const LiveImage = Image.extend({
  renderHTML({ node, HTMLAttributes }) {
    const src = resolveImageSrc(String(node.attrs.src ?? ''));
    return [
      'img',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        src,
        alt: node.attrs.alt ?? null,
        title: node.attrs.title ?? null,
        'data-md-src': String(node.attrs.src ?? ''),
      }),
    ];
  },
});
