import type { CanvasDocument } from './canvas-store.js';
import type { TaskItem } from './tasks/types.js';
import {
  defaultCustomNodeParams,
  getCustomNodeManifest,
  localizeServerText,
  sanitizeCustomNodeParams,
} from './canvas-nodes.js';

export type AnyCanvasNode = Record<string, any> & {
  id: string;
  kind: 'image' | 'video' | 'text' | 'generator' | 'custom';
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

/** 节点当前可对外提供的媒体类型（image/video）；generator/text/未产出输出的 custom 返回 undefined。 */
export function canvasNodeOutputKind(node: AnyCanvasNode): 'image' | 'video' | undefined {
  if (node.kind === 'image') return 'image';
  if (node.kind === 'video') return 'video';
  if (node.kind === 'custom') {
    const manifest = getCustomNodeManifest(typeof node.pluginId === 'string' ? node.pluginId : undefined);
    return manifest?.output.kind;
  }
  return undefined;
}

export function canvasNodeHasOutput(node: AnyCanvasNode): boolean {
  if (node.kind === 'image' || node.kind === 'video') return true;
  if (node.kind === 'custom') return typeof node.result?.url === 'string' && Boolean(node.result.url);
  return false;
}

/** 节点是否已有真实可用的媒体产物（空占位输出节点不算已产出）。 */
export function canvasNodeHasProducedMedia(node: AnyCanvasNode): boolean {
  if (node.kind === 'image' || node.kind === 'video') {
    return Boolean(node.url) || normalizeCanvasMediaTakes(node).length > 0;
  }
  if (node.kind === 'custom') return typeof node.result?.url === 'string' && Boolean(node.result.url);
  return false;
}

export interface CanvasMediaTake {
  id: string;
  url: string;
  assetId?: string;
  filename?: string;
  generation?: Record<string, any>;
  naturalWidth?: number;
  naturalHeight?: number;
  createdAt?: number;
}

function sanitizeMediaTake(raw: unknown, fallbackId: string): CanvasMediaTake | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const item = raw as Record<string, any>;
  const url = typeof item.url === 'string' ? item.url.trim() : '';
  if (!url) return undefined;
  return {
    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : fallbackId,
    url,
    ...(typeof item.assetId === 'string' && item.assetId.trim() ? { assetId: item.assetId.trim() } : {}),
    ...(typeof item.filename === 'string' && item.filename.trim() ? { filename: item.filename.trim() } : {}),
    ...(item.generation && typeof item.generation === 'object' ? { generation: { ...item.generation } } : {}),
    ...(Number.isFinite(item.naturalWidth) && Number.isFinite(item.naturalHeight)
      ? { naturalWidth: Number(item.naturalWidth), naturalHeight: Number(item.naturalHeight) }
      : {}),
    ...(Number.isFinite(item.createdAt) ? { createdAt: Number(item.createdAt) } : {}),
  };
}

/** 统一读取图片/视频节点的历史产物列表；旧画布只有 url 时自动合成单个 Take。 */
export function normalizeCanvasMediaTakes(node: AnyCanvasNode): CanvasMediaTake[] {
  const rawTakes = Array.isArray(node.takes) ? node.takes : [];
  const takes = rawTakes
    .map((item: unknown, index: number) => sanitizeMediaTake(item, `take-${node.id}-${index}`))
    .filter((item): item is CanvasMediaTake => Boolean(item));
  if (takes.length > 0) return takes;
  if (typeof node.url === 'string' && node.url.trim()) {
    const legacy = sanitizeMediaTake({
      id: typeof node.activeTakeId === 'string' && node.activeTakeId.trim()
        ? node.activeTakeId
        : `take-legacy-${node.id}`,
      url: node.url,
      assetId: node.assetId,
      filename: node.title,
      generation: node.generation,
      naturalWidth: node.naturalWidth,
      naturalHeight: node.naturalHeight,
    }, `take-legacy-${node.id}`);
    return legacy ? [legacy] : [];
  }
  return [];
}

export function resolveCanvasActiveTake(node: AnyCanvasNode): CanvasMediaTake | undefined {
  const takes = normalizeCanvasMediaTakes(node);
  if (takes.length === 0) return undefined;
  if (typeof node.activeTakeId === 'string' && node.activeTakeId.trim()) {
    const byId = takes.find(take => take.id === node.activeTakeId!.trim());
    if (byId) return byId;
  }
  if (typeof node.url === 'string' && node.url.trim()) {
    const byUrl = takes.find(take => take.url === node.url);
    if (byUrl) return byUrl;
  }
  return takes[takes.length - 1];
}

function applyActiveTakeToNode(node: AnyCanvasNode, take: CanvasMediaTake): AnyCanvasNode {
  return {
    ...node,
    url: take.url,
    assetId: take.assetId,
    generation: take.generation,
    naturalWidth: take.naturalWidth,
    naturalHeight: take.naturalHeight,
    activeTakeId: take.id,
    selected: true,
  };
}

export function setCanvasNodeActiveTake(
  nodes: AnyCanvasNode[],
  nodeId: string,
  takeId: string,
): { nodes: AnyCanvasNode[]; changed: boolean; take?: CanvasMediaTake } {
  const node = nodes.find(item => item.id === nodeId);
  if (!node || (node.kind !== 'image' && node.kind !== 'video')) {
    return { nodes, changed: false };
  }
  const takes = normalizeCanvasMediaTakes(node);
  const take = takes.find(item => item.id === takeId);
  if (!take) return { nodes, changed: false };
  const active = resolveCanvasActiveTake(node);
  if (active?.id === take.id && node.url === take.url && node.activeTakeId === take.id) {
    return { nodes, changed: true, take };
  }
  return {
    nodes: nodes.map(item => item.id === nodeId
      ? applyActiveTakeToNode({ ...item, takes }, take)
      : item),
    changed: true,
    take,
  };
}

export function findGeneratorOutputNode(
  nodes: AnyCanvasNode[],
  edges: AnyCanvasEdge[],
  generatorNodeId: string,
): AnyCanvasNode | undefined {
  const outputIds = new Set(
    edges
      .filter(edge => edge.kind === 'output' && edge.sourceId === generatorNodeId)
      .map(edge => edge.targetId),
  );
  const candidates = nodes.filter(
    node => outputIds.has(node.id) && (node.kind === 'image' || node.kind === 'video'),
  );
  if (candidates.length === 0) return undefined;
  const withOutput = candidates.filter(node => normalizeCanvasMediaTakes(node).length > 0);
  return withOutput.find(node => node.selected === true)
    ?? withOutput[0]
    ?? candidates.find(node => node.selected === true)
    ?? candidates[0];
}

/**
 * 画布 PUT 由前端整份回写 nodes。generator/custom 的运行状态与产物由服务端任务/插件独占，
 * 合并时必须保留服务端字段，避免前端旧快照把失败错误或进行中状态覆盖掉。
 */
export function mergeCanvasRuntimeFields(
  existingNodes: AnyCanvasNode[],
  incomingNodes: AnyCanvasNode[],
): AnyCanvasNode[] {
  const existingById = new Map(existingNodes.map(node => [node.id, node]));
  return incomingNodes.map(node => {
    const existing = existingById.get(node.id);
    if (!existing || existing.kind !== node.kind) return node;
    if (node.kind === 'generator' && existing.kind === 'generator') {
      return {
        ...node,
        status: existing.status,
        progress: existing.progress,
        ...(existing.activeTaskId !== undefined ? { activeTaskId: existing.activeTaskId } : { activeTaskId: undefined }),
        ...(existing.error !== undefined ? { error: existing.error } : { error: undefined }),
      };
    }
    if (node.kind === 'custom' && existing.kind === 'custom') {
      return {
        ...node,
        status: existing.status,
        ...(existing.error !== undefined ? { error: existing.error } : { error: undefined }),
        ...(existing.result !== undefined ? { result: existing.result } : { result: undefined }),
      };
    }
    if ((node.kind === 'image' || node.kind === 'video') && (existing.kind === 'image' || existing.kind === 'video')) {
      // 媒体节点的产物、Takes 与当前采用版本由服务端生成任务/切换接口维护，避免旧快照覆盖。
      return {
        ...node,
        kind: existing.kind,
        url: existing.url,
        assetId: existing.assetId,
        generation: existing.generation,
        takes: existing.takes,
        activeTakeId: existing.activeTakeId,
        pendingTaskId: existing.pendingTaskId,
        naturalWidth: existing.naturalWidth ?? node.naturalWidth,
        naturalHeight: existing.naturalHeight ?? node.naturalHeight,
      };
    }
    return node;
  });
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
      const takes = normalizeCanvasMediaTakes(node);
      if (takes.length > 0) {
        const active = resolveCanvasActiveTake(node);
        base.takeCount = takes.length;
        if (active) base.activeTakeId = active.id;
        if (takes.length > 1) {
          base.takes = takes.map(take => ({
            id: take.id,
            ...(take.filename ? { filename: take.filename } : {}),
            ...(active && take.id === active.id ? { active: true } : {}),
            ...(typeof take.url === 'string' && !take.url.startsWith('data:') ? { url: take.url } : {}),
          }));
        }
      }
      if (node.generation?.workflowId) base.workflowId = node.generation.workflowId;
      if (node.generation?.prompt) base.promptPreview = String(node.generation.prompt).slice(0, 180);
    } else if (node.kind === 'custom') {
      const manifest = getCustomNodeManifest(typeof node.pluginId === 'string' ? node.pluginId : undefined);
      base.pluginId = node.pluginId;
      base.pluginTitle = manifest ? localizeServerText(manifest.title) : undefined;
      base.params = node.params && typeof node.params === 'object' ? node.params : {};
      base.status = node.status ?? 'idle';
      if (node.error) base.error = node.error;
      if (node.result?.naturalWidth && node.result?.naturalHeight) {
        base.size = `${node.result.naturalWidth}x${node.result.naturalHeight}`;
      }
      if (typeof node.result?.url === 'string' && !node.result.url.startsWith('data:')) {
        base.url = node.result.url;
      }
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
  kind: 'text' | 'generator' | 'custom' | 'image' | 'video';
  /** image/video 节点：由服务端解析后的可直接访问 URL */
  url?: string;
  assetId?: string;
  draftId?: string;
  /** image/video 节点来源：会话素材名（imageN）、素材文件名或本地媒体 URL */
  source?: string;
  asset?: string;
  assetName?: string;
  selected?: boolean;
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
  pluginId?: string;
  params?: Record<string, unknown>;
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
    if (input.kind !== 'text' && input.kind !== 'generator' && input.kind !== 'custom' && input.kind !== 'image' && input.kind !== 'video') {
      throw new Error(`canvas.add_nodes 仅支持 text、generator、custom、image、video 节点（收到: ${String((input as any).kind)}）`);
    }
    const defaultStage: CanvasStageColumn = input.stage ?? (input.kind === 'text' ? 'script' : 'asset');
    const colX = typeof input.x === 'number' && Number.isFinite(input.x)
      ? Math.round(input.x)
      : STAGE_COLUMN_X[defaultStage];
    const colY = typeof input.y === 'number' && Number.isFinite(input.y)
      ? Math.round(input.y)
      : findNextYInColumn(nextNodes, colX, 52, 80, input.kind);
    const id = input.id?.trim() || makeId(
      input.kind === 'text' ? 'text'
        : input.kind === 'custom' ? 'node'
          : input.kind === 'image' ? 'img'
            : input.kind === 'video' ? 'vid'
              : 'gen',
    );

    if (input.kind === 'image' || input.kind === 'video') {
      const url = typeof input.url === 'string' ? input.url.trim() : '';
      if (!url) throw new Error(`新增 ${input.kind} 节点缺少 url（请通过 source/assetName 指定会话素材或提供 url）`);
      const node: AnyCanvasNode = {
        id,
        kind: input.kind,
        title: input.title?.trim() || (input.kind === 'video' ? '视频' : '图片'),
        stage: defaultStage,
        x: colX,
        y: colY,
        width: input.width ?? 280,
        height: input.height ?? 220,
        zIndex: z++,
        url,
        ...(input.assetId ? { assetId: input.assetId } : {}),
        ...(input.selected !== undefined ? { selected: input.selected === true } : {}),
      };
      nextNodes.push(node);
      created.push(node);
    } else if (input.kind === 'custom') {
      const manifest = getCustomNodeManifest(input.pluginId);
      if (!manifest) throw new Error(`未知自定义节点: ${String(input.pluginId ?? '')}`);
      const node: AnyCanvasNode = {
        id,
        kind: 'custom',
        pluginId: manifest.id,
        title: input.title?.trim() || localizeServerText(manifest.title, manifest.id),
        stage: defaultStage,
        x: colX,
        y: colY,
        width: input.width ?? 320,
        height: input.height ?? 280,
        zIndex: z++,
        params: defaultCustomNodeParams(manifest, input.params && typeof input.params === 'object' ? input.params : undefined),
        status: 'idle',
      };
      nextNodes.push(node);
      created.push(node);
    } else if (input.kind === 'text') {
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
  activeTakeId?: string;
  params?: Record<string, unknown>;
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
      if (typeof patch.activeTakeId === 'string' && patch.activeTakeId.trim()) {
        const takes = normalizeCanvasMediaTakes(node);
        const take = takes.find(item => item.id === patch.activeTakeId!.trim());
        if (take) {
          Object.assign(next, applyActiveTakeToNode({ ...next, takes }, take));
        }
      }
    } else if (node.kind === 'custom') {
      if (patch.params && typeof patch.params === 'object') {
        const manifest = getCustomNodeManifest(node.pluginId);
        next.params = manifest
          ? sanitizeCustomNodeParams(manifest, patch.params, node.params && typeof node.params === 'object' ? node.params : undefined)
          : { ...(node.params ?? {}), ...patch.params };
      }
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
    if (source.kind === 'generator') {
      throw new Error(
        `禁止将 generator 节点「${source.title || source.id}」直接作为参考源；请改用已产出的真实媒体节点`,
      );
    }
    const sourceKind = canvasNodeOutputKind(source);
    if (!sourceKind) {
      throw new Error(
        `只能将已产出的 image/video/custom 节点连接到下游节点；「${source.title}」当前类型为 ${source.kind}`,
      );
    }
    if (source.kind === 'custom' && !canvasNodeHasOutput(source)) {
      throw new Error(`自定义节点「${source.title || source.id}」尚未产出结果，请先运行该节点后再连线`);
    }
    if (target.kind === 'custom') {
      const manifest = getCustomNodeManifest(typeof target.pluginId === 'string' ? target.pluginId : undefined);
      if (!manifest) throw new Error(`自定义节点「${target.title || target.id}」类型未知: ${String(target.pluginId ?? '')}`);
      const rawInputId = typeof link.targetInputId === 'string' ? link.targetInputId.trim() : '';
      const slot = rawInputId
        ? manifest.inputs.find(input => input.id === rawInputId)
        : manifest.inputs.length === 1 ? manifest.inputs[0] : undefined;
      if (!slot) {
        const list = manifest.inputs.map(input => `${input.id} (${input.kind})`).join('、') || '无输入';
        throw new Error(`自定义节点「${target.title || target.id}」不存在输入槽位 "${rawInputId}"；合法槽位：${list}`);
      }
      if (slot.kind !== sourceKind) {
        throw new Error(`槽位 "${slot.id}" 仅接受 ${slot.kind} 类型素材，但「${source.title || source.id}」为 ${sourceKind}`);
      }
      if (!slot.multiple) {
        edges = edges.filter(e => !(e.kind === 'reference' && e.targetId === target.id && e.targetInputId === slot.id));
      }
      const exists = edges.some(
        e => e.kind === 'reference' && e.sourceId === source.id && e.targetId === target.id && e.targetInputId === slot.id,
      );
      if (exists) continue;
      const edge: AnyCanvasEdge = {
        id: makeId('edge'),
        sourceId: source.id,
        targetId: target.id,
        targetInputId: slot.id,
        kind: 'reference',
      };
      edges.push(edge);
      connected.push(edge);
      continue;
    }
    if (target.kind !== 'generator') {
      throw new Error(`目标节点「${target.title}」必须是 generator 或 custom 类型（当前为 ${target.kind}）`);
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

function pendingOutputBoxSize(genNode: AnyCanvasNode): { width: number; height: number } {
  const params: Record<string, unknown> = genNode.paramValues && typeof genNode.paramValues === 'object'
    ? genNode.paramValues
    : {};
  let ratio: number | null = null;
  const width = Number(params.width);
  const height = Number(params.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    ratio = width / height;
  }
  if (ratio === null) {
    const candidates = [params.option, params.ratio, params.aspect_ratio, params.size, genNode.ratio]
      .filter((value): value is string => typeof value === 'string');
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
  const safeRatio = ratio ?? 1;
  if (safeRatio >= 1) {
    const mediaW = 320;
    const mediaH = Math.max(100, Math.round(mediaW / safeRatio));
    return { width: mediaW, height: mediaH + 32 };
  }
  const mediaH = 360;
  const mediaW = Math.max(140, Math.round(mediaH * safeRatio));
  return { width: mediaW, height: mediaH + 32 };
}

/** 为生成器预先创建空的输出媒体节点与 output 连线，便于在首次生成前就搭好下游连接。 */
export function ensureGeneratorOutputPlaceholder(
  nodes: AnyCanvasNode[],
  edges: AnyCanvasEdge[],
  generatorNodeId: string,
  kind: 'image' | 'video',
): { nodes: AnyCanvasNode[]; edges: AnyCanvasEdge[]; nodeId?: string; created: boolean } {
  const genNode = nodes.find(n => n.id === generatorNodeId);
  if (!genNode || genNode.kind !== 'generator') return { nodes, edges, created: false };
  const existing = findGeneratorOutputNode(nodes, edges, generatorNodeId);
  if (existing) return { nodes, edges, nodeId: existing.id, created: false };
  const box = pendingOutputBoxSize(genNode);
  const id = makeId('gen-out');
  const node: AnyCanvasNode = {
    id,
    kind,
    title: `${genNode.title || '生成'} 输出`,
    ...(genNode.stage ? { stage: genNode.stage } : {}),
    x: Math.round((Number(genNode.x) || 0) + (Number(genNode.width) || 320) + 96),
    y: Math.round(Number(genNode.y) || 0),
    width: box.width,
    height: box.height,
    zIndex: nextZ(nodes),
    url: '',
    takes: [],
    selected: true,
  };
  const edge: AnyCanvasEdge = {
    id: makeId('edge'),
    sourceId: generatorNodeId,
    targetId: id,
    kind: 'output',
  };
  return { nodes: [...nodes, node], edges: [...edges, edge], nodeId: id, created: true };
}

/**
 * 生成器开始执行时复用其唯一的输出节点（首次才创建），供前端展示实时预览；
 * 后续每次生成都会把结果作为新 Take 追加到同一个节点。
 */
export function createPendingOutputNode(
  nodes: AnyCanvasNode[],
  edges: AnyCanvasEdge[],
  generatorNodeId: string,
  input: { taskId: string; kind: 'image' | 'video'; prompt?: string },
): { nodes: AnyCanvasNode[]; edges: AnyCanvasEdge[]; nodeId?: string } {
  const genNode = nodes.find(n => n.id === generatorNodeId);
  if (!genNode || genNode.kind !== 'generator') return { nodes, edges };
  const existing = findGeneratorOutputNode(nodes, edges, generatorNodeId);
  if (existing) {
    const hasOutput = normalizeCanvasMediaTakes(existing).length > 0;
    const promptTitle = (input.prompt || '').trim();
    const title = hasOutput
      ? existing.title
      : promptTitle
        ? `${promptTitle.slice(0, 12)} · 生成中`
        : `${genNode.title || '生成'} · 生成中`;
    return {
      nodes: nodes.map(n => n.id === existing.id
        ? {
            ...n,
            ...(hasOutput ? {} : { kind: input.kind }),
            title,
            pendingTaskId: input.taskId,
            pendingCreated: false,
          }
        : n),
      edges,
      nodeId: existing.id,
    };
  }
  const box = pendingOutputBoxSize(genNode);
  const id = makeId('gen-out');
  const promptTitle = (input.prompt || '').trim();
  const node: AnyCanvasNode = {
    id,
    kind: input.kind,
    title: promptTitle
      ? `${promptTitle.slice(0, 12)} · 生成中`
      : `${genNode.title || '生成'} · 生成中`,
    ...(genNode.stage ? { stage: genNode.stage } : {}),
    x: Math.round((Number(genNode.x) || 0) + (Number(genNode.width) || 320) + 96),
    y: Math.round((Number(genNode.y) || 0) + 0),
    width: box.width,
    height: box.height,
    zIndex: nextZ(nodes),
    url: '',
    takes: [],
    pendingTaskId: input.taskId,
    pendingCreated: true,
  };
  const edge: AnyCanvasEdge = {
    id: makeId('edge'),
    sourceId: generatorNodeId,
    targetId: id,
    kind: 'output',
  };
  return { nodes: [...nodes, node], edges: [...edges, edge], nodeId: id };
}

/** 任务失败/取消时清理首次创建的预览占位节点；已有产物的节点只清除生成中状态。 */
export function removePendingOutputNode(
  nodes: AnyCanvasNode[],
  edges: AnyCanvasEdge[],
  taskId: string,
): { nodes: AnyCanvasNode[]; edges: AnyCanvasEdge[]; removed: string[] } {
  const matched = nodes.filter(n => n.pendingTaskId === taskId);
  if (matched.length === 0) return { nodes, edges, removed: [] };
  const removedSet = new Set(
    matched
      .filter(n => n.pendingCreated === true && !n.url && normalizeCanvasMediaTakes(n).length === 0)
      .map(n => n.id),
  );
  const cleared = new Set(matched.filter(n => !removedSet.has(n.id)).map(n => n.id));
  const nextNodes = nodes
    .filter(n => !removedSet.has(n.id))
    .map(n => (cleared.has(n.id) ? { ...n, pendingTaskId: undefined, pendingCreated: undefined } : n));
  const nextEdges = removedSet.size === 0
    ? edges
    : edges.filter(e => !removedSet.has(e.sourceId) && !removedSet.has(e.targetId));
  return { nodes: nextNodes, edges: nextEdges, removed: [...removedSet] };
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
  const placeholder = nodes.find(
    n => n.pendingTaskId === task.id && (n.kind === 'image' || n.kind === 'video'),
  );

  if (mediaOutputs.length === 0) {
    const removeIds = new Set<string>();
    const nextNodes = nodes
      .map(n => {
        if (n.id === generatorNodeId) {
          return { ...n, status: 'done', progress: 100, activeTaskId: undefined, error: undefined };
        }
        if (placeholder && n.id === placeholder.id) {
          if (n.pendingCreated === true && !n.url && normalizeCanvasMediaTakes(n).length === 0) {
            removeIds.add(n.id);
            return n;
          }
          return { ...n, pendingTaskId: undefined, pendingCreated: undefined };
        }
        return n;
      })
      .filter(n => !removeIds.has(n.id));
    const nextEdges = removeIds.size === 0
      ? edges
      : edges.filter(e => !removeIds.has(e.targetId) && !removeIds.has(e.sourceId));
    return { nodes: nextNodes, edges: nextEdges, spawnedIds: [] };
  }

  const existingTarget = placeholder ?? findGeneratorOutputNode(nodes, edges, generatorNodeId);
  let workingNodes = nodes;
  let workingEdges = edges;
  let target = existingTarget;
  if (!target) {
    const first = mediaOutputs[0]!;
    const box = outputMediaBoxSize({ generation: first.generation }, task);
    const id = makeId('gen-out');
    target = {
      id,
      kind: first.kind === 'video' ? 'video' : 'image',
      title: first.filename || `${genNode.title || '生成'} 输出`,
      ...(genNode.stage ? { stage: genNode.stage } : {}),
      x: Math.round((Number(genNode.x) || 0) + (Number(genNode.width) || 320) + 96),
      y: Math.round(Number(genNode.y) || 0),
      width: box.width,
      height: box.height,
      zIndex: nextZ(nodes),
      url: '',
      takes: [],
      selected: true,
    };
    workingNodes = [...nodes, target];
    workingEdges = [...edges, {
      id: makeId('edge'),
      sourceId: generatorNodeId,
      targetId: id,
      kind: 'output',
    } as AnyCanvasEdge];
  }

  const previousTakes = normalizeCanvasMediaTakes(target);
  const newTakes: CanvasMediaTake[] = mediaOutputs.map(output => {
    const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(output.url);
    const generation = {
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
    };
    return {
      id: makeId('take'),
      url: output.url,
      ...(draftMatch?.[1] ? { assetId: draftMatch[1] } : {}),
      ...(output.filename ? { filename: output.filename } : {}),
      generation,
      createdAt: output.generation?.createdAt ?? task.createdAt ?? Date.now(),
    };
  });
  const nextTakes = [...previousTakes, ...newTakes];
  const activeTake = nextTakes[nextTakes.length - 1]!;
  const hadOutput = previousTakes.length > 0;
  const box = outputMediaBoxSize({ generation: activeTake.generation }, task);
  const activeKind = mediaOutputs[mediaOutputs.length - 1]!.kind === 'video' ? 'video' : 'image';
  const updatedTarget: AnyCanvasNode = {
    ...target,
    kind: activeKind,
    title: hadOutput
      ? target.title
      : (mediaOutputs[0]?.filename || target.title || 'Output'),
    url: activeTake.url,
    assetId: activeTake.assetId,
    generation: activeTake.generation,
    naturalWidth: activeTake.naturalWidth,
    naturalHeight: activeTake.naturalHeight,
    takes: nextTakes,
    activeTakeId: activeTake.id,
    selected: true,
    pendingTaskId: undefined,
    pendingCreated: undefined,
    activeTaskId: undefined,
    ...(hadOutput ? {} : { width: box.width, height: box.height }),
  };

  const siblingOutputIds = new Set(
    workingEdges
      .filter(edge => edge.kind === 'output' && edge.sourceId === generatorNodeId && edge.targetId !== target!.id)
      .map(edge => edge.targetId),
  );
  const nextNodes = workingNodes.map(n => {
    if (n.id === generatorNodeId) {
      return { ...n, status: 'done', progress: 100, activeTaskId: undefined, error: undefined };
    }
    if (n.id === target!.id) return updatedTarget;
    if (siblingOutputIds.has(n.id) && (n.kind === 'image' || n.kind === 'video') && n.selected === true) {
      return { ...n, selected: false };
    }
    return n;
  });
  let nextEdges = workingEdges;
  if (!nextEdges.some(edge => edge.kind === 'output' && edge.sourceId === generatorNodeId && edge.targetId === target!.id)) {
    nextEdges = [...nextEdges, {
      id: makeId('edge'),
      sourceId: generatorNodeId,
      targetId: target!.id,
      kind: 'output',
    } as AnyCanvasEdge];
  }
  return { nodes: nextNodes, edges: nextEdges, spawnedIds: [target!.id] };
}
