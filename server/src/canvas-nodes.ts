import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractVideoFrame } from './video-assembly.js';

export type LocalizedText = string | { zh?: string; en?: string; [locale: string]: string | undefined };

export interface CustomNodeInputDef {
  id: string;
  kind: 'image' | 'video';
  label: LocalizedText;
  required?: boolean;
  multiple?: boolean;
}

export type CustomNodeFieldType = 'number' | 'text' | 'select' | 'boolean';

export interface CustomNodeFieldDef {
  id: string;
  type: CustomNodeFieldType;
  label: LocalizedText;
  description?: LocalizedText;
  default?: unknown;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  options?: Array<string | { value: string; label?: LocalizedText }>;
  placeholder?: LocalizedText;
}

export interface CustomNodeOutputDef {
  kind: 'image' | 'video';
  label?: LocalizedText;
}

export interface CustomNodeManifest {
  id: string;
  title: LocalizedText;
  description?: LocalizedText;
  icon?: string;
  category?: string;
  inputs: CustomNodeInputDef[];
  fields: CustomNodeFieldDef[];
  output: CustomNodeOutputDef;
  actionLabel?: LocalizedText;
  runningLabel?: LocalizedText;
}

export interface CustomNodeMediaInput {
  node: Record<string, any>;
  kind: 'image' | 'video';
  filePath?: string;
  url?: string;
  title: string;
}

export interface CustomNodeRunContext {
  pluginId: string;
  node: Record<string, any>;
  params: Record<string, unknown>;
  inputs: Record<string, CustomNodeMediaInput[]>;
  extractVideoFrame: typeof extractVideoFrame;
  saveImage(input: {
    data: Buffer;
    mime: string;
    sourceName: string;
    prompt?: string;
    params?: Record<string, unknown>;
  }): Promise<{ url: string; assetId: string }>;
}

export interface CustomNodeRunResult {
  params?: Record<string, unknown>;
  result: {
    url: string;
    assetId?: string;
    naturalWidth?: number;
    naturalHeight?: number;
    meta?: Record<string, unknown>;
  };
  meta?: Record<string, unknown>;
}

export type CustomNodeRunFunction = (ctx: CustomNodeRunContext) => Promise<CustomNodeRunResult>;

const CUSTOM_NODES_DIR = path.resolve(fileURLToPath(new URL('../custom_nodes', import.meta.url)));

let cachedManifests: CustomNodeManifest[] | null = null;
const manifestDirs = new Map<string, string>();
const pluginModules = new Map<string, CustomNodeRunFunction>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeManifest(raw: unknown, dirName: string, dir: string): CustomNodeManifest {
  if (!isRecord(raw)) throw new Error(`custom_nodes/${dirName}/manifest.json 必须是对象`);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : dirName;
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    throw new Error(`custom_nodes/${dirName}: 非法节点 id "${id}"`);
  }
  const title = (raw.title ?? id) as LocalizedText;
  const inputs = Array.isArray(raw.inputs)
    ? raw.inputs.flatMap(item => {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) return [];
        if (item.kind !== 'video' && item.kind !== 'image') return [];
        const kind: 'image' | 'video' = item.kind;
        return [{
          id: item.id.trim(),
          kind,
          label: (item.label ?? item.id) as LocalizedText,
          ...(item.required === true ? { required: true } : {}),
          ...(item.multiple === true ? { multiple: true } : {}),
        }];
      })
    : [];
  const inputIds = new Set<string>();
  for (const input of inputs) {
    if (inputIds.has(input.id)) throw new Error(`custom_nodes/${dirName}: 重复的输入 id "${input.id}"`);
    inputIds.add(input.id);
  }
  const fields = Array.isArray(raw.fields)
    ? raw.fields.flatMap(item => {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) return [];
        const type: CustomNodeFieldType = item.type === 'text' || item.type === 'select' || item.type === 'boolean'
          ? item.type
          : 'number';
        return [{
          id: item.id.trim(),
          type,
          label: (item.label ?? item.id) as LocalizedText,
          ...(item.description !== undefined ? { description: item.description as LocalizedText } : {}),
          ...(item.default !== undefined ? { default: item.default } : {}),
          ...(typeof item.min === 'number' ? { min: item.min } : {}),
          ...(typeof item.max === 'number' ? { max: item.max } : {}),
          ...(typeof item.step === 'number' ? { step: item.step } : {}),
          ...(item.integer === true ? { integer: true } : {}),
          ...(Array.isArray(item.options) ? { options: item.options as CustomNodeFieldDef['options'] } : {}),
          ...(item.placeholder !== undefined ? { placeholder: item.placeholder as LocalizedText } : {}),
        }];
      })
    : [];
  const outputRaw = isRecord(raw.output) ? raw.output : {};
  const output: CustomNodeOutputDef = {
    kind: outputRaw.kind === 'video' ? 'video' : 'image',
    ...(outputRaw.label !== undefined ? { label: outputRaw.label as LocalizedText } : {}),
  };
  const manifest: CustomNodeManifest = {
    id,
    title,
    inputs,
    fields,
    output,
    ...(raw.description !== undefined ? { description: raw.description as LocalizedText } : {}),
    ...(typeof raw.icon === 'string' ? { icon: raw.icon } : {}),
    ...(typeof raw.category === 'string' ? { category: raw.category } : {}),
    ...(raw.actionLabel !== undefined ? { actionLabel: raw.actionLabel as LocalizedText } : {}),
    ...(raw.runningLabel !== undefined ? { runningLabel: raw.runningLabel as LocalizedText } : {}),
  };
  manifestDirs.set(id, dir);
  return manifest;
}

export function getCustomNodesDir(): string {
  return CUSTOM_NODES_DIR;
}

export function listCustomNodeManifests(): CustomNodeManifest[] {
  if (cachedManifests) return cachedManifests;
  manifestDirs.clear();
  const manifests: CustomNodeManifest[] = [];
  if (!existsSync(CUSTOM_NODES_DIR)) {
    cachedManifests = manifests;
    return manifests;
  }
  for (const entry of readdirSync(CUSTOM_NODES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(CUSTOM_NODES_DIR, entry.name);
    const manifestFile = path.join(dir, 'manifest.json');
    if (!existsSync(manifestFile)) continue;
    try {
      const raw = JSON.parse(readFileSync(manifestFile, 'utf8')) as unknown;
      manifests.push(normalizeManifest(raw, entry.name, dir));
    } catch (error) {
      console.error(`[custom_nodes] 跳过 ${entry.name}:`, (error as Error).message);
    }
  }
  manifests.sort((a, b) => a.id.localeCompare(b.id));
  cachedManifests = manifests;
  return manifests;
}

export function getCustomNodeManifest(id: string | undefined): CustomNodeManifest | undefined {
  if (!id) return undefined;
  return listCustomNodeManifests().find(manifest => manifest.id === id);
}

export function localizeServerText(value: LocalizedText | undefined, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (!value) return fallback;
  return value.zh || value.en || Object.values(value).find(Boolean) || fallback;
}

export function sanitizeCustomNodeParams(
  manifest: CustomNodeManifest,
  raw: Record<string, unknown> | undefined,
  base?: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(base ?? {}) };
  for (const field of manifest.fields) {
    if (!raw || !(field.id in raw)) continue;
    const value = raw[field.id];
    if (field.type === 'number') {
      const num = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(num)) continue;
      let normalized = field.integer ? Math.trunc(num) : num;
      if (typeof field.min === 'number') normalized = Math.max(field.min, normalized);
      if (typeof field.max === 'number') normalized = Math.min(field.max, normalized);
      next[field.id] = normalized;
    } else if (field.type === 'boolean') {
      next[field.id] = value === true || value === 'true' || value === 1;
    } else if (field.type === 'select') {
      const str = String(value ?? '');
      const allowed = (field.options ?? []).map(option => typeof option === 'string' ? option : option.value);
      if (allowed.length === 0 || allowed.includes(str)) next[field.id] = str;
    } else {
      next[field.id] = value === undefined || value === null ? '' : String(value);
    }
  }
  return next;
}

export function defaultCustomNodeParams(
  manifest: CustomNodeManifest,
  overrides?: Record<string, unknown>,
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const field of manifest.fields) {
    if (field.default !== undefined) defaults[field.id] = field.default;
  }
  return sanitizeCustomNodeParams(manifest, overrides, defaults);
}

export function resetCustomNodeRegistryForTests(): void {
  cachedManifests = null;
  manifestDirs.clear();
  pluginModules.clear();
}

export async function executeCustomNodePlugin(
  manifest: CustomNodeManifest,
  ctx: CustomNodeRunContext,
): Promise<CustomNodeRunResult> {
  let run = pluginModules.get(manifest.id);
  if (!run) {
    const dir = manifestDirs.get(manifest.id);
    if (!dir) throw new Error(`找不到自定义节点目录: ${manifest.id}`);
    const candidates = [path.join(dir, 'index.ts'), path.join(dir, 'index.js'), path.join(dir, 'index.mjs')];
    const entry = candidates.find(candidate => existsSync(candidate));
    if (!entry) throw new Error(`custom_nodes/${manifest.id} 缺少入口文件 index.ts`);
    const mod = await import(pathToFileURL(entry).href) as { default?: CustomNodeRunFunction; run?: CustomNodeRunFunction };
    run = mod.default ?? mod.run;
    if (typeof run !== 'function') {
      throw new Error(`custom_nodes/${manifest.id}/index.ts 必须默认导出执行函数`);
    }
    pluginModules.set(manifest.id, run);
  }
  return run(ctx);
}
