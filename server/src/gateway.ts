/**
 * comfy-gateway 原生通用网关 API 客户端（/api/v1/*）。
 * 负责鉴权、超时、错误解析、任务创建/查询/SSE/取消与产物下载。
 */

export interface GatewayConfig {
  baseUrl: string;
  apiKey?: string;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

let currentConfig: GatewayConfig = { baseUrl: 'http://127.0.0.1:8788' };

export function configureGateway(config: GatewayConfig): void {
  currentConfig = {
    baseUrl: config.baseUrl.replace(/\/+$/, ''),
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
  };
}

export function getGatewayConfig(): GatewayConfig {
  return { ...currentConfig };
}

export interface GatewayInputSpec {
  name: string;
  role?: string;
  type: string;
  media_kind?: string;
  required?: boolean;
  default?: unknown;
  title?: string;
  description?: string;
  input?: string;
  map?: Record<string, unknown>;
  index?: number;
  min?: number;
  max?: number;
  drop_when_empty?: boolean;
  value?: unknown;
}

export interface GatewayLoraRow {
  key: string;
  name: string;
  strength?: number;
  on?: boolean;
}

export interface GatewayLoraLoader {
  node: string;
  class_type?: string;
  title?: string;
  mode?: string;
  rows?: GatewayLoraRow[];
}

export interface GatewayWorkflow {
  id: string;
  kind: string;
  label: string;
  description?: string;
  backend_id?: string;
  exposed?: boolean;
  input_modalities?: string[];
  output_modalities?: string[];
  inputs?: GatewayInputSpec[];
  defaults?: Record<string, unknown>;
  sizes?: unknown[];
  capabilities?: Record<string, unknown>;
  loras?: GatewayLoraLoader[];
  revision?: number;
  updated_at?: string;
}

export interface GatewayOutput {
  seq?: number;
  kind: string;
  filename: string;
  url?: string;
  mime?: string;
  bytes?: number;
  output_key?: string;
}

export interface GatewayTask {
  id: string;
  workflow_id: string;
  status: string;
  progress?: number;
  current_node?: string;
  current_node_title?: string;
  step?: number;
  max_steps?: number;
  params?: Record<string, unknown>;
  warnings?: string[];
  outputs?: GatewayOutput[];
  error?: { code?: string; message?: string } | string;
  created_at?: string;
  updated_at?: string;
  finished_at?: string;
}

export interface GatewayTaskEvent {
  type?: string;
  status?: string;
  taskId?: string;
  task_id?: string;
  progress?: number;
  current_node?: string;
  current_node_title?: string;
  step?: number;
  max_steps?: number;
  error_code?: string;
  error_message?: string;
  error?: { code?: string; message?: string } | string;
  [key: string]: unknown;
}

function authHeaders(): Record<string, string> {
  return currentConfig.apiKey ? { Authorization: `Bearer ${currentConfig.apiKey}` } : {};
}

function extractError(raw: string, status: number): string {
  try {
    const parsed = JSON.parse(raw) as any;
    const err = parsed?.error;
    if (typeof err === 'string' && err.trim()) return err.trim();
    if (err && typeof err === 'object') {
      if (typeof err.message === 'string' && err.message.trim()) return err.message.trim();
      if (typeof err.code === 'string' && err.code.trim()) return `${err.code}`;
    }
    if (typeof parsed?.message === 'string' && parsed.message.trim()) return parsed.message.trim();
  } catch {
    /* 非 JSON */
  }
  return raw.trim().slice(0, 300) || `HTTP ${status}`;
}

async function request<T>(path: string, init?: RequestInit, timeoutMs = 30_000): Promise<T> {
  const url = `${currentConfig.baseUrl}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          ...authHeaders(),
          ...(init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers ?? {}),
        },
      });
    } catch (e) {
      if (controller.signal.aborted && !externalSignal?.aborted) {
        throw new GatewayError(`请求网关超时（${url}）`);
      }
      throw new GatewayError(`无法连接网关（${currentConfig.baseUrl}）：${(e as Error).message}`);
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new GatewayError(extractError(text, res.status), res.status);
    }
    return (text.trim() ? JSON.parse(text) : undefined) as T;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function checkGatewayHealth(baseUrl?: string): Promise<{
  connected: boolean;
  baseUrl: string;
  error?: string;
  backends?: unknown[];
}> {
  const target = (baseUrl || currentConfig.baseUrl).replace(/\/+$/, '');
  try {
    const res = await fetch(`${target}/healthz`, {
      headers: target === currentConfig.baseUrl ? authHeaders() : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { connected: false, baseUrl: target, error: extractError(text, res.status) };
    }
    const text = await res.text();
    let data: any;
    try {
      data = text.trim() ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    return { connected: true, baseUrl: target, ...(data?.backends ? { backends: data.backends } : {}) };
  } catch (e) {
    return { connected: false, baseUrl: target, error: (e as Error).message };
  }
}

export async function listGatewayWorkflows(): Promise<GatewayWorkflow[]> {
  const res = await request<{ workflows?: GatewayWorkflow[] }>('/api/v1/workflows');
  return Array.isArray(res?.workflows) ? res.workflows.filter(w => w && w.exposed !== false) : [];
}

export interface GatewayLoraOverride {
  node: string;
  row?: string;
  name?: string;
  strength?: number;
  enabled?: boolean;
  add?: boolean;
}

export async function createGatewayTask(payload: {
  workflowId: string;
  inputs?: Record<string, unknown>;
  files?: Record<string, string[]>;
  loraOverrides?: GatewayLoraOverride[];
  timeoutS?: number;
  signal?: AbortSignal;
}): Promise<GatewayTask> {
  return request<GatewayTask>('/api/v1/tasks', {
    method: 'POST',
    body: JSON.stringify({
      workflow_id: payload.workflowId,
      inputs: payload.inputs ?? {},
      ...(payload.files && Object.keys(payload.files).length ? { files: payload.files } : {}),
      ...(payload.loraOverrides && payload.loraOverrides.length ? { lora_overrides: payload.loraOverrides } : {}),
      ...(payload.timeoutS ? { timeout_s: payload.timeoutS } : {}),
    }),
    signal: payload.signal,
  });
}

export async function getGatewayTask(id: string, signal?: AbortSignal): Promise<GatewayTask> {
  return request<GatewayTask>(`/api/v1/tasks/${encodeURIComponent(id)}`, { signal });
}

export async function cancelGatewayTask(id: string): Promise<GatewayTask | undefined> {
  try {
    return await request<GatewayTask>(`/api/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  } catch (e) {
    if (e instanceof GatewayError && e.status === 404) return undefined;
    throw e;
  }
}

/**
 * 订阅任务 SSE 事件流；每个事件回调一次，连接结束或 signal abort 时返回。
 * 网络中断时抛错，由调用方决定是否降级轮询。
 */
export async function streamGatewayTaskEvents(
  id: string,
  onEvent: (event: GatewayTaskEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const url = `${currentConfig.baseUrl}/api/v1/tasks/${encodeURIComponent(id)}/events`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: 'text/event-stream', ...authHeaders() },
      signal,
    });
  } catch (e) {
    if (signal?.aborted) return;
    throw new GatewayError(`订阅任务事件失败：${(e as Error).message}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new GatewayError(extractError(text, res.status), res.status);
  }
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIndex: number;
      while ((sepIndex = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);
        let dataLines: string[] = [];
        let eventName = '';
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length === 0) continue;
        const raw = dataLines.join('\n');
        try {
          const parsed = JSON.parse(raw) as GatewayTaskEvent;
          if (!parsed.type && eventName) parsed.type = eventName;
          if (!parsed.status && eventName) parsed.status = eventName;
          onEvent(parsed);
        } catch {
          /* 忽略无法解析的事件 */
        }
      }
    }
  } catch (e) {
    if (signal?.aborted) return;
    throw e;
  } finally {
    reader.releaseLock();
  }
}

/** 获取网关任务最新 latent 预览帧；没有预览时返回 null（网关 404）。 */
export async function fetchGatewayTaskPreview(
  id: string,
): Promise<{ data: Buffer; mimeType: string } | null> {
  const url = `${currentConfig.baseUrl}/api/v1/tasks/${encodeURIComponent(id)}/preview?t=${Date.now()}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        ...authHeaders(),
        'Cache-Control': 'no-cache',
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new GatewayError(`获取任务预览失败：${(e as Error).message}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new GatewayError(`获取任务预览失败（${res.status}）：${extractError(text, res.status)}`, res.status);
  }
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length === 0) return null;
  const rawMime = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  const mimeType = rawMime === 'image/png'
    ? 'image/png'
    : rawMime === 'image/webp'
      ? 'image/webp'
      : rawMime === 'image/jpeg' || rawMime === 'image/jpg'
        ? 'image/jpeg'
        : 'image/jpeg';
  return { data, mimeType };
}

/** 下载网关产物（output.url 或 filename），返回二进制与 mime。 */
export async function downloadGatewayFile(
  output: { url?: string; filename?: string; mime?: string },
): Promise<{ data: Buffer; mime?: string }> {
  const raw = output.url?.trim() || output.filename?.trim();
  if (!raw) throw new GatewayError('产物缺少 URL 或文件名');
  let url: string;
  if (/^https?:\/\//i.test(raw)) url = raw;
  else if (raw.startsWith('/')) url = `${currentConfig.baseUrl}${raw}`;
  else url = `${currentConfig.baseUrl}/files/${encodeURIComponent(raw)}`;

  let res: Response;
  try {
    res = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    throw new GatewayError(`下载产物失败：${(e as Error).message}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new GatewayError(`下载产物失败（${res.status}）：${extractError(text, res.status)}`, res.status);
  }
  const data = Buffer.from(await res.arrayBuffer());
  const headerMime = res.headers.get('content-type') ?? undefined;
  const mime = output.mime || (headerMime && !/^application\/octet-stream/i.test(headerMime) ? headerMime : undefined);
  return { data, ...(mime ? { mime } : {}) };
}
