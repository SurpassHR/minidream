/**
 * 设置持久化：JSON 文件存储（原子写 tmp + rename）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

export interface GatewaySettings {
  baseUrl: string;
  apiKey?: string;
}

export interface StorageSettings {
  outputDir: string;
}

export interface UISettings {
  /** 界面缩放百分比（50 ~ 200，默认 100） */
  scale: number;
}

export interface ShortcutSettings {
  /** 快捷键动作 id → 绑定字符串（如 Mod+B）；未列出时由前端使用默认值 */
  bindings: Record<string, string>;
}

export type AgentThinking = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type FabricatedRole = 'system' | 'user' | 'assistant';

export interface FabricatedHistoryMessage {
  role: FabricatedRole;
  content: string;
}

export interface AgentSettings {
  model: string;
  thinking: AgentThinking;
  /** Agent 是否轮询生成任务状态（关闭时移除 generation.status 工具，进度走 SSE 推送） */
  pollTaskStatus: boolean;
  /** 是否注入虚构对话历史（开关控制；关闭时不注入，即使有内容） */
  fabricatedEnabled: boolean;
  fabricatedHistory: FabricatedHistoryMessage[];
}

export interface ImageGenSettings {
  seedMode: 'random' | 'fixed';
  seed: number;
  steps: number;
  cfg: number;
  sampler_name: string;
  scheduler: string;
  denoise: number;
  width: number;
  height: number;
}

export interface AppSettings {
  gateway: GatewaySettings;
  agent: AgentSettings;
  imageGen: ImageGenSettings;
  storage: StorageSettings;
  ui: UISettings;
  shortcuts: ShortcutSettings;
}

export const DEFAULT_GATEWAY_BASE_URL = 'http://127.0.0.1:8788';

export const DEFAULT_IMAGE_GEN_SETTINGS: ImageGenSettings = {
  seedMode: 'random',
  seed: -1,
  steps: 20,
  cfg: 7.0,
  sampler_name: 'euler',
  scheduler: 'normal',
  denoise: 1.0,
  width: 1024,
  height: 1024,
};

export const DEFAULT_SETTINGS: AppSettings = {
  gateway: {
    baseUrl: DEFAULT_GATEWAY_BASE_URL,
  },
  agent: {
    model: '',
    thinking: 'minimal',
    pollTaskStatus: false,
    fabricatedEnabled: false,
    fabricatedHistory: [],
  },
  imageGen: { ...DEFAULT_IMAGE_GEN_SETTINGS },
  storage: {
    outputDir: resolve(process.cwd(), 'data/drafts'),
  },
  ui: {
    scale: 100,
  },
  shortcuts: {
    bindings: {},
  },
};

function defaultSettings(): AppSettings {
  return {
    gateway: { ...DEFAULT_SETTINGS.gateway },
    agent: { ...DEFAULT_SETTINGS.agent },
    imageGen: { ...DEFAULT_IMAGE_GEN_SETTINGS },
    storage: { ...DEFAULT_SETTINGS.storage },
    ui: { ...DEFAULT_SETTINGS.ui },
    shortcuts: { bindings: {} },
  };
}

function normalizeUiScale(value: unknown, fallback = 100): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(200, Math.max(50, Math.round(num)));
}

export function clampUiScale(value: unknown, fallback = 100): number {
  return normalizeUiScale(value, fallback);
}

function normalizeBaseUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(trimmed) ? trimmed : fallback;
}

function normalizeShortcutBindings(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const bindings: Record<string, string> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-zA-Z0-9_.:-]{1,64}$/.test(id)) continue;
    if (typeof value !== 'string') continue;
    const normalized = value.trim();
    if (!normalized || normalized.length > 64) continue;
    bindings[id] = normalized;
  }
  return bindings;
}

export function readSettings(file: string): AppSettings {
  if (!existsSync(file)) return defaultSettings();
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof data !== 'object' || data === null) return defaultSettings();
    const gateway = data.gateway && typeof data.gateway === 'object' ? data.gateway : {};
    const agent = data.agent && typeof data.agent === 'object' ? data.agent : {};
    const imageGen = data.imageGen && typeof data.imageGen === 'object' ? data.imageGen : {};
    const storage = data.storage && typeof data.storage === 'object' ? data.storage : {};
    const ui = data.ui && typeof data.ui === 'object' ? data.ui : {};
    const shortcuts = data.shortcuts && typeof data.shortcuts === 'object' ? data.shortcuts : {};
    const fabricatedHistory = normalizeFabricatedHistory(agent.fabricatedHistory);
    const rawApiKey = typeof gateway.apiKey === 'string' ? gateway.apiKey.trim() : '';
    return {
      gateway: {
        baseUrl: normalizeBaseUrl(gateway.baseUrl, DEFAULT_SETTINGS.gateway.baseUrl),
        ...(rawApiKey ? { apiKey: rawApiKey } : {}),
      },
      agent: {
        model: typeof agent.model === 'string' ? agent.model.trim() : DEFAULT_SETTINGS.agent.model,
        thinking: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(agent.thinking)
          ? agent.thinking
          : DEFAULT_SETTINGS.agent.thinking,
        pollTaskStatus:
          typeof agent.pollTaskStatus === 'boolean'
            ? agent.pollTaskStatus
            : DEFAULT_SETTINGS.agent.pollTaskStatus,
        fabricatedEnabled:
          typeof agent.fabricatedEnabled === 'boolean'
            ? agent.fabricatedEnabled
            : fabricatedHistory.length > 0,
        fabricatedHistory,
      },
      imageGen: {
        seedMode: imageGen.seedMode === 'fixed' ? 'fixed' : DEFAULT_IMAGE_GEN_SETTINGS.seedMode,
        seed: typeof imageGen.seed === 'number' && Number.isFinite(imageGen.seed) ? imageGen.seed : DEFAULT_IMAGE_GEN_SETTINGS.seed,
        steps: typeof imageGen.steps === 'number' && imageGen.steps > 0 ? imageGen.steps : DEFAULT_IMAGE_GEN_SETTINGS.steps,
        cfg: typeof imageGen.cfg === 'number' && imageGen.cfg >= 0 ? imageGen.cfg : DEFAULT_IMAGE_GEN_SETTINGS.cfg,
        sampler_name:
          typeof imageGen.sampler_name === 'string' && imageGen.sampler_name.trim()
            ? imageGen.sampler_name.trim()
            : DEFAULT_IMAGE_GEN_SETTINGS.sampler_name,
        scheduler:
          typeof imageGen.scheduler === 'string' && imageGen.scheduler.trim()
            ? imageGen.scheduler.trim()
            : DEFAULT_IMAGE_GEN_SETTINGS.scheduler,
        denoise:
          typeof imageGen.denoise === 'number' && imageGen.denoise >= 0 && imageGen.denoise <= 1
            ? imageGen.denoise
            : DEFAULT_IMAGE_GEN_SETTINGS.denoise,
        width: typeof imageGen.width === 'number' && imageGen.width > 0 ? imageGen.width : DEFAULT_IMAGE_GEN_SETTINGS.width,
        height: typeof imageGen.height === 'number' && imageGen.height > 0 ? imageGen.height : DEFAULT_IMAGE_GEN_SETTINGS.height,
      },
      storage: {
        outputDir:
          typeof storage.outputDir === 'string' && isAbsolute(storage.outputDir.trim())
            ? storage.outputDir.trim()
            : DEFAULT_SETTINGS.storage.outputDir,
      },
      ui: {
        scale: normalizeUiScale(ui.scale, DEFAULT_SETTINGS.ui.scale),
      },
      shortcuts: {
        bindings: normalizeShortcutBindings(shortcuts.bindings),
      },
    };
  } catch {
    return defaultSettings();
  }
}

export function writeSettings(file: string, s: AppSettings): AppSettings {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
  renameSync(tmp, file);
  return s;
}

function normalizeFabricatedHistory(raw: unknown): FabricatedHistoryMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: FabricatedHistoryMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Partial<FabricatedHistoryMessage>;
    const role = m.role;
    const content = typeof m.content === 'string' ? m.content.trim() : '';
    if (role !== 'system' && role !== 'user' && role !== 'assistant') continue;
    if (!content) continue;
    out.push({ role, content });
  }
  return out;
}

export function updateGatewaySettings(file: string, partial: Partial<GatewaySettings>): AppSettings {
  const current = readSettings(file);
  const baseUrl = partial.baseUrl !== undefined
    ? partial.baseUrl.trim().replace(/\/+$/, '')
    : current.gateway.baseUrl;
  if (!baseUrl) throw new Error('网关地址不能为空');
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('网关地址需以 http:// 或 https:// 开头');
  const apiKey = partial.apiKey !== undefined ? partial.apiKey.trim() : current.gateway.apiKey;
  return writeSettings(file, {
    ...current,
    gateway: {
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
    },
  });
}

export function updateAgentSettings(file: string, partial: Partial<AgentSettings>): AppSettings {
  const current = readSettings(file);
  const thinking = partial.thinking && ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(partial.thinking)
    ? partial.thinking
    : current.agent.thinking;
  return writeSettings(file, {
    ...current,
    agent: {
      model: typeof partial.model === 'string' ? partial.model.trim() : current.agent.model,
      thinking,
      pollTaskStatus:
        typeof partial.pollTaskStatus === 'boolean'
          ? partial.pollTaskStatus
          : current.agent.pollTaskStatus,
      fabricatedEnabled:
        typeof partial.fabricatedEnabled === 'boolean'
          ? partial.fabricatedEnabled
          : current.agent.fabricatedEnabled,
      fabricatedHistory: normalizeFabricatedHistory(
        partial.fabricatedHistory === undefined ? current.agent.fabricatedHistory : partial.fabricatedHistory,
      ),
    },
  });
}

export function updateImageGenSettings(file: string, partial: Partial<ImageGenSettings>): AppSettings {
  const current = readSettings(file);
  return writeSettings(file, {
    ...current,
    imageGen: { ...current.imageGen, ...partial },
  });
}

export function updateStorageSettings(file: string, storage: Partial<StorageSettings>): AppSettings {
  const outputDir = storage.outputDir?.trim() ?? '';
  if (!isAbsolute(outputDir)) {
    throw new Error('产物存储目录必须是绝对路径');
  }
  const current = readSettings(file);
  return writeSettings(file, {
    ...current,
    storage: { ...current.storage, outputDir },
  });
}

export function updateUISettings(file: string, ui: Partial<UISettings>): AppSettings {
  const current = readSettings(file);
  const scale = normalizeUiScale(ui.scale, current.ui.scale);
  return writeSettings(file, {
    ...current,
    ui: { ...current.ui, scale },
  });
}

export function updateShortcutSettings(
  file: string,
  bindings: Record<string, unknown>,
): AppSettings {
  const current = readSettings(file);
  return writeSettings(file, {
    ...current,
    shortcuts: {
      bindings: normalizeShortcutBindings(bindings),
    },
  });
}
