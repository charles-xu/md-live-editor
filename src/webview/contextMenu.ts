/**
 * In-editor right-click menu.
 *
 * Why this file exists: VS Code only fires `editor/context` for text editors.
 * A custom editor is a webview, so the host contributes nothing there and the
 * browser's own menu is useless inside a rich editor. The only way to get a
 * real right-click menu is to draw one.
 *
 * Two constraints drive the implementation:
 *
 * 1. The menu is appended to `document.body`, NEVER inside the editor DOM.
 *    ProseMirror observes its own view tree and a foreign child node there
 *    means spurious mutations, lost selections, or a destroyed view.
 * 2. It is a plain `<div role="menu">` with hand-rolled keyboard handling,
 *    because a `<menu>`/`<select>` would fight the editor for keystrokes.
 */

export interface ContextMenuItem {
  id: string;
  label: string;
  /** Right-aligned hint, e.g. a shortcut. Purely informational. */
  hint?: string;
  /** Rendered as a rule; never focusable. */
  separator?: boolean;
  disabled?: boolean;
  /** Danger items get the error foreground (delete, discard). */
  danger?: boolean;
  run?: () => void;
}

export interface ContextMenuHandle {
  close(): void;
  isOpen(): boolean;
}

let active: HTMLDivElement | null = null;
let teardown: (() => void) | null = null;

/** Is a menu on screen right now? Used to decide who owns the keyboard. */
export function contextMenuOpen(): boolean {
  return Boolean(active?.isConnected);
}

function dismiss(): void {
  teardown?.();
  teardown = null;
  active?.remove();
  active = null;
}

/**
 * Show `items` at viewport coordinates (x, y).
 *
 * The menu is measured after insertion and then clamped, so a right-click near
 * the right or bottom edge still shows every entry instead of overflowing.
 */
export function showContextMenu(
  x: number,
  y: number,
  items: ContextMenuItem[],
  onClosed?: () => void
): ContextMenuHandle {
  dismiss();

  const menu = document.createElement('div');
  menu.className = 'mle-ctx';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('tabindex', '-1');

  const rows: HTMLElement[] = [];
  for (const item of items) {
    if (item.separator) {
      const rule = document.createElement('div');
      rule.className = 'mle-ctx-sep';
      rule.setAttribute('role', 'separator');
      menu.append(rule);
      continue;
    }
    const row = document.createElement('div');
    row.className = 'mle-ctx-item';
    if (item.danger) row.classList.add('is-danger');
    if (item.disabled) row.classList.add('is-disabled');
    row.setAttribute('role', 'menuitem');
    row.setAttribute('data-id', item.id);

    const label = document.createElement('span');
    label.className = 'mle-ctx-label';
    label.textContent = item.label;
    row.append(label);

    if (item.hint) {
      const hint = document.createElement('span');
      hint.className = 'mle-ctx-hint';
      hint.textContent = item.hint;
      row.append(hint);
    }
    menu.append(row);
    rows.push(row);
  }
  if (rows.length === 0) return { close: dismiss, isOpen: () => false };

  document.body.append(menu);

  // Measure-then-clamp: an unclamped menu at the bottom edge hides its own items.
  const rect = menu.getBoundingClientRect();
  const pad = 6;
  const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  let index = rows.findIndex(row => !row.classList.contains('is-disabled'));
  if (index < 0) index = 0;
  const paint = (): void => {
    rows.forEach((row, i) => row.classList.toggle('is-active', i === index));
    // jsdom has no scrollIntoView; the menu must still be testable there.
    rows[index]?.scrollIntoView?.({ block: 'nearest' });
  };
  paint();
  menu.focus({ preventScroll: true });

  const invoke = (row: HTMLElement | undefined): void => {
    if (!row || row.classList.contains('is-disabled')) return;
    const item = items.find(candidate => candidate.id === row.getAttribute('data-id'));
    close();
    item?.run?.();
  };

  const onMouseMove = (event: MouseEvent): void => {
    const row = (event.target as HTMLElement | null)?.closest?.('.mle-ctx-item') as HTMLElement | null;
    if (!row) return;
    const at = rows.indexOf(row);
    if (at >= 0) {
      index = at;
      paint();
    }
  };
  const onClick = (event: MouseEvent): void => {
    const row = (event.target as HTMLElement | null)?.closest?.('.mle-ctx-item') as HTMLElement | null;
    invoke(row ?? undefined);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      for (let guard = 0; guard < rows.length; guard += 1) {
        index = (index + step + rows.length) % rows.length;
        if (!rows[index].classList.contains('is-disabled')) break;
      }
      paint();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      invoke(rows[index]);
    }
  };

  // Capture phase + outside test: a click that opens the menu must not close it
  // again on the same gesture, and clicking the document must.
  const onDocMouseDown = (event: MouseEvent): void => {
    if (!menu.contains(event.target as Node)) close();
  };
  const onDocContextMenu = (event: MouseEvent): void => {
    if (!menu.contains(event.target as Node)) close();
  };
  const onScrollOrResize = (): void => close();
  const onBlur = (): void => close();
  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close();
  };

  menu.addEventListener('mousemove', onMouseMove);
  menu.addEventListener('click', onClick);
  menu.addEventListener('keydown', onKeyDown);
  menu.addEventListener('keyup', onKeyUp);

  function close(): void {
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('contextmenu', onDocContextMenu, true);
    window.removeEventListener('scroll', onScrollOrResize, true);
    window.removeEventListener('resize', onScrollOrResize);
    window.removeEventListener('blur', onBlur);
    dismiss();
    onClosed?.();
  }

  document.addEventListener('mousedown', onDocMouseDown, true);
  document.addEventListener('contextmenu', onDocContextMenu, true);
  window.addEventListener('scroll', onScrollOrResize, true);
  window.addEventListener('resize', onScrollOrResize);
  window.addEventListener('blur', onBlur);

  teardown = () => {
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('contextmenu', onDocContextMenu, true);
    window.removeEventListener('scroll', onScrollOrResize, true);
    window.removeEventListener('resize', onScrollOrResize);
    window.removeEventListener('blur', onBlur);
  };
  active = menu;

  return { close, isOpen: () => menu.isConnected };
}

/**
 * Bind right-click on `host` to a menu built fresh for every gesture, so item
 * availability can depend on the current selection.
 *
 * `preventDefault()` suppresses the browser menu. Nothing here touches the
 * ProseMirror view, so the selection and caret survive opening the menu.
 *
 * `onClosed` fires whenever a menu goes away - including when an item was run.
 * It runs BEFORE the item's own action, so an item that opens a prompt can still
 * take focus afterwards and win.
 */
export function attachContextMenu(
  host: HTMLElement,
  build: ((x: number, y: number) => ContextMenuItem[]) | ContextMenuItem[],
  onClosed?: () => void
): { dispose(): void; isOpen(): boolean; close(): void } {
  let handle: ContextMenuHandle | null = null;
  const onContextMenu = (event: MouseEvent): void => {
    // A second right-click replaces the open menu rather than doing nothing.
    event.preventDefault();
    const items = typeof build === 'function' ? build(event.clientX, event.clientY) : build;
    if (items.length === 0) return;
    handle?.close();
    handle = showContextMenu(event.clientX, event.clientY, items, () => {
      handle = null;
      onClosed?.();
    });
  };
  host.addEventListener('contextmenu', onContextMenu);
  return {
    dispose: () => {
      host.removeEventListener('contextmenu', onContextMenu);
      handle?.close();
      handle = null;
    },
    isOpen: () => handle?.isOpen() ?? false,
    close: () => {
      handle?.close();
      handle = null;
    },
  };
}
