import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, SKILLS_ROOT, BUNDLED_WORKFLOWS_DIR } from './paths.js';

export const PROVIDERS_FILE = path.join(DATA_ROOT, 'providers.json');
export const DEFAULT_PROVIDER_ID = 'default';

export interface ProviderRecord {
  id: string;
  name: string;
  baseUrl: string;
  enabled?: boolean;
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESERVED_PROVIDER_IDS = new Set(['providers']);

export function assertProviderId(id: string): void {
  if (!ID_RE.test(id) || RESERVED_PROVIDER_IDS.has(id)) throw new Error(`非法提供商 ID: ${id}`);
}

export function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('ComfyUI 地址不能为空');
  if (!/^https?:\/\//i.test(trimmed)) throw new Error('ComfyUI 地址需以 http:// 或 https:// 开头');
  return trimmed;
}

function atomicWriteJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

function isValidRecord(value: unknown): value is ProviderRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Partial<ProviderRecord>;
  return typeof record.id === 'string' && ID_RE.test(record.id)
    && typeof record.name === 'string' && record.name.trim().length > 0
    && typeof record.baseUrl === 'string' && /^https?:\/\//i.test(record.baseUrl);
}

export function readProviders(file: string = PROVIDERS_FILE): ProviderRecord[] {
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { providers?: unknown }).providers)
        ? (parsed as { providers: unknown[] }).providers
        : [];
    return list.filter(isValidRecord).map(record => ({
      id: record.id,
      name: record.name.trim(),
      baseUrl: record.baseUrl.trim().replace(/\/+$/, ''),
      enabled: record.enabled !== false,
    }));
  } catch {
    return [];
  }
}

export function listProviders(file: string = PROVIDERS_FILE): ProviderRecord[] {
  return readProviders(file);
}

export function getProvider(id: string, file: string = PROVIDERS_FILE): ProviderRecord | undefined {
  return readProviders(file).find(provider => provider.id === id);
}

export function writeProviders(providers: ProviderRecord[], file: string = PROVIDERS_FILE): void {
  const seen = new Set<string>();
  const normalized: ProviderRecord[] = [];
  for (const provider of providers) {
    assertProviderId(provider.id);
    if (seen.has(provider.id)) throw new Error(`提供商 ID 重复：${provider.id}`);
    seen.add(provider.id);
    normalized.push({
      id: provider.id,
      name: provider.name.trim() || provider.id,
      baseUrl: normalizeBaseUrl(provider.baseUrl),
      enabled: provider.enabled !== false,
    });
  }
  atomicWriteJson(file, normalized);
}

/** 保证至少存在默认提供商；已有配置时原样返回，不覆盖用户修改。 */
export function ensureDefaultProvider(defaultBaseUrl: string, file: string = PROVIDERS_FILE): ProviderRecord[] {
  const existing = readProviders(file);
  if (existing.length > 0) return existing;
  const baseUrl = normalizeBaseUrl(defaultBaseUrl);
  const providers: ProviderRecord[] = [{ id: DEFAULT_PROVIDER_ID, name: '默认提供商', baseUrl, enabled: true }];
  writeProviders(providers, file);
  return providers;
}

export function slugifyProviderId(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'provider';
  return base;
}

export function createProvider(
  input: { name?: string; baseUrl: string; id?: string },
  file: string = PROVIDERS_FILE,
): ProviderRecord {
  const providers = readProviders(file);
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : '新提供商';
  let id: string;
  if (input.id) {
    assertProviderId(input.id);
    if (providers.some(provider => provider.id === input.id)) throw new Error(`提供商已存在：${input.id}`);
    id = input.id;
  } else {
    const base = slugifyProviderId(name);
    id = base;
    let n = 2;
    while (providers.some(provider => provider.id === id)) {
      id = `${base}-${n++}`;
    }
  }
  const record: ProviderRecord = { id, name, baseUrl: normalizeBaseUrl(input.baseUrl), enabled: true };
  writeProviders([...providers, record], file);
  return record;
}

export function updateProvider(
  id: string,
  patch: { name?: string; baseUrl?: string; enabled?: boolean },
  file: string = PROVIDERS_FILE,
): ProviderRecord {
  const providers = readProviders(file);
  const index = providers.findIndex(provider => provider.id === id);
  if (index < 0) throw new Error(`未找到提供商：${id}`);
  const current = providers[index]!;
  const next: ProviderRecord = {
    ...current,
    ...(patch.name !== undefined ? { name: patch.name.trim() || current.name } : {}),
    ...(patch.baseUrl !== undefined ? { baseUrl: normalizeBaseUrl(patch.baseUrl) } : {}),
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
  };
  providers[index] = next;
  writeProviders(providers, file);
  return next;
}

export function removeProvider(id: string, file: string = PROVIDERS_FILE): boolean {
  if (id === DEFAULT_PROVIDER_ID) throw new Error('默认提供商不可删除');
  const providers = readProviders(file);
  const next = providers.filter(provider => provider.id !== id);
  if (next.length === providers.length) return false;
  writeProviders(next, file);
  return true;
}

export function providerBaseUrl(id: string, file: string = PROVIDERS_FILE): string | undefined {
  const provider = getProvider(id, file);
  if (provider) return provider.baseUrl;
  if (id === DEFAULT_PROVIDER_ID) {
    const env = process.env.COMFYUI_BASE_URL?.trim();
    return env ? env.replace(/\/+$/, '') : undefined;
  }
  return undefined;
}

export function providerRoot(id: string): string {
  assertProviderId(id);
  return path.join(DATA_ROOT, 'providers', id);
}

export function providerModelsDir(id: string): string {
  return path.join(providerRoot(id), 'models');
}

export function providerWorkflowsDir(id: string): string {
  return path.join(providerRoot(id), 'workflows');
}

export function providerSkillsDir(id: string): string {
  assertProviderId(id);
  return path.join(SKILLS_ROOT, 'providers', id);
}

/** 内置工作流只归属默认提供商；其它提供商只使用自己导入的工作流。 */
export function providerBundledDir(id: string): string {
  return id === DEFAULT_PROVIDER_ID
    ? BUNDLED_WORKFLOWS_DIR
    : path.join(providerRoot(id), 'bundled');
}

export function formatModelRef(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`;
}

export interface ParsedModelRef {
  providerId?: string;
  modelId: string;
}

/** 解析 `provider/model` 或裸 `model`（由调用方按唯一性解析到提供商）。 */
export function parseModelRef(ref: string): ParsedModelRef {
  const trimmed = ref.trim();
  const slash = trimmed.indexOf('/');
  if (slash <= 0) return { modelId: trimmed };
  const providerId = trimmed.slice(0, slash);
  const modelId = trimmed.slice(slash + 1);
  if (!ID_RE.test(providerId) || !modelId) return { modelId: trimmed };
  return { providerId, modelId };
}
