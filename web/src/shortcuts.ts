export type ShortcutGroup = 'global' | 'canvas';

export interface ShortcutActionDef {
  id: string;
  group: ShortcutGroup;
  defaultBinding: string;
}

export const SHORTCUT_STORAGE_KEY = 'minidream.shortcuts';

export const SHORTCUT_ACTIONS: ShortcutActionDef[] = [
  { id: 'sidebar.toggle', group: 'global', defaultBinding: 'Mod+B' },
  { id: 'canvas.undo', group: 'canvas', defaultBinding: 'Mod+Z' },
  { id: 'canvas.redo', group: 'canvas', defaultBinding: 'Mod+Shift+Z' },
  { id: 'canvas.duplicate', group: 'canvas', defaultBinding: 'Mod+D' },
  { id: 'canvas.selectAll', group: 'canvas', defaultBinding: 'Mod+A' },
  { id: 'canvas.fitView', group: 'canvas', defaultBinding: 'Shift+1' },
  { id: 'canvas.resetZoom', group: 'canvas', defaultBinding: 'Mod+0' },
  { id: 'canvas.quickAdd', group: 'canvas', defaultBinding: 'Shift+A' },
  { id: 'canvas.addGenerator', group: 'canvas', defaultBinding: 'G' },
  { id: 'canvas.addText', group: 'canvas', defaultBinding: 'T' },
  { id: 'canvas.toggleAssets', group: 'canvas', defaultBinding: 'A' },
  { id: 'canvas.toolSelect', group: 'canvas', defaultBinding: 'V' },
  { id: 'canvas.toolHand', group: 'canvas', defaultBinding: 'H' },
];

export const DEFAULT_SHORTCUT_BINDINGS: Record<string, string> = Object.fromEntries(
  SHORTCUT_ACTIONS.map(action => [action.id, action.defaultBinding]),
);

const ACTION_IDS = new Set(SHORTCUT_ACTIONS.map(action => action.id));

const MODIFIER_KEYS = new Set([
  'Control',
  'Meta',
  'Alt',
  'AltGraph',
  'Shift',
  'CapsLock',
  'Fn',
  'Os',
  'Dead',
  'Process',
  'Unidentified',
]);

const SPECIAL_KEYS: Record<string, string> = {
  ' ': 'Space',
  spacebar: 'Space',
  space: 'Space',
  enter: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  tab: 'Tab',
  arrowup: 'ArrowUp',
  up: 'ArrowUp',
  arrowdown: 'ArrowDown',
  down: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  left: 'ArrowLeft',
  arrowright: 'ArrowRight',
  right: 'ArrowRight',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
};

const CODE_KEY_NAMES: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Tab: 'Tab',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

function normalizeKeyName(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (SPECIAL_KEYS[lower]) return SPECIAL_KEYS[lower];
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(value)) return value.toUpperCase();
  if ([...value].length === 1) return value.toUpperCase();
  return value;
}

export function normalizeShortcutBinding(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split('+').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const keyPart = parts.pop()!;
  let mod = false;
  let alt = false;
  let shift = false;
  for (const token of parts) {
    const lower = token.toLowerCase();
    if (lower === 'mod' || lower === 'ctrl' || lower === 'control' || lower === 'meta' || lower === 'cmd' || lower === 'command') {
      mod = true;
    } else if (lower === 'alt' || lower === 'option') {
      alt = true;
    } else if (lower === 'shift') {
      shift = true;
    } else {
      return null;
    }
  }
  const key = normalizeKeyName(keyPart);
  if (!key) return null;
  return [mod ? 'Mod' : '', alt ? 'Alt' : '', shift ? 'Shift' : '', key].filter(Boolean).join('+');
}

export function shortcutKeyFromEvent(event: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const code = event.code || '';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad') && /^\d$/.test(code.slice(6))) return code.slice(6);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (CODE_KEY_NAMES[code]) return CODE_KEY_NAMES[code];
  if (event.key === ' ') return 'Space';
  if (event.key.length === 1) return event.key.toUpperCase();
  return normalizeKeyName(event.key);
}

export function shortcutFromEvent(event: KeyboardEvent): string | null {
  const key = shortcutKeyFromEvent(event);
  if (!key) return null;
  return [
    event.ctrlKey || event.metaKey ? 'Mod' : '',
    event.altKey ? 'Alt' : '',
    event.shiftKey ? 'Shift' : '',
    key,
  ].filter(Boolean).join('+');
}

function normalizeBindings(raw: Record<string, unknown> | undefined): Record<string, string> {
  const next: Record<string, string> = { ...DEFAULT_SHORTCUT_BINDINGS };
  if (!raw || typeof raw !== 'object') return next;
  for (const action of SHORTCUT_ACTIONS) {
    if (!(action.id in raw)) continue;
    const normalized = normalizeShortcutBinding(raw[action.id]);
    if (normalized) next[action.id] = normalized;
  }
  return next;
}

function loadStoredBindings(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SHORTCUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SHORTCUT_BINDINGS };
    return normalizeBindings(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return { ...DEFAULT_SHORTCUT_BINDINGS };
  }
}

let currentBindings: Record<string, string> = loadStoredBindings();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function getShortcutBindings(): Record<string, string> {
  return { ...currentBindings };
}

export function applyShortcutBindings(raw?: Record<string, unknown>): Record<string, string> {
  currentBindings = raw === undefined
    ? { ...DEFAULT_SHORTCUT_BINDINGS }
    : normalizeBindings(raw);
  try {
    localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(currentBindings));
  } catch {
    /* ignore unavailable storage */
  }
  notify();
  return getShortcutBindings();
}

export function subscribeShortcuts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getShortcutBinding(actionId: string): string {
  if (!ACTION_IDS.has(actionId)) return '';
  return currentBindings[actionId] ?? DEFAULT_SHORTCUT_BINDINGS[actionId] ?? '';
}

export function matchesShortcut(event: KeyboardEvent, actionId: string): boolean {
  const binding = getShortcutBinding(actionId);
  if (!binding) return false;
  const actual = shortcutFromEvent(event);
  return actual === binding;
}

export function formatShortcut(binding: string): string {
  if (!binding) return '—';
  const parts = binding.split('+');
  const key = parts.pop() ?? '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform : '';
  const isMac = /Mac|iPhone|iPad|iPod/i.test(platform);
  const modifiers = parts.map(part => {
    if (part === 'Mod') return isMac ? '⌘' : 'Ctrl';
    if (part === 'Alt') return isMac ? '⌥' : 'Alt';
    if (part === 'Shift') return isMac ? '⇧' : 'Shift';
    return part;
  });
  const keyLabel = key === 'ArrowUp' ? '↑'
    : key === 'ArrowDown' ? '↓'
    : key === 'ArrowLeft' ? '←'
    : key === 'ArrowRight' ? '→'
    : key;
  return [...modifiers, keyLabel].join(isMac ? '' : '+');
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function findShortcutConflict(
  bindings: Record<string, string>,
  actionId: string,
  binding: string,
): string | undefined {
  return Object.entries(bindings).find(([id, value]) => id !== actionId && value === binding)?.[0];
}
