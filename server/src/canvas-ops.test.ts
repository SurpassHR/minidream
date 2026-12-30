import { describe, expect, it } from 'vitest';
import {
  STAGE_COLUMN_X,
  addCanvasNodes,
  appendTaskOutputsToCanvas,
  connectCanvasNodes,
  createPendingOutputNode,
  deleteCanvasNodes,
  ensureGeneratorOutputPlaceholder,
  formatCanvasContextForAgent,
  mergeCanvasRuntimeFields,
  removePendingOutputNode,
  setCanvasNodeActiveTake,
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
    ).toThrow(/禁止将 generator 节点.*直接作为参考源/);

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

  it('adds custom plugin nodes and validates their inputs and produced image output', () => {
    const added = addCanvasNodes([], [{ kind: 'custom', pluginId: 'video-frame', title: '末帧截取', params: { frame: -1 } }]);
    expect(added.created).toHaveLength(1);
    const custom = added.created[0]!;
    expect(custom.kind).toBe('custom');
    expect(custom.pluginId).toBe('video-frame');
    expect(custom.params.frame).toBe(-1);

    const nodes: AnyCanvasNode[] = [
      ...added.nodes,
      { id: 'vid-1', kind: 'video', title: '镜头视频', x: 0, y: 0, width: 280, height: 210, zIndex: 2, url: '/api/drafts/v/file' },
      { id: 'img-1', kind: 'image', title: '图片', x: 0, y: 300, width: 280, height: 210, zIndex: 3, url: '/api/drafts/i/file' },
      { id: 'gen-1', kind: 'generator', title: '生成器', x: 500, y: 0, width: 320, height: 360, zIndex: 4 },
    ];

    const videoEdge = connectCanvasNodes(nodes, [], [{ sourceId: 'vid-1', targetId: custom.id }]);
    expect(videoEdge.edges).toHaveLength(1);
    expect(videoEdge.edges[0]).toMatchObject({ sourceId: 'vid-1', targetId: custom.id, targetInputId: 'video' });
    expect(() =>
      connectCanvasNodes(nodes, [], [{ sourceId: 'img-1', targetId: custom.id }]),
    ).toThrow(/仅接受 video 类型素材/);

    const updated = updateCanvasNodes(nodes, [{ id: custom.id, params: { frame: 12 } }]);
    expect(updated.nodes.find(n => n.id === custom.id)?.params.frame).toBe(12);

    expect(() =>
      connectCanvasNodes(nodes, [], [{ sourceId: custom.id, targetId: 'gen-1' }]),
    ).toThrow(/尚未产出结果/);
    const produced = nodes.map(n => (n.id === custom.id ? { ...n, result: { url: '/api/drafts/frame/file' } } : n));
    const toGenerator = connectCanvasNodes(produced, [], [{ sourceId: custom.id, targetId: 'gen-1' }]);
    expect(toGenerator.edges).toHaveLength(1);
    expect(toGenerator.edges[0]).toMatchObject({ sourceId: custom.id, targetId: 'gen-1' });
  });

  it('adds real image/video nodes from resolved URLs and supports selected/assetId', () => {
    const added = addCanvasNodes([], [
      { kind: 'image', title: '首帧参考', url: '/api/chat-media/chat-1.png', assetId: 'chat-1', selected: true },
      { kind: 'video', title: '视频素材', url: '/api/drafts/d2/file' },
    ]);
    expect(added.created).toHaveLength(2);
    expect(added.created[0]).toMatchObject({
      kind: 'image', title: '首帧参考', url: '/api/chat-media/chat-1.png', assetId: 'chat-1', selected: true, stage: 'asset',
    });
    expect(added.created[1]).toMatchObject({ kind: 'video', url: '/api/drafts/d2/file', width: 280, height: 220 });
    expect(() => addCanvasNodes([], [{ kind: 'image', title: '无图' }])).toThrow(/缺少 url/);
  });

  it('creates a pending output node while running, fills it on completion, and removes it on failure', () => {
    const nodes: AnyCanvasNode[] = [
      { id: 'gen-1', kind: 'generator', title: '视频生成器', x: 100, y: 100, width: 320, height: 360, zIndex: 1, status: 'running', progress: 40, mode: 'video', ratio: '9:16' },
    ];
    const task: TaskItem = {
      id: 'task-pending',
      type: 'video_generation',
      status: 'completed',
      workflowId: 'mmh3-ref2v',
      prompt: 'sit and stand',
      stages: [],
      outputs: [{ kind: 'video', url: '/api/drafts/clip/file', filename: 'clip.mp4' }],
      createdAt: 1000,
      updatedAt: 2000,
    };

    const pending = createPendingOutputNode(nodes, [], 'gen-1', {
      taskId: task.id,
      kind: 'video',
      prompt: 'sit and stand',
    });
    expect(pending.nodeId).toBeDefined();
    const pendingNode = pending.nodes.find(n => n.id === pending.nodeId)!;
    expect(pendingNode).toMatchObject({ kind: 'video', pendingTaskId: 'task-pending', url: '' });
    expect(pending.edges).toHaveLength(1);
    expect(pending.edges[0]).toMatchObject({ sourceId: 'gen-1', targetId: pending.nodeId, kind: 'output' });

    const filled = appendTaskOutputsToCanvas(pending.nodes, pending.edges, 'gen-1', task);
    expect(filled.spawnedIds).toEqual([pending.nodeId]);
    const filledNode = filled.nodes.find(n => n.id === pending.nodeId)!;
    expect(filledNode).toMatchObject({
      kind: 'video',
      url: '/api/drafts/clip/file',
      selected: true,
    });
    expect(filledNode.pendingTaskId).toBeUndefined();
    expect(filled.edges.filter(e => e.kind === 'output')).toHaveLength(1);
    expect(filled.nodes.find(n => n.id === 'gen-1')).toMatchObject({ status: 'done', progress: 100 });

    const removed = removePendingOutputNode(pending.nodes, pending.edges, task.id);
    expect(removed.removed).toEqual([pending.nodeId]);
    expect(removed.nodes.some(n => n.id === pending.nodeId)).toBe(false);
    expect(removed.edges).toHaveLength(0);
  });

  it('pre-creates one output placeholder per generator and preserves it on failed runs', () => {
    const gen: AnyCanvasNode = {
      id: 'gen-1', kind: 'generator', title: '资产生成器', x: 100, y: 100, width: 320, height: 360,
      zIndex: 1, status: 'idle', progress: 0, mode: 'image',
    };
    const placeholder = ensureGeneratorOutputPlaceholder([gen], [], 'gen-1', 'image');
    expect(placeholder.created).toBe(true);
    expect(placeholder.nodeId).toBeDefined();
    expect(placeholder.edges).toHaveLength(1);
    const placeholderNode = placeholder.nodes.find(n => n.id === placeholder.nodeId)!;
    expect(placeholderNode).toMatchObject({ kind: 'image', url: '', takes: [] });

    const again = ensureGeneratorOutputPlaceholder(placeholder.nodes, placeholder.edges, 'gen-1', 'image');
    expect(again.created).toBe(false);
    expect(again.nodes).toHaveLength(2);

    const pending = createPendingOutputNode(placeholder.nodes, placeholder.edges, 'gen-1', {
      taskId: 'task-fail', kind: 'image',
    });
    expect(pending.nodeId).toBe(placeholder.nodeId);
    const pendingNode = pending.nodes.find(n => n.id === placeholder.nodeId)!;
    expect(pendingNode.pendingTaskId).toBe('task-fail');
    expect(pendingNode.pendingCreated).toBe(false);

    const failed = removePendingOutputNode(pending.nodes, pending.edges, 'task-fail');
    expect(failed.removed).toEqual([]);
    expect(failed.edges.filter(e => e.kind === 'output')).toHaveLength(1);
    expect(failed.nodes.find(n => n.id === placeholder.nodeId)).toMatchObject({
      url: '',
      pendingTaskId: undefined,
    });

    const completed = appendTaskOutputsToCanvas(failed.nodes, failed.edges, 'gen-1', {
      id: 'task-ok', type: 'image_generation', status: 'completed', workflowId: 'krea2', prompt: 'p',
      stages: [], outputs: [{ kind: 'image', url: '/api/drafts/ok/file', filename: 'ok.png' }],
      createdAt: 1, updatedAt: 2,
    });
    const filled = completed.nodes.find(n => n.id === placeholder.nodeId)!;
    expect(filled.url).toBe('/api/drafts/ok/file');
    expect(filled.takes).toHaveLength(1);
    expect(filled.activeTakeId).toBe(filled.takes[0].id);
  });

  it('preserves server runtime status/error/result when a stale client saves the whole canvas', () => {
    const existing: AnyCanvasNode[] = [
      { id: 'gen-1', kind: 'generator', title: 'G', x: 0, y: 0, width: 320, height: 360, zIndex: 1, status: 'idle', progress: 0, error: '网关失败' },
      { id: 'custom-1', kind: 'custom', pluginId: 'video-frame', title: '抽帧', x: 0, y: 0, width: 320, height: 280, zIndex: 2, status: 'done', result: { url: '/api/drafts/frame/file' } },
    ];
    const incoming: AnyCanvasNode[] = [
      { ...existing[0]!, status: 'queued', progress: 5, error: undefined },
      { ...existing[1]!, status: 'idle', result: undefined, error: 'stale' },
    ];
    const merged = mergeCanvasRuntimeFields(existing, incoming);
    expect(merged[0]).toMatchObject({ status: 'idle', progress: 0, error: '网关失败' });
    expect(merged[1]).toMatchObject({ status: 'done', result: { url: '/api/drafts/frame/file' } });
    expect(merged[1]!.error).toBeUndefined();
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

    // 二次生成把新 Take 追加到同一个输出节点，不创建新节点
    const res2 = appendTaskOutputsToCanvas(res.nodes, res.edges, 'gen-1', {
      ...task,
      id: 'task-2',
      outputs: [
        { kind: 'image', url: '/api/drafts/draft-def/file', filename: 'draft-def.png' },
        { kind: 'image', url: '/api/drafts/draft-ghi/file', filename: 'draft-ghi.png' },
      ],
    });
    expect(res2.spawnedIds).toEqual([res.spawnedIds[0]]);
    expect(res2.nodes.filter(n => n.kind === 'image' && n.id !== 'raw-1')).toHaveLength(1);
    expect(res2.edges.filter(e => e.kind === 'output' && e.sourceId === 'gen-1')).toHaveLength(1);
    const mergedOutput = res2.nodes.find(n => n.id === res.spawnedIds[0])!;
    expect(mergedOutput.selected).toBe(true);
    expect(mergedOutput.url).toBe('/api/drafts/draft-ghi/file');
    expect(mergedOutput.takes.map((t: { url: string }) => t.url)).toEqual([
      '/api/drafts/draft-abc/file',
      '/api/drafts/draft-def/file',
      '/api/drafts/draft-ghi/file',
    ]);
    expect(mergedOutput.takes).toHaveLength(3);

    // 切换到较早的 Take 后节点输出 URL / assetId 同步更新，可继续作为下游输入
    const switched = setCanvasNodeActiveTake(res2.nodes, mergedOutput.id, mergedOutput.takes[1].id);
    expect(switched.changed).toBe(true);
    const switchedNode = switched.nodes.find(n => n.id === mergedOutput.id)!;
    expect(switchedNode.url).toBe('/api/drafts/draft-def/file');
    expect(switchedNode.assetId).toBe('draft-def');
    expect(switchedNode.activeTakeId).toBe(mergedOutput.takes[1].id);

    // 已有输出节点在再次运行时会复用并进入 pending 状态，失败时保留旧产物
    const pendingAgain = createPendingOutputNode(switched.nodes, res2.edges, 'gen-1', {
      taskId: 'task-3',
      kind: 'image',
    });
    expect(pendingAgain.nodes.find(n => n.id === mergedOutput.id)?.pendingTaskId).toBe('task-3');
    const failedAgain = removePendingOutputNode(pendingAgain.nodes, pendingAgain.edges, 'task-3');
    const keptNode = failedAgain.nodes.find(n => n.id === mergedOutput.id)!;
    expect(failedAgain.removed).toEqual([]);
    expect(keptNode.pendingTaskId).toBeUndefined();
    expect(keptNode.url).toBe('/api/drafts/draft-def/file');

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
    expect(take2.takeCount).toBe(3);
    expect(take2.activeTakeId).toBe(mergedOutput.takes[2].id);
    expect((take2.takes as Array<{ active?: boolean }>).filter(t => t.active)).toHaveLength(1);
    const contextText = formatCanvasContextForAgent(doc);
    expect(contextText).toContain('【当前绑定工作流画布状态】');
    expect(contextText).toContain('"stage": "asset"');
  });
});
