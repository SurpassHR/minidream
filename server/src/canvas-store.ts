import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type ShortVideoStage = 'concept' | 'script' | 'asset' | 'video' | 'assembly';

export const SHORT_VIDEO_STAGES: readonly ShortVideoStage[] = [
  'concept',
  'script',
  'asset',
  'video',
  'assembly',
];

export interface CanvasFinalCutRecord {
  draftId: string;
  url: string;
  clipNodeIds: string[];
  createdAt: number;
}

export interface CanvasWorkflowMeta {
  kind: 'short-video';
  stage: ShortVideoStage;
  shotOrder?: string[];
  finalCut?: CanvasFinalCutRecord;
}

export interface CanvasViewportData {
  x: number;
  y: number;
  scale: number;
}

export interface CanvasDocument {
  id: string;
  title: string;
  version: 1;
  nodes: unknown[];
  edges: unknown[];
  viewport: CanvasViewportData;
  workflow?: CanvasWorkflowMeta;
  createdAt: number;
  updatedAt: number;
}

export interface CanvasSummary {
  id: string;
  title: string;
  nodeCount: number;
  workflowStage?: ShortVideoStage;
  createdAt: number;
  updatedAt: number;
}

function normalizeWorkflowMeta(raw: unknown): CanvasWorkflowMeta | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const stage = typeof obj.stage === 'string' && SHORT_VIDEO_STAGES.includes(obj.stage as ShortVideoStage)
    ? (obj.stage as ShortVideoStage)
    : undefined;
  if (!stage) return undefined;
  const meta: CanvasWorkflowMeta = {
    kind: 'short-video',
    stage,
  };
  if (Array.isArray(obj.shotOrder)) {
    meta.shotOrder = obj.shotOrder.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
  }
  if (obj.finalCut && typeof obj.finalCut === 'object') {
    const fc = obj.finalCut as Record<string, unknown>;
    if (
      typeof fc.draftId === 'string' &&
      typeof fc.url === 'string' &&
      Array.isArray(fc.clipNodeIds) &&
      typeof fc.createdAt === 'number'
    ) {
      meta.finalCut = {
        draftId: fc.draftId,
        url: fc.url,
        clipNodeIds: fc.clipNodeIds.filter((id): id is string => typeof id === 'string'),
        createdAt: fc.createdAt,
      };
    }
  }
  return meta;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export class CanvasStore {
  private dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private assertId(id: string): string {
    const trimmed = id.trim();
    if (!VALID_ID_RE.test(trimmed)) {
      throw new Error(`Invalid canvas id: ${id}`);
    }
    return trimmed;
  }

  private filePath(id: string): string {
    return path.join(this.dir, `${this.assertId(id)}.json`);
  }

  list(): CanvasSummary[] {
    if (!existsSync(this.dir)) return [];
    const summaries: CanvasSummary[] = [];
    for (const entry of readdirSync(this.dir)) {
      if (!entry.endsWith('.json')) continue;
      const file = path.join(this.dir, entry);
      try {
        const doc = JSON.parse(readFileSync(file, 'utf8')) as Partial<CanvasDocument>;
        if (!doc || typeof doc.id !== 'string' || !Array.isArray(doc.nodes)) continue;
        const workflow = normalizeWorkflowMeta(doc.workflow);
        summaries.push({
          id: doc.id,
          title: typeof doc.title === 'string' && doc.title.trim() ? doc.title : doc.id,
          nodeCount: doc.nodes.length,
          ...(workflow ? { workflowStage: workflow.stage } : {}),
          createdAt: typeof doc.createdAt === 'number' ? doc.createdAt : 0,
          updatedAt: typeof doc.updatedAt === 'number' ? doc.updatedAt : 0,
        });
      } catch {
        /* ignore unreadable entries */
      }
    }
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): CanvasDocument | null {
    const file = this.filePath(id);
    if (!existsSync(file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<CanvasDocument>;
      if (
        !parsed ||
        parsed.version !== 1 ||
        !Array.isArray(parsed.nodes) ||
        !Array.isArray(parsed.edges) ||
        !parsed.viewport ||
        typeof parsed.viewport.x !== 'number' ||
        typeof parsed.viewport.y !== 'number' ||
        typeof parsed.viewport.scale !== 'number'
      ) {
        return null;
      }
      const workflow = normalizeWorkflowMeta(parsed.workflow);
      return {
        id: typeof parsed.id === 'string' ? parsed.id : this.assertId(id),
        title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : '默认画布',
        version: 1,
        nodes: parsed.nodes,
        edges: parsed.edges,
        viewport: parsed.viewport,
        ...(workflow ? { workflow } : {}),
        createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    } catch {
      return null;
    }
  }

  save(
    id: string,
    input: {
      title?: string;
      nodes: unknown[];
      edges: unknown[];
      viewport: CanvasViewportData;
      workflow?: CanvasWorkflowMeta | null;
    },
  ): CanvasDocument {
    const safeId = this.assertId(id);
    const file = this.filePath(safeId);
    const existing = this.get(safeId);
    const now = Date.now();
    // 防止前端常规防抖保存覆盖或擦除既有的工作流阶段与成片记录
    const workflow = input.workflow === undefined
      ? existing?.workflow
      : input.workflow === null
        ? undefined
        : normalizeWorkflowMeta(input.workflow);
    const doc: CanvasDocument = {
      id: safeId,
      title: typeof input.title === 'string' && input.title.trim()
        ? input.title.trim()
        : existing?.title ?? '默认画布',
      version: 1,
      nodes: input.nodes,
      edges: input.edges,
      viewport: {
        x: input.viewport.x,
        y: input.viewport.y,
        scale: input.viewport.scale,
      },
      ...(workflow ? { workflow } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: existing ? Math.max(now, existing.updatedAt + 1) : now,
    };

    mkdirSync(this.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${now}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    renameSync(tmp, file);
    return doc;
  }

  updateWorkflow(
    id: string,
    patch: Partial<CanvasWorkflowMeta>,
  ): CanvasDocument | null {
    const safeId = this.assertId(id);
    const existing = this.get(safeId);
    if (!existing) return null;
    const merged: CanvasWorkflowMeta = {
      kind: 'short-video',
      stage: patch.stage ?? existing.workflow?.stage ?? 'script',
      ...(patch.shotOrder !== undefined
        ? { shotOrder: patch.shotOrder }
        : existing.workflow?.shotOrder !== undefined
          ? { shotOrder: existing.workflow.shotOrder }
          : {}),
      ...(patch.finalCut !== undefined
        ? { finalCut: patch.finalCut }
        : existing.workflow?.finalCut !== undefined
          ? { finalCut: existing.workflow.finalCut }
          : {}),
    };
    const normalized = normalizeWorkflowMeta(merged);
    if (!normalized) {
      throw new Error(`Invalid workflow stage: ${String(patch.stage)}`);
    }
    return this.save(safeId, {
      title: existing.title,
      nodes: existing.nodes,
      edges: existing.edges,
      viewport: existing.viewport,
      workflow: normalized,
    });
  }

  rename(id: string, title: string): CanvasDocument | null {
    const safeId = this.assertId(id);
    const trimmed = title.trim();
    if (!trimmed) {
      throw new Error('Canvas title must not be empty');
    }
    const existing = this.get(safeId);
    if (!existing) return null;
    const now = Date.now();
    const doc: CanvasDocument = {
      ...existing,
      title: trimmed,
      updatedAt: Math.max(now, existing.updatedAt + 1),
    };
    const file = this.filePath(safeId);
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${now}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    renameSync(tmp, file);
    return doc;
  }

  remove(id: string): boolean {
    const file = this.filePath(id);
    if (!existsSync(file)) return false;
    unlinkSync(file);
    return true;
  }
}
