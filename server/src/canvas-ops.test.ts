import { describe, expect, it } from 'vitest';
import {
  STAGE_COLUMN_X,
  addCanvasNodes,
  appendTaskOutputsToCanvas,
  connectCanvasNodes,
  deleteCanvasNodes,
  formatCanvasContextForAgent,
  summarizeCanvasForLlm,
  updateCanvasNodes,
  type AnyCanvasEdge,
  type AnyCanvasNode,
} from './canvas-ops.js';
import type { TaskItem } from './tasks/types.js';

describe('canvas-ops', () => {
  it('auto-layouts added nodes by stage column without overlapping', () => {
    const first = addCanvasNodes([], [
      { kind: 'text', title: '剧本', stage: 'script', content: '故事梗概' },
      { kind: 'generator', title: '主角-林雾', stage: 'asset', workflowId: 'krea2' },
      { kind: 'generator', title: '道具-怀表', stage: 'asset', workflowId: 'krea2' },
    ]);

    expect(first.created).toHaveLength(3);
    expect(first.created[0]!.x).toBe(STAGE_COLUMN_X.script);
    expect(first.created[0]!.stage).toBe('script');
    expect(first.created[1]!.x).toBe(STAGE_COLUMN_X.asset);
    expect(first.created[1]!.stage).toBe('asset');
    expect(first.created[2]!.x).toBe(STAGE_COLUMN_X.asset);
    expect(first.created[2]!.y).toBeGreaterThan(first.created[1]!.y + 560);
  });

  it('rejects generator -> generator connections and allows real image -> generator', () => {
    const nodes: AnyCanvasNode[] = [
      { id: 'gen-1', kind: 'generator', title: '资产文生图', x: 0, y: 0, width: 320, height: 360, zIndex: 1 },
      { id: 'gen-2', kind: 'generator', title: 'H3 视频', x: 500, y: 0, width: 320, height: 360, zIndex: 2 },
      { id: 'img-1', kind: 'image', title: '主角定妆图', x: 350, y: 0, width: 280, height: 210, zIndex: 3, url: '/api/drafts/draft-1/file' },
      { id: 'img-2', kind: 'image', title: '主角定妆图2', x: 350, y: 240, width: 280, height: 210, zIndex: 4, url: '/api/drafts/draft-2/file' },
    ];

    expect(() =>
      connectCanvasNodes(nodes, [], [{ sourceId: 'gen-1', targetId: 'gen-2' }]),
    ).toThrow(/只能将已生成的 image\/video 节点连接到生成器节点/);

    const r1 = connectCanvasNodes(nodes, [], [
      { sourceId: 'img-1', targetId: 'gen-2', targetInputId: 'ref1' },
    ]);
    expect(r1.edges).toHaveLength(1);
    expect(r1.edges[0]!.targetInputId).toBe('ref1');

    // Reconnecting same slot replaces prior edge
    const r2 = connectCanvasNodes(nodes, r1.edges, [
      { sourceId: 'img-2', targetId: 'gen-2', targetInputId: 'ref1' },
    ]);
    expect(r2.edges).toHaveLength(1);
    expect(r2.edges[0]!.sourceId).toBe('img-2');
  });

  it('updates and deletes nodes with cascading edge removal', () => {
    const nodes: AnyCanvasNode[] = [
      { id: 'img-1', kind: 'image', title: '图', x: 0, y: 0, width: 280, height: 210, zIndex: 1, url: '/api/drafts/a/file' },
      { id: 'gen-1', kind: 'generator', title: 'G', x: 400, y: 0, width: 320, height: 360, zIndex: 2, prompt: 'old' },
    ];
    const edges: AnyCanvasEdge[] = [
      { id: 'e1', sourceId: 'img-1', targetId: 'gen-1', kind: 'reference' },
    ];

    const updated = updateCanvasNodes(nodes, [{ id: 'gen-1', prompt: 'new prompt', title: '新标题' }, { id: 'img-1', selected: false }]);
    expect(updated.updated).toEqual(['img-1', 'gen-1']);
    expect(updated.nodes[0]!.selected).toBe(false);
    expect(updated.nodes[1]!.prompt).toBe('new prompt');
    expect(updated.nodes[1]!.title).toBe('新标题');

    const deleted = deleteCanvasNodes(updated.nodes, edges, ['img-1']);
    expect(deleted.deleted).toEqual(['img-1']);
    expect(deleted.edges).toHaveLength(0);
  });

  it('persists generator lora_overrides from top-level or paramValues into node paramValues', () => {
    const added = addCanvasNodes([], [{
      kind: 'generator',
      title: 'B 温和',
      workflowId: 'moss-t2i',
      paramValues: { width: 1024, lora_overrides: [{ node: '1606', row: 'lora_6', strength: 0.5, enabled: true }] },
    }, {
      kind: 'generator',
      title: 'C 激进',
      workflowId: 'moss-t2i',
      paramValues: { width: 1024 },
      lora_overrides: [{ node: '1606', row: 'lora_9', strength: -1.5, enabled: true }],
    }]);
    expect(added.created[0]!.paramValues.lora_overrides).toEqual([
      { node: '1606', row: 'lora_6', strength: 0.5, enabled: true },
    ]);
    expect(added.created[1]!.paramValues.lora_overrides).toEqual([
      { node: '1606', row: 'lora_9', strength: -1.5, enabled: true },
    ]);

    const updated = updateCanvasNodes(added.nodes, [{
      id: added.created[0]!.id,
      paramValues: { seed: 12345 },
      lora_overrides: [{ node: '1606', row: 'lora_6', strength: 0.8, enabled: true }],
    }]);
    const node = updated.nodes.find(n => n.id === added.created[0]!.id)!;
    expect(node.paramValues.seed).toBe(12345);
    expect(node.paramValues.lora_overrides).toEqual([
      { node: '1606', row: 'lora_6', strength: 0.8, enabled: true },
    ]);

    const doc = {
      id: 'c-lora',
      title: 'LoRA 对比',
      version: 1 as const,
      nodes: updated.nodes,
      edges: [],
      viewport: { x: 0, y: 0, scale: 1 },
      createdAt: 1,
      updatedAt: 2,
    };
    const summary = summarizeCanvasForLlm(doc) as { nodes: Array<Record<string, any>> };
    expect(summary.nodes.find(n => n.id === added.created[0]!.id)?.paramValues.lora_overrides).toHaveLength(1);
  });

  it('appends completed task outputs to canvas and strips data URLs in LLM summary', () => {
    const nodes: AnyCanvasNode[] = [
      { id: 'gen-1', kind: 'generator', title: '生图', x: 100, y: 100, width: 320, height: 360, zIndex: 1, status: 'running', progress: 80 },
      { id: 'raw-1', kind: 'image', title: '粘贴图', x: 0, y: 0, width: 200, height: 200, zIndex: 2, url: 'data:image/png;base64,AAAA' },
    ];
    const task: TaskItem = {
      id: 'task-1',
      type: 'image_generation',
      status: 'completed',
      workflowId: 'krea2',
      prompt: 'rainy night',
      stages: [],
      outputs: [{ kind: 'image', url: '/api/drafts/draft-abc/file', filename: 'draft-abc.png' }],
      createdAt: 1000,
      updatedAt: 2000,
    };

    const res = appendTaskOutputsToCanvas(nodes, [], 'gen-1', task);
    expect(res.spawnedIds).toHaveLength(1);
    expect(res.edges).toHaveLength(1);
    expect(res.edges[0]!.kind).toBe('output');
    const updatedGen = res.nodes.find(n => n.id === 'gen-1')!;
    expect(updatedGen.status).toBe('done');
    const spawned = res.nodes.find(n => n.id === res.spawnedIds[0])!;
    expect(spawned.assetId).toBe('draft-abc');
    expect(spawned.selected).toBe(true);

    // 二次生成新 Take 时，旧产物 selected 自动置为 false，新版默认 selected=true
    const res2 = appendTaskOutputsToCanvas(res.nodes, res.edges, 'gen-1', {
      ...task,
      id: 'task-2',
      outputs: [{ kind: 'image', url: '/api/drafts/draft-def/file', filename: 'draft-def.png' }],
    });
    expect(res2.nodes.find(n => n.id === res.spawnedIds[0])?.selected).toBe(false);
    expect(res2.nodes.find(n => n.id === res2.spawnedIds[0])?.selected).toBe(true);

    const doc = {
      id: 'c1',
      title: '测试画布',
      version: 1 as const,
      nodes: res2.nodes,
      edges: res2.edges,
      viewport: { x: 0, y: 0, scale: 1 },
      workflow: { kind: 'short-video' as const, stage: 'asset' as const },
      createdAt: 1,
      updatedAt: 2,
    };
    const summary = summarizeCanvasForLlm(doc) as { workflow?: { stage: string }; nodes: Array<Record<string, unknown>> };
    expect(summary.workflow?.stage).toBe('asset');
    const rawNode = summary.nodes.find(n => n.id === 'raw-1')!;
    expect(rawNode.url).toBeUndefined();
    const take2 = summary.nodes.find(n => n.id === res2.spawnedIds[0])!;
    expect(take2.selected).toBe(true);
    expect(take2.sourceGeneratorId).toBe('gen-1');
    const contextText = formatCanvasContextForAgent(doc);
    expect(contextText).toContain('【当前绑定工作流画布状态】');
    expect(contextText).toContain('"stage": "asset"');
  });
});
