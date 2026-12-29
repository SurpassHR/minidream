import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CanvasStore } from './canvas-store.js';

describe('CanvasStore', () => {
  let tempDir: string;
  let store: CanvasStore;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'minidream-canvas-test-'));
    store = new CanvasStore(tempDir);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns empty list and null for missing canvas', () => {
    expect(store.list()).toEqual([]);
    expect(store.get('default')).toBeNull();
  });

  it('saves, reads, updates, lists, and removes canvases atomically', () => {
    const first = store.save('default', {
      title: '主画布',
      nodes: [{ id: 'n1', kind: 'text' }],
      edges: [],
      viewport: { x: 10, y: 20, scale: 0.9 },
    });

    expect(first.id).toBe('default');
    expect(first.title).toBe('主画布');
    expect(first.version).toBe(1);
    expect(store.get('default')).toEqual(first);

    const updated = store.save('default', {
      nodes: [{ id: 'n1', kind: 'text' }, { id: 'n2', kind: 'image' }],
      edges: [{ id: 'e1', sourceId: 'n2', targetId: 'n1' }],
      viewport: { x: 50, y: 60, scale: 1.1 },
    });

    expect(updated.createdAt).toBe(first.createdAt);
    expect(updated.updatedAt).toBeGreaterThanOrEqual(first.updatedAt);
    expect(updated.title).toBe('主画布');
    expect(updated.nodes).toHaveLength(2);

    store.save('board-2', {
      title: '分镜板',
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, scale: 1 },
    });

    const list = store.list();
    expect(list).toHaveLength(2);
    expect(list.map(item => item.id).sort()).toEqual(['board-2', 'default']);

    expect(store.remove('board-2')).toBe(true);
    expect(store.remove('board-2')).toBe(false);
    expect(store.get('board-2')).toBeNull();
  });

  it('rejects invalid canvas ids to prevent path traversal', () => {
    expect(() => store.get('../secret')).toThrow('Invalid canvas id');
    expect(() =>
      store.save('bad/id', { nodes: [], edges: [], viewport: { x: 0, y: 0, scale: 1 } }),
    ).toThrow('Invalid canvas id');
    expect(() => store.remove('')).toThrow('Invalid canvas id');
  });
});
