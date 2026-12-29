/**
 * 模型（网关工作流）契约类型与网关元数据转换。
 * 本地不再保存工作流 JSON / 节点图；模型能力完全来自 comfy-gateway /api/v1/workflows。
 */
import { listGatewayWorkflows, type GatewayInputSpec, type GatewayWorkflow } from './gateway.js';

export interface WorkflowInput {
  id: string;
  kind: 'text' | 'image' | 'video' | 'number' | 'boolean';
  type?: string;
  label: string;
  nodeId: string;
  field: string;
  classType: string;
  defaultValue?: unknown;
  required?: boolean;
  min?: number;
  max?: number;
  primary?: boolean;
  description?: string;
  hidden?: boolean;
  nodeTitle?: string;
}

export interface WorkflowParam {
  id: string;
  label: string;
  nodeId: string;
  field: string;
  type: 'INT' | 'FLOAT' | 'BOOLEAN' | 'SEED' | 'STRING' | 'combo';
  default: unknown;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  multiple?: boolean;
  strengthable?: boolean;
  applyTo?: string[];
  description?: string;
  hidden?: boolean;
  llm?: boolean;
  bypass?: boolean;
  nodeTitle?: string;
}

export interface WorkflowOutput {
  id: string;
  kind: 'image' | 'video' | 'audio' | 'text' | 'number' | 'boolean';
  slot?: number;
  type?: string;
  label: string;
  nodeId: string;
  classType: string;
  description?: string;
  hidden?: boolean;
}

export interface WorkflowLoraRow {
  key: string;
  name: string;
  strength: number;
  on: boolean;
}

export interface WorkflowLoraGroup {
  node: string;
  title?: string;
  rows: WorkflowLoraRow[];
}

export interface WorkflowSpec {
  id: string;
  providerId?: string;
  name: string;
  description?: string;
  kind?: string;
  inputs: WorkflowInput[];
  params: WorkflowParam[];
  outputs: WorkflowOutput[];
  capabilities?: Record<string, unknown>;
  defaults?: Record<string, unknown>;
  loras?: WorkflowLoraGroup[];
}

const PARAM_LABELS: Record<string, string> = {
  seed: '随机种子',
  steps: '步数',
  cfg: 'CFG',
  denoise: '重绘幅度',
  width: '宽度',
  height: '高度',
  batch_size: '批量',
  sampler_name: '采样器',
  scheduler: '调度器',
  megapixels: '百万像素',
  option: '选项',
  duration: '时长',
  fps: '帧率',
};

function labelOf(name: string): string {
  return PARAM_LABELS[name] ?? name;
}

function inputKind(spec: GatewayInputSpec): 'text' | 'image' | 'video' {
  if (spec.type === 'file' || spec.type === 'file_list' || spec.role === 'reference_image' || spec.media_kind) {
    if (spec.media_kind === 'video') return 'video';
    if (spec.media_kind === 'audio') return 'video';
    return 'image';
  }
  return 'text';
}

function paramType(spec: GatewayInputSpec): WorkflowParam['type'] {
  if (spec.role === 'seed' || spec.name === 'seed' || spec.name === 'noise_seed') return 'SEED';
  if (spec.type === 'enum' || spec.map) return 'combo';
  if (spec.type === 'integer') return 'INT';
  if (spec.type === 'number') return 'FLOAT';
  if (spec.type === 'boolean') return 'BOOLEAN';
  if (spec.type === 'string') return 'STRING';
  return 'FLOAT';
}

const KIND_ALIASES: Record<string, WorkflowOutput['kind']> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  text: 'text',
  number: 'number',
  boolean: 'boolean',
};

export function toWorkflowSpec(gw: GatewayWorkflow): WorkflowSpec {
  const inputs: WorkflowInput[] = [];
  const params: WorkflowParam[] = [];
  const defaults = gw.defaults ?? {};

  for (const raw of gw.inputs ?? []) {
    if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue;
    const name = raw.name.trim();
    const kind = inputKind(raw);
    const hasDefault = Object.prototype.hasOwnProperty.call(raw, 'default')
      ? raw.default
      : Object.prototype.hasOwnProperty.call(defaults, name)
        ? defaults[name]
        : undefined;
    if (kind !== 'text') {
      inputs.push({
        id: name,
        kind,
        type: raw.type,
        label: raw.title?.trim() || (raw.media_kind === 'video' ? '参考视频' : kind === 'video' ? '参考视频' : '参考图'),
        description: raw.description,
        nodeId: '',
        field: name,
        classType: '',
        required: raw.required === true,
        ...(typeof raw.min === 'number' ? { min: raw.min } : {}),
        ...(typeof raw.max === 'number' ? { max: raw.max } : {}),
        ...(hasDefault !== undefined ? { defaultValue: hasDefault } : {}),
      });
      continue;
    }
    const isPrompt = raw.role === 'prompt' || name === 'prompt';
    const isNegative = raw.role === 'negative' || name === 'negative';
    if (isPrompt || isNegative || raw.type === 'string' || raw.role === 'text') {
      inputs.push({
        id: name,
        kind: 'text',
        type: raw.type,
        label: isPrompt ? '提示词' : isNegative ? '反向提示词' : raw.title?.trim() || labelOf(name),
        description: raw.description,
        nodeId: '',
        field: name,
        classType: '',
        required: raw.required === true,
        ...(isPrompt ? { primary: true } : {}),
        ...(hasDefault !== undefined ? { defaultValue: hasDefault } : {}),
      });
      continue;
    }
    const options = raw.map && typeof raw.map === 'object' ? Object.keys(raw.map) : undefined;
    params.push({
      id: name,
      label: raw.title?.trim() || labelOf(name),
      description: raw.description,
      nodeId: '',
      field: name,
      type: paramType(raw),
      default: hasDefault,
      ...(typeof raw.min === 'number' ? { min: raw.min } : {}),
      ...(typeof raw.max === 'number' ? { max: raw.max } : {}),
      ...(options && options.length ? { options } : {}),
      ...(raw.required ? { required: true } : {}),
    });
  }

  const modalities = Array.isArray(gw.output_modalities) && gw.output_modalities.length > 0
    ? gw.output_modalities
    : gw.kind
      ? [gw.kind]
      : ['image'];
  const outputs: WorkflowOutput[] = modalities
    .map(kindRaw => String(kindRaw).toLowerCase())
    .filter((kind, index, list) => list.indexOf(kind) === index)
    .map(kind => ({
      id: `${kind}`,
      kind: KIND_ALIASES[kind] ?? 'text',
      label: kind === 'image' ? '图片' : kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '文本',
      nodeId: '',
      classType: '',
    }));

  const loras: WorkflowLoraGroup[] = (gw.loras ?? [])
    .filter(loader => Array.isArray(loader.rows) && loader.rows.length > 0)
    .map(loader => ({
      node: loader.node,
      ...(loader.title ? { title: loader.title } : {}),
      rows: (loader.rows ?? []).map(row => ({
        key: row.key,
        name: row.name,
        strength: typeof row.strength === 'number' ? row.strength : 1,
        on: row.on !== false,
      })),
    }));

  return {
    id: gw.id,
    name: gw.label?.trim() || gw.id,
    description: gw.description?.trim() || undefined,
    kind: gw.kind,
    inputs,
    params,
    outputs,
    capabilities: gw.capabilities ?? {},
    defaults,
    ...(loras.length ? { loras } : {}),
  };
}

/* ---------------- 模型目录缓存 ---------------- */

let cachedModels: WorkflowSpec[] = [];
let cachedAt = 0;
let inflight: Promise<WorkflowSpec[]> | null = null;

const CACHE_TTL_MS = 30_000;

export async function refreshWorkflows(): Promise<WorkflowSpec[]> {
  if (inflight) return inflight;
  inflight = listGatewayWorkflows()
    .then(list => {
      cachedModels = list.map(toWorkflowSpec);
      cachedAt = Date.now();
      return cachedModels;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function getWorkflows(options?: { force?: boolean }): Promise<WorkflowSpec[]> {
  if (options?.force) return refreshWorkflows();
  if (cachedAt === 0) return refreshWorkflows();
  if (Date.now() - cachedAt > CACHE_TTL_MS) {
    refreshWorkflows().catch(() => undefined);
  }
  return cachedModels;
}

export function getCachedWorkflows(): WorkflowSpec[] {
  return cachedModels;
}

export function invalidateModelCache(): void {
  cachedAt = 0;
}

export function getCachedWorkflow(id: string): WorkflowSpec | undefined {
  return cachedModels.find(item => item.id === id);
}
