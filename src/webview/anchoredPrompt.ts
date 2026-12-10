/**
 * Anchored single-field prompt.
 *
 * Why this exists: the first link flow used `vscode.window.showInputBox`, which
 * VS Code draws at the TOP of the window - physically far from the caret the
 * user is looking at. On a tall editor that means typing a URL while staring at
 * a box hundreds of pixels away, and having to hunt for it at all. The fix is
 * the same principle as the right-click menu: if the interaction belongs to a
 * spot in the document, draw it at that spot.
 *
 * Design rules (shared with `contextMenu.ts`):
 *  - Appended to `document.body`, NEVER inside ProseMirror's view tree. A
 *    foreign child there produces spurious mutations and can destroy the view.
 *  - Measured then clamped, so a prompt near a screen edge stays fully visible.
 *  - Only one prompt at a time; opening a second closes the first.
 */

export interface PromptOptions {
  /** Anchor in viewport coordinates (caret or pointer position). */
  x: number;
  y: number;
  /** Small caption above the field, e.g. "链接地址". */
  label?: string;
  placeholder?: string;
  /** Pre-filled value; the text is selected so typing replaces it. */
  value?: string;
  /** Confirm label; the button is what keyboard-averse users will reach for. */
  okLabel?: string;
  /** Called with the trimmed value on confirm. Never called on cancel. */
  onSubmit: (value: string) => void;
  onCancel?: () => void;
}

export interface PromptHandle {
  close(): void;
  isOpen(): boolean;
}

let closeActive: (() => void) | null = null;
let activePanel: HTMLElement | null = null;

/** Close any open prompt (used when the view is torn down or a menu opens). */
export function closePrompt(): void {
  closeActive?.();
}

/** Is a text prompt on screen right now? Used to decide who owns the keyboard. */
export function promptOpen(): boolean {
  return Boolean(activePanel?.isConnected);
}

export function showPrompt(options: PromptOptions): PromptHandle {
  closeActive?.();

  const panel = document.createElement('div');
  panel.className = 'mle-prompt';
  panel.setAttribute('role', 'dialog');

  const row = document.createElement('div');
  row.className = 'mle-prompt-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'mle-prompt-input';
  input.spellcheck = false;
  if (options.label) input.setAttribute('aria-label', options.label);
  if (options.placeholder) input.placeholder = options.placeholder;
  input.value = options.value ?? '';

  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'mle-prompt-ok';
  ok.textContent = options.okLabel ?? '确定';

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'mle-prompt-cancel';
  cancel.textContent = '取消';

  row.append(input, ok, cancel);
  panel.append(row);
  if (options.label) {
    const caption = document.createElement('div');
    caption.className = 'mle-prompt-label';
    caption.textContent = options.label;
    panel.prepend(caption);
  }

  let done = false;
  const onDocMouseDown = (event: MouseEvent): void => {
    const target = event.target as Node | null;
    if (target && panel.contains(target)) return;
    // A mousedown elsewhere is a dismissal, not a submit - matching how every
    // other transient popup behaves.
    finish(false);
  };
  const teardown = (): void => {
    document.removeEventListener('mousedown', onDocMouseDown, true);
  };
  const finish = (submit: boolean): void => {
    if (done) return;
    done = true;
    teardown();
    panel.remove();
    closeActive = null;
    activePanel = null;
    const value = input.value.trim();
    if (submit) options.onSubmit(value);
    else options.onCancel?.();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    }
    // Everything else stays in the field; stop it from reaching the editor so
    // typing a URL never edits the document behind the prompt.
    event.stopPropagation();
  };

  ok.addEventListener('click', () => finish(true));
  cancel.addEventListener('click', () => finish(false));
  input.addEventListener('keydown', onKeyDown);

  document.body.append(panel);

  // Measure-then-clamp, same as the context menu: unclamped near the bottom or
  // right edge the field would sit partly off-screen.
  const rect = panel.getBoundingClientRect();
  const pad = 8;
  const gap = 6;
  const left = Math.max(pad, Math.min(options.x, window.innerWidth - rect.width - pad));
  // Prefer BELOW the anchor; flip above when there is no room, so the caret
  // stays visible instead of being covered by the prompt itself.
  const below = options.y + gap;
  const top = below + rect.height + pad <= window.innerHeight
    ? below
    : Math.max(pad, options.y - rect.height - gap);
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;

  input.focus();
  input.select();

  document.addEventListener('mousedown', onDocMouseDown, true);
  closeActive = () => finish(false);
  activePanel = panel;

  return { close: () => finish(false), isOpen: () => panel.isConnected };
}
