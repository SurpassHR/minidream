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

  it('renames existing canvas while preserving contents and returns null when missing', () => {
    expect(store.rename('missing', '新名字')).toBeNull();

    const initial = store.save('board-r', {
      title: '原名称',
      nodes: [{ id: 'n1', kind: 'text', content: 'hi' }],
      edges: [{ id: 'e1', sourceId: 'n1', targetId: 'n2' }],
      viewport: { x: 12, y: 34, scale: 1.25 },
    });

    const renamed = store.rename('board-r', '  新画布名称  ');
    expect(renamed).not.toBeNull();
    expect(renamed!.title).toBe('新画布名称');
    expect(renamed!.nodes).toEqual(initial.nodes);
    expect(renamed!.edges).toEqual(initial.edges);
    expect(renamed!.viewport).toEqual(initial.viewport);
    expect(renamed!.createdAt).toBe(initial.createdAt);
    expect(renamed!.updatedAt).toBeGreaterThan(initial.updatedAt);
    expect(store.get('board-r')?.title).toBe('新画布名称');
  });

  it('preserves workflow metadata on omitted save and updates via updateWorkflow', () => {
    store.save('wf-1', {
      title: '短片',
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, scale: 1 },
      workflow: { kind: 'short-video', stage: 'script' },
    });

    // 常规画布防抖保存不传 workflow 时不得擦除已有阶段
    const savedWithoutWf = store.save('wf-1', {
      nodes: [{ id: 't1', kind: 'text' }],
      edges: [],
      viewport: { x: 20, y: 30, scale: 1 },
    });
    expect(savedWithoutWf.workflow).toEqual({ kind: 'short-video', stage: 'script' });

    const updated = store.updateWorkflow('wf-1', {
      stage: 'assembly',
      shotOrder: ['v1', 'v2'],
      finalCut: {
        draftId: 'draft-123',
        url: '/api/drafts/draft-123/file',
        clipNodeIds: ['v1', 'v2'],
        createdAt: 1000,
      },
    });
    expect(updated?.workflow?.stage).toBe('assembly');
    expect(updated?.workflow?.shotOrder).toEqual(['v1', 'v2']);
    expect(updated?.workflow?.finalCut?.draftId).toBe('draft-123');
    expect(store.list().find(item => item.id === 'wf-1')?.workflowStage).toBe('assembly');
    expect(store.updateWorkflow('missing', { stage: 'asset' })).toBeNull();
  });

  it('rejects invalid canvas ids to prevent path traversal', () => {
    expect(() => store.get('../secret')).toThrow('Invalid canvas id');
    expect(() =>
      store.save('bad/id', { nodes: [], edges: [], viewport: { x: 0, y: 0, scale: 1 } }),
    ).toThrow('Invalid canvas id');
    expect(() => store.remove('')).toThrow('Invalid canvas id');
  });
});
