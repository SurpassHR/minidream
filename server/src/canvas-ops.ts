import type { CanvasDocument } from './canvas-store.js';
import type { TaskItem } from './tasks/types.js';

export type AnyCanvasNode = Record<string, any> & {
  id: string;
  kind: 'image' | 'video' | 'text' | 'generator';
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  title: string;
  stage?: CanvasStageColumn;
  selected?: boolean;
};

export type AnyCanvasEdge = Record<string, any> & {
  id: string;
  sourceId: string;
  targetId: string;
  targetInputId?: string;
  kind: 'reference' | 'output';
};

export type CanvasStageColumn = 'script' | 'asset' | 'scene' | 'video';

export const STAGE_COLUMN_X: Record<CanvasStageColumn, number> = {
  script: 80,
  asset: 500,
  scene: 980,
  video: 1460,
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function nextZ(nodes: AnyCanvasNode[]): number {
  return nodes.reduce((max, n) => Math.max(max, Number(n.zIndex) || 0), 0) + 1;
}

export const MAX_GENERATOR_NODE_HEIGHT = 560;

function outputMediaBoxSize(
  output: { generation?: { params?: Record<string, unknown>; ratio?: string } },
  task: TaskItem,
): { width: number; height: number } {
  const params: Record<string, unknown> = {
    ...(task.generationParams ?? {}),
    ...((output.generation?.params && typeof output.generation.params === 'object') ? output.generation.params : {}),
  };
  let ratio: number | null = null;
  const width = Number(params.width);
  const height = Number(params.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    ratio = width / height;
  }
  if (ratio === null) {
    const candidates = [
      params.option,
      params.ratio,
      params.aspect_ratio,
      params.size,
      output.generation?.ratio,
      task.ratio,
    ].filter((value): value is string => typeof value === 'string');
    for (const candidate of candidates) {
      const match = /(\d+(?:\.\d+)?)\s*[:：xX/]\s*(\d+(?:\.\d+)?)/.exec(candidate);
      if (!match) continue;
      const w = Number(match[1]);
      const h = Number(match[2]);
      if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
        ratio = w / h;
        break;
      }
    }
  }
  if (ratio === null) return { width: 300, height: 220 };
  if (ratio >= 1) {
    const mediaW = 320;
    const mediaH = Math.max(100, Math.round(mediaW / ratio));
    return { width: mediaW, height: mediaH + 32 };
  }
  const mediaH = 360;
  const mediaW = Math.max(140, Math.round(mediaH * ratio));
  return { width: mediaW, height: mediaH + 32 };
}

function findNextYInColumn(
  nodes: AnyCanvasNode[],
  x: number,
  gap = 52,
  startY = 80,
  kind?: AddCanvasNodeInput['kind'],
): number {
  const inColumn = nodes.filter(n => Math.abs((Number(n.x) || 0) - x) < 240);
  if (inColumn.length === 0) return startY;
  const maxBottom = inColumn.reduce((max, n) => {
    const storedHeight = Number(n.height) || 260;
    const effectiveHeight = n.kind === 'generator' || kind === 'generator'
      ? Math.max(MAX_GENERATOR_NODE_HEIGHT, storedHeight)
      : storedHeight;
    return Math.max(max, (Number(n.y) || 0) + effectiveHeight);
  }, startY);
  return Math.round(maxBottom + gap);
}

export function summarizeCanvasForLlm(doc: CanvasDocument): Record<string, unknown> {
  const outputSourceByTarget = new Map<string, string>();
  for (const edge of doc.edges as AnyCanvasEdge[]) {
    if (edge.kind === 'output') {
      outputSourceByTarget.set(edge.targetId, edge.sourceId);
    }
  }

  const nodes = (doc.nodes as AnyCanvasNode[]).map(node => {
    const base: Record<string, unknown> = {
      id: node.id,
      kind: node.kind,
      title: node.title,
      ...(node.stage ? { stage: node.stage } : {}),
      x: node.x,
      y: node.y,
    };
    if (node.kind === 'text') {
      base.tone = node.tone;
      base.content = typeof node.content === 'string' ? node.content.slice(0, 800) : '';
    } else if (node.kind === 'image' || node.kind === 'video') {
      base.selected = node.selected === true;
      const sourceGeneratorId = outputSourceByTarget.get(node.id);
      if (sourceGeneratorId) base.sourceGeneratorId = sourceGeneratorId;
      if (node.assetId) base.assetId = node.assetId;
      if (node.naturalWidth && node.naturalHeight) {
        base.size = `${node.naturalWidth}x${node.naturalHeight}`;
      }
      if (typeof node.url === 'string' && !node.url.startsWith('data:')) {
        base.url = node.url;
      }
      if (node.generation?.workflowId) base.workflowId = node.generation.workflowId;
      if (node.generation?.prompt) base.promptPreview = String(node.generation.prompt).slice(0, 180);
    } else if (node.kind === 'generator') {
      base.providerId = node.providerId ?? 'default';
      base.workflowId = node.workflowId ?? node.model;
      base.status = node.status ?? 'idle';
      if (node.error) base.error = node.error;
      if (typeof node.prompt === 'string' && node.prompt.trim()) {
        base.prompt = node.prompt.slice(0, 500);
      }
      if (node.textInputs && typeof node.textInputs === 'object') {
        base.textInputs = node.textInputs;
      }
      if (node.paramValues && typeof node.paramValues === 'object' && Object.keys(node.paramValues).length > 0) {
        base.paramValues = node.paramValues;
      }
    }
    return base;
  });

  const edges = (doc.edges as AnyCanvasEdge[]).map(edge => ({
    id: edge.id,
    kind: edge.kind,
    sourceId: edge.sourceId,
    targetId: edge.targetId,
    ...(edge.targetInputId ? { targetInputId: edge.targetInputId } : {}),
  }));

  return {
    id: doc.id,
    title: doc.title,
    ...(doc.workflow ? { workflow: doc.workflow } : {}),
    updatedAt: doc.updatedAt,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges,
  };
}

export function formatCanvasContextForAgent(doc: CanvasDocument): string {
  const summary = summarizeCanvasForLlm(doc);
  return [
    '【当前绑定工作流画布状态】',
    '以下是用户右侧分屏画布的实时单一事实源（用户在分屏中的手动修改、删改节点与 selected=true 的采用版本均优先于旧对话记忆）：',
    JSON.stringify(summary, null, 2),
  ].join('\n');
}

export interface AddCanvasNodeInput {
  id?: string;
  kind: 'text' | 'generator';
  title?: string;
  stage?: CanvasStageColumn;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  content?: string;
  tone?: 'neutral' | 'blue' | 'amber' | 'green';
  providerId?: string;
  workflowId?: string;
  mode?: 'image' | 'video';
  prompt?: string;
  textInputs?: Record<string, string>;
  paramValues?: Record<string, unknown>;
  lora_overrides?: unknown;
  loraOverrides?: unknown;
  ratio?: string;
}

function loraPatchOf(input: { lora_overrides?: unknown; loraOverrides?: unknown }): unknown {
  if (input.lora_overrides !== undefined) return input.lora_overrides;
  return input.loraOverrides;
}

function mergeParamValues(
  prev: Record<string, unknown> | undefined,
  patch: Record<string, unknown> | undefined,
  lora: unknown,
): Record<string, unknown> | undefined {
  const hasPatch = patch !== undefined && patch !== null && typeof patch === 'object';
  if (!hasPatch && lora === undefined) return prev;
  const next: Record<string, unknown> = { ...(prev ?? {}) };
  if (hasPatch) {
    Object.assign(next, patch);
    if (patch.loraOverrides !== undefined && patch.lora_overrides === undefined) {
      delete next.loraOverrides;
      next.lora_overrides = patch.loraOverrides;
    } else if (patch.lora_overrides !== undefined) {
      delete next.loraOverrides;
    }
  }
  if (lora !== undefined) next.lora_overrides = lora;
  return next;
}

export function addCanvasNodes(
  existingNodes: AnyCanvasNode[],
  inputs: AddCanvasNodeInput[],
): { nodes: AnyCanvasNode[]; created: AnyCanvasNode[] } {
  const nextNodes = existingNodes.map(n => ({ ...n }));
  const created: AnyCanvasNode[] = [];
  let z = nextZ(nextNodes);

  for (const input of inputs) {
    if (input.kind !== 'text' && input.kind !== 'generator') {
      throw new Error(`canvas.add_nodes 仅支持 text 或 generator 节点（收到: ${String((input as any).kind)}）`);
    }
    const defaultStage: CanvasStageColumn = input.stage ?? (input.kind === 'text' ? 'script' : 'asset');
    const colX = typeof input.x === 'number' && Number.isFinite(input.x)
      ? Math.round(input.x)
      : STAGE_COLUMN_X[defaultStage];
    const colY = typeof input.y === 'number' && Number.isFinite(input.y)
      ? Math.round(input.y)
      : findNextYInColumn(nextNodes, colX, 52, 80, input.kind);
    const id = input.id?.trim() || makeId(input.kind === 'text' ? 'text' : 'gen');

    if (input.kind === 'text') {
      const textContent = input.content ?? '';
      const node: AnyCanvasNode = {
        id,
        kind: 'text',
        title: input.title?.trim() || '剧本 / 笔记',
        stage: defaultStage,
        x: colX,
        y: colY,
        width: input.width ?? 320,
        height: input.height ?? Math.max(240, Math.min(520, Math.ceil(textContent.length / 22) * 20 + 96)),
        zIndex: z++,
        tone: input.tone ?? 'blue',
        content: textContent,
      };
      nextNodes.push(node);
      created.push(node);
    } else {
      const workflowId = input.workflowId?.trim() || 'demo-flux';
      const prompt = input.prompt ?? '';
      const textInputs = input.textInputs && typeof input.textInputs === 'object'
        ? { ...input.textInputs }
        : prompt
          ? { prompt }
          : {};
      const node: AnyCanvasNode = {
        id,
        kind: 'generator',
        title: input.title?.trim() || workflowId,
        stage: defaultStage,
        x: colX,
        y: colY,
        width: input.width ?? 380,
        height: input.height ?? Math.max(420, 210 + Math.min(360, Math.max(96, Math.ceil(prompt.length / 28) * 20 + 52))),
        zIndex: z++,
        providerId: input.providerId?.trim() || 'default',
        workflowId,
        model: workflowId,
        mode: input.mode ?? 'image',
        prompt,
        textInputs,
        paramValues: mergeParamValues(
          undefined,
          input.paramValues && typeof input.paramValues === 'object' ? input.paramValues : undefined,
          loraPatchOf(input),
        ) ?? {},
        paramsExpanded: false,
        ratio: input.ratio ?? '16:9',
        status: 'idle',
        progress: 0,
      };
      nextNodes.push(node);
      created.push(node);
    }
  }

  return { nodes: nextNodes, created };
}

export interface UpdateCanvasNodeInput {
  id: string;
  title?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  content?: string;
  tone?: 'neutral' | 'blue' | 'amber' | 'green';
  providerId?: string;
  workflowId?: string;
  prompt?: string;
  textInputs?: Record<string, string>;
  paramValues?: Record<string, unknown>;
  lora_overrides?: unknown;
  loraOverrides?: unknown;
  ratio?: string;
  selected?: boolean;
}

export function updateCanvasNodes(
  existingNodes: AnyCanvasNode[],
  updates: UpdateCanvasNodeInput[],
): { nodes: AnyCanvasNode[]; updated: string[] } {
  const patchMap = new Map(updates.map(u => [u.id, u]));
  const updated: string[] = [];

  const nodes = existingNodes.map(node => {
    const patch = patchMap.get(node.id);
    if (!patch) return node;
    updated.push(node.id);
    const next: AnyCanvasNode = { ...node };
    if (patch.title !== undefined) next.title = patch.title;
    if (typeof patch.x === 'number') next.x = Math.round(patch.x);
    if (typeof patch.y === 'number') next.y = Math.round(patch.y);
    if (typeof patch.width === 'number') next.width = Math.round(patch.width);
    if (typeof patch.height === 'number') next.height = Math.round(patch.height);
    if (node.kind === 'text') {
      if (patch.content !== undefined) next.content = patch.content;
      if (patch.tone !== undefined) next.tone = patch.tone;
    } else if (node.kind === 'image' || node.kind === 'video') {
      if (typeof patch.selected === 'boolean') next.selected = patch.selected;
    } else if (node.kind === 'generator') {
      if (patch.providerId !== undefined) next.providerId = patch.providerId;
      if (patch.workflowId !== undefined) {
        next.workflowId = patch.workflowId;
        next.model = patch.workflowId;
      }
      if (patch.prompt !== undefined) {
        next.prompt = patch.prompt;
        // 画布节点同时保存 prompt 与 textInputs（前者供 Agent/MCP，后者供文本输入框）；保持同步，避免显示旧提示词
        const prevInputs = node.textInputs && typeof node.textInputs === 'object' ? node.textInputs : {};
        const keys = Object.keys(prevInputs);
        if (keys.length === 0 || keys.includes('prompt') || keys.length === 1) {
          next.textInputs = { ...prevInputs, prompt: patch.prompt };
        }
      }
      if (patch.textInputs !== undefined) {
        next.textInputs = { ...(node.textInputs ?? {}), ...patch.textInputs };
        if (next.textInputs.prompt !== undefined) next.prompt = next.textInputs.prompt;
      }
      const nextParams = mergeParamValues(
        node.paramValues && typeof node.paramValues === 'object' ? node.paramValues : undefined,
        patch.paramValues !== undefined ? patch.paramValues : undefined,
        loraPatchOf(patch),
      );
      if (nextParams !== undefined) {
        next.paramValues = nextParams;
      }
      if (patch.ratio !== undefined) next.ratio = patch.ratio;
    }
    return next;
  });

  return { nodes, updated };
}

export function deleteCanvasNodes(
  existingNodes: AnyCanvasNode[],
  existingEdges: AnyCanvasEdge[],
  ids: string[],
): { nodes: AnyCanvasNode[]; edges: AnyCanvasEdge[]; deleted: string[] } {
  const idSet = new Set(ids);
  const deleted = existingNodes.filter(n => idSet.has(n.id)).map(n => n.id);
  const nodes = existingNodes.filter(n => !idSet.has(n.id));
  const edges = existingEdges.filter(e => !idSet.has(e.sourceId) && !idSet.has(e.targetId));
  return { nodes, edges, deleted };
}

export interface ConnectCanvasInput {
  sourceId: string;
  targetId: string;
  targetInputId?: string;
  /** file_list 等多值槽位追加连线，不替换该槽位已有连线 */
  append?: boolean;
}

/**
 * 严格约束画布连线规则：仅允许已生成的真实 image/video 节点连接到 generator 节点的参考槽位，
 * 禁止 generator -> generator 的虚拟连线。
 */
export function connectCanvasNodes(
  nodes: AnyCanvasNode[],
  existingEdges: AnyCanvasEdge[],
  links: ConnectCanvasInput[],
): { edges: AnyCanvasEdge[]; connected: AnyCanvasEdge[] } {
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  let edges = [...existingEdges];
  const connected: AnyCanvasEdge[] = [];

  for (const link of links) {
    const source = nodeMap.get(link.sourceId);
    const target = nodeMap.get(link.targetId);
    if (!source) throw new Error(`找不到源节点: ${link.sourceId}`);
    if (!target) throw new Error(`找不到目标节点: ${link.targetId}`);
    if (source.kind !== 'image' && source.kind !== 'video') {
      throw new Error(
        `只能将已生成的 image/video 节点连接到生成器节点；「${source.title}」当前类型为 ${source.kind}，请先运行它生成真实素材后再连线`,
      );
    }
    if (target.kind !== 'generator') {
      throw new Error(`目标节点「${target.title}」必须是 generator 类型（当前为 ${target.kind}）`);
    }

    if (link.targetInputId) {
      if (!link.append) {
        edges = edges.filter(
          e => !(e.kind === 'reference' && e.targetId === link.targetId && e.targetInputId === link.targetInputId),
        );
      }
    } else {
      const exists = edges.some(
        e => e.kind === 'reference' && e.sourceId === link.sourceId && e.targetId === link.targetId,
      );
      if (exists) continue;
    }

    const edge: AnyCanvasEdge = {
      id: makeId('edge'),
      sourceId: link.sourceId,
      targetId: link.targetId,
      ...(link.targetInputId ? { targetInputId: link.targetInputId } : {}),
      kind: 'reference',
    };
    edges.push(edge);
    connected.push(edge);
  }

  return { edges, connected };
}

export function disconnectCanvasEdges(
  existingEdges: AnyCanvasEdge[],
  edgeIds: string[],
): { edges: AnyCanvasEdge[]; removed: string[] } {
  const idSet = new Set(edgeIds);
  const removed = existingEdges.filter(e => idSet.has(e.id)).map(e => e.id);
  const edges = existingEdges.filter(e => !idSet.has(e.id));
  return { edges, removed };
}

export function appendTaskOutputsToCanvas(
  nodes: AnyCanvasNode[],
  edges: AnyCanvasEdge[],
  generatorNodeId: string,
  task: TaskItem,
): { nodes: AnyCanvasNode[]; edges: AnyCanvasEdge[]; spawnedIds: string[] } {
  const genNode = nodes.find(n => n.id === generatorNodeId);
  if (!genNode || genNode.kind !== 'generator') {
    return { nodes, edges, spawnedIds: [] };
  }

  const mediaOutputs = (task.outputs ?? []).filter(o => o.kind === 'image' || o.kind === 'video');
  const existingOutputIds = new Set(
    edges.filter(e => e.sourceId === generatorNodeId && e.kind === 'output').map(e => e.targetId),
  );
  const existingOutCount = existingOutputIds.size;
  let z = nextZ(nodes);
  const spawnedNodes: AnyCanvasNode[] = [];
  const spawnedEdges: AnyCanvasEdge[] = [];
  const spawnedIds: string[] = [];

  mediaOutputs.forEach((output, idx) => {
    const outId = makeId('gen-out');
    spawnedIds.push(outId);
    const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(output.url);
    const box = outputMediaBoxSize({ generation: output.generation }, task);
    spawnedNodes.push({
      id: outId,
      kind: output.kind === 'video' ? 'video' : 'image',
      title: output.filename || `Output #${existingOutCount + idx + 1}`,
      ...(genNode.stage ? { stage: genNode.stage } : {}),
      selected: idx === 0,
      x: Math.round((Number(genNode.x) || 0) + (Number(genNode.width) || 320) + 96),
      y: Math.round((Number(genNode.y) || 0) + (existingOutCount + idx) * Math.max(260, box.height + 24)),
      width: box.width,
      height: box.height,
      zIndex: z++,
      url: output.url,
      ...(draftMatch?.[1] ? { assetId: draftMatch[1] } : {}),
      generation: {
        taskId: output.generation?.taskId ?? task.id,
        workflowId: output.generation?.workflowId ?? task.workflowId,
        prompt: output.generation?.prompt ?? task.prompt,
        params: {
          ...(task.generationParams ?? {}),
          ...(output.generation?.params ?? {}),
        },
        ratio: output.generation?.ratio ?? task.ratio,
        size: output.generation?.size ?? task.size,
        createdAt: output.generation?.createdAt ?? task.createdAt,
      },
    });
    spawnedEdges.push({
      id: makeId('edge'),
      sourceId: generatorNodeId,
      targetId: outId,
      kind: 'output',
    });
  });

  const hasNewMedia = mediaOutputs.length > 0;
  const nextNodes = [
    ...nodes.map(n => {
      if (n.id === generatorNodeId) {
        return { ...n, status: 'done', progress: 100, activeTaskId: undefined, error: undefined };
      }
      if (hasNewMedia && existingOutputIds.has(n.id) && (n.kind === 'image' || n.kind === 'video')) {
        return { ...n, selected: false };
      }
      return n;
    }),
    ...spawnedNodes,
  ];
  const nextEdges = [...edges, ...spawnedEdges];
  return { nodes: nextNodes, edges: nextEdges, spawnedIds };
}
