import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_ROOT } from './paths.js';

export const PROMPTS_FILE = path.join(DATA_ROOT, 'prompts.json');

export interface PromptTemplate {
  id: string;
  name: string;
  description?: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

export interface ModelPromptDefaults {
  positive?: string;
  negative?: string;
  style?: string;
}

export interface JailbreakPromptSegment {
  id: string;
  content: string;
}

export interface PromptStore {
  systemPrompt: string;
  /** 破限提示词：多段追加在系统提示词末尾，留空不生效 */
  jailbreakPrompts: JailbreakPromptSegment[];
  templates: PromptTemplate[];
  modelDefaults: Record<string, ModelPromptDefaults>;
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeDefaults(raw: unknown): ModelPromptDefaults {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const positive = cleanText(obj.positive);
  const negative = cleanText(obj.negative);
  const style = cleanText(obj.style);
  return {
    ...(positive ? { positive } : {}),
    ...(negative ? { negative } : {}),
    ...(style ? { style } : {}),
  };
}

function normalizeJailbreakPrompts(raw: unknown, legacySingle?: unknown): JailbreakPromptSegment[] {
  const source = Array.isArray(raw)
    ? raw
    : (typeof legacySingle === 'string' && legacySingle.trim() ? [{ id: 'jb-legacy', content: legacySingle }] : []);
  const result: JailbreakPromptSegment[] = [];
  const seenIds = new Set<string>();
  for (const item of source) {
    const content = typeof item === 'string'
      ? item
      : item && typeof item === 'object' && typeof (item as { content?: unknown }).content === 'string'
        ? (item as { content: string }).content
        : '';
    if (!content.trim()) continue;
    let id = item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
      ? (item as { id: string }).id.trim()
      : '';
    if (!id || seenIds.has(id)) id = `jb-${randomUUID().slice(0, 8)}`;
    seenIds.add(id);
    result.push({ id, content });
  }
  return result;
}

export function readPromptStore(file: string = PROMPTS_FILE): PromptStore {
  if (!existsSync(file)) return { systemPrompt: '', jailbreakPrompts: [], templates: [], modelDefaults: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<PromptStore> & { jailbreakPrompt?: unknown };
    if (!parsed || typeof parsed !== 'object') return { systemPrompt: '', jailbreakPrompts: [], templates: [], modelDefaults: {} };
    const templates: PromptTemplate[] = Array.isArray(parsed.templates)
      ? parsed.templates
          .filter(item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.content === 'string')
          .map(item => ({
            id: item.id,
            name: item.name.trim() || item.id,
            ...(cleanText(item.description) ? { description: cleanText(item.description) } : {}),
            content: item.content,
            createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
            updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
          }))
      : [];
    const modelDefaults: Record<string, ModelPromptDefaults> = {};
    if (parsed.modelDefaults && typeof parsed.modelDefaults === 'object' && !Array.isArray(parsed.modelDefaults)) {
      for (const [modelId, value] of Object.entries(parsed.modelDefaults)) {
        const normalized = normalizeDefaults(value);
        if (Object.keys(normalized).length > 0) modelDefaults[modelId] = normalized;
      }
    }
    return {
      systemPrompt: typeof parsed.systemPrompt === 'string' ? parsed.systemPrompt : '',
      jailbreakPrompts: normalizeJailbreakPrompts(parsed.jailbreakPrompts, parsed.jailbreakPrompt),
      templates,
      modelDefaults,
    };
  } catch {
    return { systemPrompt: '', jailbreakPrompts: [], templates: [], modelDefaults: {} };
  }
}

function writePromptStore(store: PromptStore, file: string = PROMPTS_FILE): PromptStore {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  renameSync(tmp, file);
  return store;
}

export function updateSystemPrompt(content: string, file: string = PROMPTS_FILE): PromptStore {
  const store = readPromptStore(file);
  return writePromptStore({ ...store, systemPrompt: content }, file);
}

export function updateJailbreakPrompts(input: unknown, file: string = PROMPTS_FILE): PromptStore {
  const store = readPromptStore(file);
  return writePromptStore({ ...store, jailbreakPrompts: normalizeJailbreakPrompts(input) }, file);
}

export function createPromptTemplate(
  input: { name: string; description?: string; content: string },
  file: string = PROMPTS_FILE,
): PromptStore {
  const name = input.name.trim();
  const content = input.content.trim();
  if (!name) throw new Error('模板名称不能为空');
  if (!content) throw new Error('模板内容不能为空');
  const store = readPromptStore(file);
  const now = Date.now();
  const template: PromptTemplate = {
    id: `tpl-${randomUUID().slice(0, 8)}`,
    name,
    ...(cleanText(input.description) ? { description: cleanText(input.description) } : {}),
    content,
    createdAt: now,
    updatedAt: now,
  };
  return writePromptStore({ ...store, templates: [...store.templates, template] }, file);
}

export function updatePromptTemplate(
  id: string,
  patch: { name?: string; description?: string; content?: string },
  file: string = PROMPTS_FILE,
): PromptStore {
  const store = readPromptStore(file);
  const index = store.templates.findIndex(item => item.id === id);
  if (index < 0) throw new Error(`提示词模板不存在：${id}`);
  const current = store.templates[index]!;
  const name = patch.name !== undefined ? patch.name.trim() : current.name;
  const content = patch.content !== undefined ? patch.content.trim() : current.content;
  if (!name) throw new Error('模板名称不能为空');
  if (!content) throw new Error('模板内容不能为空');
  const description = patch.description !== undefined ? cleanText(patch.description) : current.description;
  const next: PromptTemplate = {
    ...current,
    name,
    content,
    ...(description ? { description } : { description: undefined }),
    updatedAt: Date.now(),
  };
  if (!description) delete next.description;
  const templates = [...store.templates];
  templates[index] = next;
  return writePromptStore({ ...store, templates }, file);
}

export function deletePromptTemplate(id: string, file: string = PROMPTS_FILE): PromptStore {
  const store = readPromptStore(file);
  const templates = store.templates.filter(item => item.id !== id);
  if (templates.length === store.templates.length) throw new Error(`提示词模板不存在：${id}`);
  return writePromptStore({ ...store, templates }, file);
}

export function updateModelPromptDefaults(
  modelId: string,
  patch: ModelPromptDefaults,
  file: string = PROMPTS_FILE,
): PromptStore {
  const id = modelId.trim();
  if (!id) throw new Error('模型 ID 不能为空');
  const store = readPromptStore(file);
  const normalized = normalizeDefaults(patch);
  const modelDefaults = { ...store.modelDefaults };
  if (Object.keys(normalized).length > 0) modelDefaults[id] = normalized;
  else delete modelDefaults[id];
  return writePromptStore({ ...store, modelDefaults }, file);
}

