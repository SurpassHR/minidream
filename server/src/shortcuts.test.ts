import { afterEach, describe, expect, it } from 'vitest';
import {
  SHORTCUT_ACTIONS,
  applyShortcutBindings,
  findShortcutConflict,
  formatShortcut,
  getShortcutBinding,
  matchesShortcut,
  normalizeShortcutBinding,
  shortcutFromEvent,
} from '../../web/src/shortcuts.js';

function keyEvent(init: Partial<KeyboardEvent> & { key: string; code: string }): KeyboardEvent {
  return {
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...init,
  } as KeyboardEvent;
}

afterEach(() => {
  applyShortcutBindings({});
});

describe('shortcut bindings', () => {
  it('normalizes modifier aliases and key names', () => {
    expect(normalizeShortcutBinding('Ctrl+B')).toBe('Mod+B');
    expect(normalizeShortcutBinding('Cmd+Shift+z')).toBe('Mod+Shift+Z');
    expect(normalizeShortcutBinding('shift + 1')).toBe('Shift+1');
    expect(normalizeShortcutBinding('Hyper+B')).toBeNull();
  });

  it('defaults sidebar toggle to Mod+B and matches both Ctrl+B and Cmd+B', () => {
    expect(getShortcutBinding('sidebar.toggle')).toBe('Mod+B');
    expect(matchesShortcut(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }), 'sidebar.toggle')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'b', code: 'KeyB', metaKey: true }), 'sidebar.toggle')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true }), 'sidebar.toggle')).toBe(false);
  });

  it('captures shortcuts from keyboard events and respects custom bindings', () => {
    expect(shortcutFromEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }))).toBe('Mod+B');
    expect(shortcutFromEvent(keyEvent({ key: 'Control', code: 'ControlLeft', ctrlKey: true }))).toBeNull();
    const applied = applyShortcutBindings({
      'sidebar.toggle': 'Mod+Shift+B',
      'canvas.undo': 'Alt+Z',
    });
    expect(applied['sidebar.toggle']).toBe('Mod+Shift+B');
    expect(matchesShortcut(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }), 'sidebar.toggle')).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true }), 'sidebar.toggle')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'z', code: 'KeyZ', altKey: true }), 'canvas.undo')).toBe(true);
    // Unprovided actions fall back to defaults.
    expect(getShortcutBinding('canvas.redo')).toBe('Mod+Shift+Z');
    expect(Object.keys(applied).sort()).toEqual(SHORTCUT_ACTIONS.map(a => a.id).sort());
  });

  it('detects conflicts and formats bindings', () => {
    const bindings = Object.fromEntries(SHORTCUT_ACTIONS.map(a => [a.id, a.defaultBinding]));
    expect(findShortcutConflict(bindings, 'sidebar.toggle', 'Mod+Z')).toBe('canvas.undo');
    expect(findShortcutConflict(bindings, 'sidebar.toggle', 'Mod+B')).toBeUndefined();
    expect(formatShortcut('Mod+Shift+B')).toMatch(/B$/);
  });
});
