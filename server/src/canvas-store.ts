import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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
  createdAt: number;
  updatedAt: number;
}

export interface CanvasSummary {
  id: string;
  title: string;
  nodeCount: number;
  createdAt: number;
  updatedAt: number;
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
        summaries.push({
          id: doc.id,
          title: typeof doc.title === 'string' && doc.title.trim() ? doc.title : doc.id,
          nodeCount: doc.nodes.length,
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
      return {
        id: typeof parsed.id === 'string' ? parsed.id : this.assertId(id),
        title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : '默认画布',
        version: 1,
        nodes: parsed.nodes,
        edges: parsed.edges,
        viewport: parsed.viewport,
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
    },
  ): CanvasDocument {
    const safeId = this.assertId(id);
    const file = this.filePath(safeId);
    const existing = this.get(safeId);
    const now = Date.now();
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
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    mkdirSync(this.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${now}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    renameSync(tmp, file);
    return doc;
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
