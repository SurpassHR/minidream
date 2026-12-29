import type { Express, Request, Response } from 'express';
import path from 'node:path';
import { buildPrompt, convertUiToApi, getWorkflowJson, isUiFormat, introspectWorkflow, pruneDeadNodes, type WorkflowSpec } from './workflow.js';
import {
  deleteImportedWorkflow,
  deleteManifest,
  readManifest,
  readWorkflowJson,
  updateWorkflowNodePositions,
  writeManifest,
  writeWorkflowJson,
  type WorkflowManifestRecord,
  type WorkflowNodePosition,
} from './workflow-plugin-store.js';
import {
  buildCatalogSpecs,
  getCatalogWorkflowJson,
  listCatalogSources,
  mergeRedetectedSpec,
  type WorkflowCatalogOptions,
  type WorkflowCatalogSource,
} from './workflow-catalog.js';
import { getObjectInfo } from './comfyui.js';
import { applyPluginSuggestions, buildPluginAnalysis, serializeAnalysisForLlm, type PluginAnalysis, type PluginCreatorSuggestions } from './plugin-creator.js';
import { buildWorkflowGraph, createParamFromGraphField, listWorkflowInterfaceCandidates, type WorkflowGraph, type WorkflowGraphField, type WorkflowInterfaceCandidates } from './workflow-graph.js';
import { PLUGIN_SKILLS_DIR, deletePluginSkill, generatePluginSkill, readPluginSkill, syncPluginSkill, writeCustomSkill, writePluginSkill } from './workflow-skill.js';
import { defaultPluginResponseProtocol, deletePluginResponseProtocol, readPluginResponseProtocol, syncPluginResponseProtocol, validatePluginResponseProtocol, writePluginResponseProtocol, resolvePluginResponseProtocol, type PluginResponseProtocol } from './workflow-response.js';
import type { PluginSkillChatMessage, PluginSkillChatResult } from './agent/bridge.js';

export interface WorkflowNodeCandidate {
  nodeId: string;
  classType: string;
  title: string;
  fields: Array<{ field: string; type: string; connected: boolean }>;
}

export interface WorkflowPluginContext {
  providerId?: string;
  catalog: WorkflowCatalogOptions;
  dataRoot: string;
  skillsDir?: string;
  objectInfo?: () => Promise<Record<string, any>>;
  isWorkflowEnabled?: (id: string) => boolean;
}

export interface WorkflowPluginApiOptions {
  catalog: WorkflowCatalogOptions;
  dataRoot: string;
  providerId?: string;
  objectInfo?: () => Promise<Record<string, any>>;
  isWorkflowEnabled?: (id: string) => boolean;
  invalidate: () => void;
  /** skill 文件落盘目录（默认仓库 .pi/skills） */
  skillsDir?: string;
  /** 用 plugin-creator 为插件生成 SKILL.md 的调用方（未配置时 generate 端点返回 501） */
  generateSkill?: (spec: WorkflowSpec) => Promise<string>;
  /** 对话调整 Skill 的调用方；返回预览内容，不应在此处写盘 */
  chatSkill?: (
    spec: WorkflowSpec,
    currentSkill: string,
    history: PluginSkillChatMessage[],
    userMessage: string,
  ) => Promise<PluginSkillChatResult>;
  /** 用 plugin-creator 生成配置语义建议的调用方；返回非法结构时由路由层丢弃并回退基础分析 */
  analyzeLlm?: (analysis: PluginAnalysis) => Promise<PluginCreatorSuggestions>;
  /** 多提供商解析：按 providerId 返回该提供商的目录/技能/object_info 上下文 */
  resolveProvider?: (providerId: string) => WorkflowPluginContext | null;
}

function jsonError(res: Response, status: number, message: string): void {
  res.status(status).json({ ok: false, error: message });
}

function safeSlug(value: string): string {
  const id = value
    .trim()
    .replace(/\.json$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!id) throw new Error('无法从文件名生成有效的工作流插件 ID');
  return id;
}

function sourceFor(source: WorkflowCatalogSource): WorkflowManifestRecord['source'] {
  return {
    type: source.source.type,
    workflowFile: source.source.type === 'imported' ? `workflows/${source.id}.json` : source.source.workflowFile,
  };
}

function sourceWorkflowPath(options: WorkflowPluginApiOptions, source: WorkflowCatalogSource): string {
  return source.source.type === 'imported'
    ? path.join(options.catalog.importedDir, `${source.id}.json`)
    : path.join(options.catalog.bundledDir, path.basename(source.source.workflowFile));
}

async function validateConfiguredWorkflow(
  spec: WorkflowSpec,
  json: Record<string, any>,
  objectInfoData: Record<string, any>,
): Promise<void> {
  const normalizedSpec: WorkflowSpec = {
    ...spec,
    inputs: spec.inputs ?? [],
    params: spec.params ?? [],
    outputs: spec.outputs ?? [],
  };
  const inputs = normalizedSpec.inputs;
  const params = Object.fromEntries(normalizedSpec.params.map(param => [param.id, param.default]));
  const uploaded = Object.fromEntries(
    inputs
      .filter(input => input.kind !== 'text' && !input.hidden && typeof input.defaultValue === 'string' && input.defaultValue.trim())
      .map(input => [input.id, String(input.defaultValue).trim()]),
  );
  const text = String(inputs.find(input => input.kind === 'text' && !input.hidden)?.defaultValue ?? '').trim() || 'workflow validation prompt';
  const prompt = await buildPrompt(normalizedSpec, json, {
    objectInfoData,
    prompt: text,
    uploaded,
    params,
  });
  for (const output of normalizedSpec.outputs.filter(item => !item.hidden)) {
    if (!prompt[output.nodeId]) throw new Error(`输出映射 ${output.id} 指向的节点不在提交图中：${output.nodeId}`);
  }
}

function validNodePositions(value: unknown): Record<string, WorkflowNodePosition> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([nodeId, position]) => {
    if (!position || typeof position !== 'object' || Array.isArray(position)) return [];
    const { x, y } = position as { x?: unknown; y?: unknown };
    return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
      ? [[nodeId, { x, y }]]
      : [];
  }));
}

function validateWorkflowJson(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('workflow 必须是 JSON 对象');
  const json = value as Record<string, any>;
  if (!isUiFormat(json)) {
    const entries = Object.values(json);
    if (!entries.length || !entries.some(node => node && typeof node === 'object' && typeof (node as any).class_type === 'string')) {
      throw new Error('不是有效的 ComfyUI 工作流：需要 API 格式节点映射或 UI 格式 nodes 数组');
    }
  }
  return json;
}

function nodeFields(json: Record<string, any>, objectInfoData: Record<string, any>): Map<string, Set<string>> {
  const api = isUiFormat(json)
    ? convertUiToApi(json, objectInfoData)
    : Object.fromEntries(Object.entries(json).filter(([id]) => id !== '_meta'));
  const fields = new Map<string, Set<string>>();
  for (const [id, node] of Object.entries(api)) {
    if (!node || typeof node !== 'object') continue;
    const classType = String((node as any).class_type ?? '');
    const info = objectInfoData[classType]?.input ?? {};
    const defs = { ...(info.required ?? {}), ...(info.optional ?? {}) } as Record<string, unknown>;
    const nodeInputs = (node as any).inputs ?? {};
    const names = new Set([...Object.keys(defs), ...Object.keys(nodeInputs)]);
    // Power Lora Loader 的 lora 是节点视图暴露的逻辑字段：
    // UI 格式通常只有“➕ Add Lora”占位字段，API 格式可能保存为 lora_N 槽位，二者都应映射为 lora。
    if (classType === 'Power Lora Loader (rgthree)' && (
      Object.keys(nodeInputs).some(field => /^lora_\d+$/.test(field))
      || Object.prototype.hasOwnProperty.call(nodeInputs, '➕ Add Lora')
    )) {
      names.add('lora');
    }
    fields.set(id, names);
  }
  return fields;
}

export function validateManifestStructure(previous: WorkflowSpec, next: WorkflowSpec): string | null {
  const groups = [
    ['inputs', previous.inputs ?? [], next.inputs ?? [], ['id', 'kind', 'nodeId', 'field', 'classType']],
    ['outputs', previous.outputs ?? [], next.outputs ?? [], ['id', 'kind', 'nodeId', 'classType']],
  ] as const;
  for (const [name, before, after, structural] of groups) {
    const previousById = new Map(before.map(item => [item.id, item]));
    for (const nextItem of after) {
      const previousItem = previousById.get(nextItem.id);
      if (!previousItem) continue; // 新增候选由 validateWorkflowManifest 校验实际节点结构
      for (const key of structural) {
        if (JSON.stringify((previousItem as any)[key]) !== JSON.stringify((nextItem as any)[key])) {
          return `${name} 映射结构不可修改：${key}`;
        }
      }
    }
  }
  return null;
}

function removeLegacyConnectedInputs<T extends WorkflowSpec>(
  manifest: T,
  json: Record<string, any>,
  objectInfoData: Record<string, any>,
): T {
  const api = isUiFormat(json)
    ? convertUiToApi(json, objectInfoData)
    : Object.fromEntries(Object.entries(json).filter(([id]) => id !== '_meta' && id !== '_minidream_node_positions'));
  const candidates = new Set(listWorkflowInterfaceCandidates(json, objectInfoData).inputs.map(candidate => `${candidate.nodeId}:${candidate.field}`));
  const inputs = (manifest.inputs ?? []).filter(input => {
    const node = api[input.nodeId] as { class_type?: string; inputs?: Record<string, unknown> } | undefined;
    const value = node?.inputs?.[input.field];
    const isLegacyConnectedText = input.kind === 'text'
      && node
      && input.classType === node.class_type
      && Array.isArray(value)
      && !candidates.has(`${input.nodeId}:${input.field}`);
    return !isLegacyConnectedText;
  });
  return inputs.length === (manifest.inputs ?? []).length ? manifest : { ...manifest, inputs } as T;
}

export async function validateWorkflowManifest(
  manifest: WorkflowSpec,
  json: Record<string, any>,
  objectInfoData: Record<string, any> = {},
  requireOutput = true,
): Promise<string | null> {
  const fields = nodeFields(json, objectInfoData);
  const ids = new Set<string>();
  const addId = (group: string, id: string): string | null => {
    if (!id.trim()) return `${group} 映射 ID 不能为空`;
    if (ids.has(`${group}:${id}`)) return `${group} 映射 ID 重复：${id}`;
    ids.add(`${group}:${id}`);
    return null;
  };
  const candidates = listWorkflowInterfaceCandidates(json, objectInfoData);
  const inputCandidates = new Map(candidates.inputs.map(candidate => [`${candidate.nodeId}:${candidate.field}`, candidate]));
  const outputCandidates = new Map(candidates.outputs.map(candidate => [`${candidate.nodeId}:${candidate.slot}`, candidate]));
  for (const input of manifest.inputs ?? []) {
    const idError = addId('inputs', input.id);
    if (idError) return idError;
    if (!fields.has(input.nodeId)) return `inputs 映射 ${input.id} 指向不存在节点：${input.nodeId}`;
    if (!fields.get(input.nodeId)!.has(input.field)) return `inputs 映射 ${input.id} 指向不存在字段：${input.nodeId}.${input.field}`;
    const candidate = inputCandidates.get(`${input.nodeId}:${input.field}`);
    if (!candidate) return `inputs 映射 ${input.id} 必须指向未连接且可注入的输入字段`;
    if (input.type && input.type !== candidate.type) return `inputs 映射 ${input.id} 的端口类型与节点定义不匹配`;
    if (input.kind !== candidate.kind) return `inputs 映射 ${input.id} 的类型与节点字段不匹配`;
  }
  for (const param of manifest.params ?? []) {
    const idError = addId('params', param.id);
    if (idError) return idError;
    if (!fields.has(param.nodeId)) return `params 映射 ${param.id} 指向不存在节点：${param.nodeId}`;
    if (param.bypass === true) continue; // 节点屏蔽（bypass）参数没有真实字段，跳过字段校验
    if (!fields.get(param.nodeId)!.has(param.field)) return `params 映射 ${param.id} 指向不存在字段：${param.nodeId}.${param.field}`;
    for (const applyId of param.applyTo ?? []) {
      if (!fields.has(applyId)) return `params 映射 ${param.id} applyTo 指向不存在节点：${applyId}`;
    }
  }
  for (const input of manifest.inputs ?? []) {
    if (!['text', 'image', 'video', 'number', 'boolean'].includes(input.kind)) return `inputs 映射 ${input.id} 的类型无效`;
    if (input.type && !['STRING', 'IMAGE', 'VIDEO', 'INT', 'FLOAT', 'NUMBER', 'BOOLEAN', 'COMBO'].includes(input.type)) return `inputs 映射 ${input.id} 的端口类型无效：${input.type}`;
  }
  for (const param of manifest.params ?? []) {
    if (!['INT', 'FLOAT', 'BOOLEAN', 'STRING', 'SEED', 'combo'].includes(param.type)) return `params 映射 ${param.id} 的类型无效`;
  }
  for (const output of manifest.outputs ?? []) {
    if (!['image', 'video', 'text', 'number', 'boolean'].includes(output.kind)) return `outputs 映射 ${output.id} 的类型无效`;
    if (output.type && !['IMAGE', 'VIDEO', 'STRING', 'INT', 'FLOAT', 'NUMBER', 'BOOLEAN'].includes(output.type)) return `outputs 映射 ${output.id} 的端口类型不允许返回：${output.type}`;
    if (output.kind === 'number' && output.type && !['INT', 'FLOAT', 'NUMBER'].includes(output.type)) return `outputs 映射 ${output.id} 的类型与端口不匹配`;
    if (output.kind === 'boolean' && output.type !== 'BOOLEAN') return `outputs 映射 ${output.id} 的类型与端口不匹配`;
    if (output.kind === 'image' && output.type && output.type !== 'IMAGE') return `outputs 映射 ${output.id} 的类型与端口不匹配`;
    if (output.kind === 'video' && output.type && output.type !== 'VIDEO') return `outputs 映射 ${output.id} 的类型与端口不匹配`;
    if (output.kind === 'text' && output.type && output.type !== 'STRING') return `outputs 映射 ${output.id} 的类型与端口不匹配`;

    const idError = addId('outputs', output.id);
    if (idError) return idError;
    if (!fields.has(output.nodeId)) return `outputs 映射 ${output.id} 指向不存在节点：${output.nodeId}`;
    if (output.slot !== undefined) {
      const candidate = outputCandidates.get(`${output.nodeId}:${output.slot}`);
      if (!candidate) return `outputs 映射 ${output.id} 指向不存在或不可返回的输出端口：${output.nodeId}.${output.slot}`;
      if (output.classType !== candidate.classType) return `outputs 映射 ${output.id} 的节点类型与源工作流不匹配`;
      if (output.type && output.type !== candidate.type) return `outputs 映射 ${output.id} 的端口类型与节点定义不匹配`;
      if (output.kind !== candidate.kind) return `outputs 映射 ${output.id} 的类型与输出端口不匹配`;
    } else if (!candidates.outputs.some(candidate => candidate.nodeId === output.nodeId)) {
      return `outputs 映射 ${output.id} 指向的节点没有可返回的输出端口`;
    }
    if (output.type && !['IMAGE', 'VIDEO', 'STRING', 'INT', 'FLOAT', 'NUMBER', 'BOOLEAN'].includes(output.type)) return `outputs 映射 ${output.id} 的输出类型不允许返回：${output.type}`;
  }
  if (requireOutput && !manifest.outputs?.some(output => !output.hidden)) return '至少保留一个可用输出映射';
  return null;
}

function graphFields(graph: WorkflowGraph): WorkflowGraphField[] {
  return graph.nodes.flatMap(node => node.fields);
}

export function validateParamMappings(manifest: WorkflowSpec, graph: WorkflowGraph): string | null {
  const fields = graphFields(graph);
  const seen = new Set<string>();
  for (const param of manifest.params ?? []) {
    const key = `${param.nodeId}:${param.field}`;
    if (seen.has(key)) return `params 映射重复：${key}`;
    seen.add(key);
    // 节点屏蔽（bypass）参数没有真实字段：仅要求节点存在于图中
    if (param.bypass === true) {
      if (!fields.some(candidate => candidate.nodeId === param.nodeId)) {
        return `params 映射 ${param.id} 指向不存在节点：${param.nodeId}`;
      }
      continue;
    }
    const node = graph.nodes.find(candidate => candidate.nodeId === param.nodeId);
    const nodeFields = fields.filter(candidate => candidate.nodeId === param.nodeId);
    // Power Lora Loader 的 `lora` 是节点视图合成的逻辑字段，源 JSON 实际保存为 lora_1、lora_2…。
    // 保存校验不能把逻辑字段当成普通 widget 字段查找，否则合法的 lora-<nodeId> 会被误报为不存在。
    if (
      param.field === 'lora'
      && param.type === 'combo'
      && node?.classType === 'Power Lora Loader (rgthree)'
      && nodeFields.some(candidate => /^lora_\d+$/.test(candidate.field))
    ) {
      if (param.id !== `lora-${param.nodeId}`) return `params 映射 ${param.id} 的 ID 不符合字段映射：应为 lora-${param.nodeId}`;
      continue;
    }
    const field = fields.find(candidate => candidate.nodeId === param.nodeId && candidate.field === param.field);
    if (!field) return `params 映射 ${param.id} 指向不存在字段：${param.nodeId}.${param.field}`;
    if (!field.selectable || field.connected) return `params 映射 ${param.id} 只能指向未连接的 widget 字段`;
    const generated = createParamFromGraphField(field);
    if (param.id !== generated.id) return `params 映射 ${param.id} 的 ID 不符合字段映射：应为 ${generated.id}`;
    if (param.type !== generated.type) return `params 映射 ${param.id} 的类型不可修改：应为 ${generated.type}`;
    // applyTo 只由 graph 对共享采样参数/逻辑 LoRA 字段生成；校验直接对比同一来源，
    // 避免按“同名可勾选字段”重新推导导致 add_noise 等非共享重复字段误报结构不符。
    const expected = [...(field.applyTo ?? [])].sort();
    if (JSON.stringify([...(param.applyTo ?? [])].sort()) !== JSON.stringify(expected)) {
      return `params 映射 ${param.id} 的 applyTo 不符合工作流结构`;
    }
  }
  return null;
}

function inferType(value: unknown): string {
  if (Array.isArray(value)) return 'LINK';
  if (typeof value === 'boolean') return 'BOOLEAN';
  if (typeof value === 'number') return Number.isInteger(value) ? 'INT' : 'FLOAT';
  if (typeof value === 'string') return 'STRING';
  return 'UNKNOWN';
}

async function objectInfoOf(options: WorkflowPluginApiOptions): Promise<Record<string, any>> {
  return (options.objectInfo ?? getObjectInfo)().catch(() => ({}));
}

async function nodeCandidates(options: WorkflowPluginApiOptions, source: WorkflowCatalogSource): Promise<WorkflowNodeCandidate[]> {
  const oi = await objectInfoOf(options);
  const json = source.json;
  const api = isUiFormat(json)
    ? convertUiToApi(json, oi)
    : Object.fromEntries(Object.entries(json).filter(([id]) => id !== '_meta'));
  const candidates: WorkflowNodeCandidate[] = [];
  for (const [nodeId, node] of Object.entries(api)) {
    if (!node || typeof node !== 'object') continue;
    const classType = String((node as any).class_type ?? '');
    const info = oi[classType]?.input ?? {};
    const defs = { ...(info.required ?? {}), ...(info.optional ?? {}) } as Record<string, any>;
    const fields = Object.entries((node as any).inputs ?? {}).map(([field, value]) => ({
      field,
      type: typeof defs[field] === 'string' ? defs[field] : inferType(value),
      connected: Array.isArray(value),
    }));
    candidates.push({ nodeId, classType, title: String((node as any)._meta?.title ?? classType), fields });
  }
  return candidates;
}

export function validateWorkflowOutputMappings(spec: WorkflowSpec, prompt: Record<string, any>): void {
  for (const output of spec.outputs.filter(item => !item.hidden)) {
    if (!prompt[output.nodeId]) throw new Error(`输出映射 ${output.id} 指向的节点不在提交图中：${output.nodeId}`);
  }
}

function llmSpec(spec: WorkflowSpec): Record<string, any> {
  const inputs = spec.inputs.filter(item => !item.hidden).map(({ nodeId: _nodeId, field: _field, classType: _classType, primary: _primary, defaultValue, ...item }) => ({
    ...item,
    ...(defaultValue !== undefined ? { defaultValue } : {}),
  }));
  const params = spec.params.filter(item => !item.hidden && item.llm !== false && !item.bypass).map(({ nodeId: _nodeId, field: _field, applyTo: _applyTo, multiple, strengthable, options, llm: _llm, bypass: _bypass, ...item }) => ({
    ...item,
    ...(multiple !== undefined ? { multiple } : {}),
    ...(strengthable !== undefined ? { strengthable } : {}),
    ...(options?.length ? { options: options.slice(0, 32) } : {}),
  }));
  const outputs = spec.outputs.filter(item => !item.hidden).map(({ nodeId: _nodeId, classType: _classType, ...item }) => item);
  return { id: spec.id, name: spec.name, description: spec.description, inputs, params, outputs };
}

export function serializeWorkflowForLlm(spec: WorkflowSpec): Record<string, any> {
  return llmSpec(spec);
}

/**
 * workflow.list 的紧凑摘要：保留选择工作流所需的 id/名称/用途/输入输出类型/可调参数名，
 * 以及每个映射的 description（用户为 LLM 填写的用途说明，类似 skill 的 description）。
 * 不含 default/min/max/step/options 等细节，避免 Agent 上下文被 JSON 细节淹没、误把原始 JSON 回贴给用户。
 */
export function summarizeWorkflowsForLlm(specs: WorkflowSpec[], providerId: string = 'default'): Record<string, any>[] {
  return specs.map(spec => ({
    // 默认提供商保持裸 ID 兼容旧 Agent 提示；其它提供商必须用 provider/model 消除同名歧义
    id: providerId === 'default' ? spec.id : `${providerId}/${spec.id}`,
    ...(providerId === 'default' ? {} : { providerId, modelId: spec.id }),
    name: spec.name,
    description: spec.description,
    inputs: (spec.inputs ?? []).filter(item => !item.hidden).map(item => ({
      kind: item.kind,
      label: item.label,
      ...(item.description?.trim() ? { description: item.description } : {}),
    })),
    outputs: (spec.outputs ?? []).filter(item => !item.hidden).map(item => ({
      kind: item.kind,
      label: item.label,
      ...(item.description?.trim() ? { description: item.description } : {}),
    })),
    params: (spec.params ?? []).filter(item => !item.hidden && item.llm !== false && !item.bypass).map(item => ({
      id: item.id,
      label: item.label,
      type: item.type,
      ...(item.description?.trim() ? { description: item.description } : {}),
    })),
  }));
}

function currentSource(options: WorkflowPluginApiOptions, id: string): WorkflowCatalogSource | undefined {
  return listCatalogSources(options.catalog).find(source => source.id === id);
}

async function pluginList(options: WorkflowPluginApiOptions): Promise<Record<string, any>[]> {
  const specs = await buildCatalogSpecs(options.catalog);
  const sources = listCatalogSources(options.catalog);
  const specById = new Map(specs.map(spec => [spec.id, spec]));
  return sources.map(source => {
    const spec = specById.get(source.id);
    const read = readManifest(options.catalog.manifestDir, source.id);
    return {
      ...(spec ?? { id: source.id, name: source.id, inputs: [], params: [], outputs: [] }),
      providerId: options.providerId ?? 'default',
      modelId: source.id,
      source: source.source,
      hasManifest: read.status === 'valid',
      editable: true,
      enabled: options.isWorkflowEnabled?.(source.id) ?? true,
      available: source.source.type === 'bundled' || read.status === 'valid',
      ...(read.status === 'invalid' ? { manifestError: read.error } : {}),
    };
  });
}

export function createWorkflowPluginRouter(legacyOptions: WorkflowPluginApiOptions): (req: Request, res: Response, next: () => void) => void {
  const legacyContext: WorkflowPluginContext = {
    providerId: legacyOptions.providerId ?? 'default',
    catalog: legacyOptions.catalog,
    dataRoot: legacyOptions.dataRoot,
    skillsDir: legacyOptions.skillsDir,
    objectInfo: legacyOptions.objectInfo,
    isWorkflowEnabled: legacyOptions.isWorkflowEnabled,
  };
  return async (req, res, next) => {
    try {
      // 兼容旧 /api/plugins（默认提供商）与 /api/providers/:providerId/models（按提供商隔离）
      const providerMatch = req.path.match(/^\/api\/providers\/([^/]+)\/models(\/.*)?$/);
      let providerId = 'default';
      let subPath = req.path;
      let context: WorkflowPluginContext | null | undefined;
      if (providerMatch) {
        providerId = decodeURIComponent(providerMatch[1]!);
        subPath = providerMatch[2] ?? '';
        context = legacyOptions.resolveProvider?.(providerId) ?? null;
        if (!context) {
          jsonError(res, 404, `未找到提供商：${providerId}`);
          return;
        }
      } else if (req.path === '/api/plugins' || req.path.startsWith('/api/plugins/')) {
        subPath = req.path.slice('/api/plugins'.length);
        context = legacyOptions.resolveProvider?.('default') ?? legacyContext;
      } else {
        next();
        return;
      }
      const options: WorkflowPluginApiOptions = {
        ...legacyOptions,
        providerId,
        catalog: context.catalog,
        dataRoot: context.dataRoot,
        skillsDir: context.skillsDir ?? legacyOptions.skillsDir,
        objectInfo: context.objectInfo ?? legacyOptions.objectInfo,
        isWorkflowEnabled: context.isWorkflowEnabled ?? legacyOptions.isWorkflowEnabled,
      };
      const skillsDir = options.skillsDir ?? PLUGIN_SKILLS_DIR;
      const skillSpec = async (id: string): Promise<WorkflowSpec | null> =>
        (await buildCatalogSpecs(options.catalog)).find(spec => spec.id === id) ?? null;
      if (req.method === 'POST' && subPath === '/import') {
        const body = req.body ?? {};
        const raw = validateWorkflowJson(body.workflow);
        const filename = typeof body.filename === 'string' ? body.filename : '';
        const id = safeSlug(filename || String(body.name || 'workflow'));
        const existing = currentSource(options, id);
        if (existing && (!body.overwrite || existing.source.type === 'bundled')) {
          jsonError(res, 409, `工作流插件已存在：${id}`);
          return;
        }
        const source = { id, source: { type: 'imported' as const, workflowFile: `workflows/${id}.json` }, json: raw };
        const oi = await objectInfoOf(options);
        const detected = await introspectWorkflow(raw, oi);
        const manifest: WorkflowManifestRecord = {
          ...detected,
          // 自动识别结果只作为接口候选，默认不暴露；用户在“工作流接口”中显式启用。
          inputs: detected.inputs.map(input => ({ ...input, hidden: true })),
          outputs: detected.outputs.map(output => ({ ...output, hidden: true })),
          // 参数由节点视图显式勾选，避免表单默认暴露全部自动识别参数。
          params: [],
          id,
          name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : detected.name || id,
          description: detected.description,
          source: source.source,
          providerId: options.providerId ?? 'default',
          hasManifest: true,
          editable: true,
        };          // 初次导入只建立自动识别候选，输入/输出默认隐藏；用户完成接口选择后再要求至少一个输出。
          const validationError = await validateWorkflowManifest(manifest, raw, oi, false);
        if (validationError) {
          jsonError(res, 400, validationError);
          return;
        }
        writeWorkflowJson(options.dataRoot, id, raw);
        writeManifest(options.catalog.manifestDir, manifest);
        try {
          syncPluginSkill(manifest, skillsDir);
          syncPluginResponseProtocol(manifest, skillsDir);
        } catch (error) {
          console.error(`[workflow-skill] 生成 ${id} 失败:`, error);
        }
        options.invalidate();
        res.json({ ok: true, plugin: { ...manifest, enabled: options.isWorkflowEnabled?.(id) ?? true, available: true } });
        return;
      }

      const responseMatch = subPath.match(/^\/([^/]+)\/response(?:\/(regenerate))?$/);
      if (responseMatch) {
        const id = decodeURIComponent(responseMatch[1]!);
        const spec = await skillSpec(id);
        if (!spec) {
          jsonError(res, 404, `未找到工作流插件：${id}`);
          return;
        }
        if (req.method === 'GET') {
          const protocol = resolvePluginResponseProtocol(id, spec, skillsDir);
          res.json({ ok: true, protocol });
          return;
        }
        if (req.method === 'PUT' && !responseMatch[2]) {
          const protocol = req.body?.protocol as unknown;
          const errors = validatePluginResponseProtocol(protocol, spec);
          if (errors.length > 0) {
            jsonError(res, 400, errors.join('；'));
            return;
          }
          writePluginResponseProtocol(id, protocol as PluginResponseProtocol, skillsDir);
          res.json({ ok: true, protocol });
          return;
        }
        if (req.method === 'POST' && responseMatch[2] === 'regenerate') {
          const protocol = defaultPluginResponseProtocol();
          writePluginResponseProtocol(id, protocol, skillsDir);
          res.json({ ok: true, protocol });
          return;
        }
      }

      const skillMatch = subPath.match(/^\/([^/]+)\/skill(?:\/(regenerate|generate|chat))?$/);
      if (skillMatch) {
        const id = decodeURIComponent(skillMatch[1]!);
        const spec = await skillSpec(id);
        if (!spec) {
          jsonError(res, 404, `未找到工作流插件：${id}`);
          return;
        }
        if (req.method === 'GET') {
          const existing = readPluginSkill(id, skillsDir);
          if (existing) {
            res.type('text/markdown').send(existing);
          } else {
            const content = writePluginSkill(spec, skillsDir);
            res.type('text/markdown').send(content);
          }
          return;
        }
        if (req.method === 'PUT') {
          const content = req.body?.content;
          if (typeof content !== 'string' || !content.trim()) {
            jsonError(res, 400, 'content 必须是非空字符串');
            return;
          }
          writeCustomSkill(id, content, skillsDir);
          res.json({ ok: true, content });
          return;
        }
        if (req.method === 'POST' && subPath.endsWith('/skill/regenerate')) {
          writePluginSkill(spec, skillsDir);
          res.json({ ok: true });
          return;
        }
        if (req.method === 'POST' && subPath.endsWith('/skill/generate')) {
          if (!options.generateSkill) {
            res.status(501).json({ ok: false, error: '未配置 plugin-creator 生成器' });
            return;
          }
          const content = await options.generateSkill(spec);
          writeCustomSkill(id, content, skillsDir);
          res.json({ ok: true, content });
          return;
        }
        if (req.method === 'POST' && subPath.endsWith('/skill/chat')) {
          if (!options.chatSkill) {
            res.status(501).json({ ok: false, error: '未配置 Skill 对话生成器' });
            return;
          }
          const userMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
          if (!userMessage) {
            jsonError(res, 400, 'message 必须是非空字符串');
            return;
          }
          const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
          const history: PluginSkillChatMessage[] = rawHistory
            .filter((item: unknown): item is { role: string; content: string } => {
              if (!item || typeof item !== 'object') return false;
              const value = item as { role?: unknown; content?: unknown };
              return (value.role === 'user' || value.role === 'assistant')
                && typeof value.content === 'string'
                && value.content.trim().length > 0;
            })
            .slice(-20)
            .map((item: { role: string; content: string }) => ({ role: item.role as 'user' | 'assistant', content: item.content.slice(0, 12_000) }));
          const suppliedSkill = typeof req.body?.currentSkill === 'string' ? req.body.currentSkill : '';
          const currentSkill = suppliedSkill.trim()
            ? suppliedSkill.slice(0, 100_000)
            : readPluginSkill(id, skillsDir) ?? generatePluginSkill(spec);
          const result = await options.chatSkill(spec, currentSkill, history, userMessage);
          res.json({ ok: true, reply: result.reply, skill: result.skill });
          return;
        }
      }

      const match = subPath.match(/^\/([^/]+)(?:\/(nodes|graph|interface-candidates|redetect|analyze|configure))?$/);
      if (match) {
        const id = decodeURIComponent(match[1]!);
        const action = match[2];
        const source = currentSource(options, id);
        if (!source) {
          jsonError(res, 404, `未找到工作流插件：${id}`);
          return;
        }
        if (req.method === 'GET' && action === 'nodes') {
          res.json({ nodes: await nodeCandidates(options, source) });
          return;
        }
        if (req.method === 'GET' && action === 'interface-candidates') {
          const objectInfoData = await objectInfoOf(options);
          const candidates: WorkflowInterfaceCandidates = listWorkflowInterfaceCandidates(source.json, objectInfoData);
          res.json({ candidates });
          return;
        }
        if (req.method === 'GET' && action === 'graph') {
          const manifestRead = readManifest(options.catalog.manifestDir, id);
          const objectInfoData = await objectInfoOf(options);
          const manifest = manifestRead.status === 'valid'
            ? manifestRead.manifest
            : { params: [] };
          const graph = buildWorkflowGraph(source.json, objectInfoData, manifest);
          if (manifestRead.status === 'invalid') graph.manifestError = manifestRead.error;
          res.json({ graph });
          return;
        }
        if (req.method === 'POST' && action === 'analyze') {
          // 只生成配置建议预览，不写任何文件；落盘必须走用户确认后的保存流程。
          const objectInfoData = await objectInfoOf(options);
          const manifestRead = readManifest(options.catalog.manifestDir, id);
          const spec = await skillSpec(id) ?? await introspectWorkflow(source.json, objectInfoData);
          const graph = buildWorkflowGraph(source.json, objectInfoData, manifestRead.status === 'valid' ? manifestRead.manifest : { params: [] });
          let analysis = buildPluginAnalysis({ spec, graph, format: isUiFormat(source.json) ? 'ui' : 'api' });
          const warnings: string[] = [];
          if (options.analyzeLlm && req.body?.useLlm !== false) {
            try {
              const suggestions = await options.analyzeLlm(analysis);
              const merged = applyPluginSuggestions(analysis, suggestions);
              analysis = merged.analysis;
              warnings.push(...merged.warnings);
            } catch (error) {
              // LLM 失败或返回非法结构：丢弃建议，保留基础分析
              warnings.push(`配置建议生成失败，已保留基础分析：${(error as Error).message}`);
            }
          }
          res.json({ ok: true, analysis, ...(warnings.length ? { warnings } : {}) });
          return;
        }
        if (req.method === 'POST' && action === 'configure') {
          // 用户确认后的完整配置保存：先全部校验并预生成 Skill/response，再统一写盘。
          // 任一步失败都不会改动 manifest、SKILL.md 或 response.json。
          const body = (req.body ?? {}) as {
            manifest?: WorkflowManifestRecord;
            overwriteSkill?: boolean;
            overwriteResponse?: boolean;
            nodePositions?: Record<string, WorkflowNodePosition>;
            positionsOnly?: boolean;
          };
          const manifest = body.manifest;
          if (!manifest || typeof manifest !== 'object' || manifest.id !== id) {
            jsonError(res, 400, 'manifest.id 必须与 URL 中的工作流 ID 一致');
            return;
          }
          const objectInfoData = await objectInfoOf(options);
          const previous = readManifest(options.catalog.manifestDir, id);
          const validPositions = validNodePositions(body.nodePositions);
          // 即使只保存节点位置，也先兼容清理旧版失效输入映射，避免旧 manifest 阻断布局保存。
          if (previous.status === 'valid' && body.positionsOnly === true && Object.keys(validPositions).length > 0) {
            const cleanedPrevious = removeLegacyConnectedInputs(previous.manifest, source.json, objectInfoData);
            await validateConfiguredWorkflow(cleanedPrevious, source.json, objectInfoData);
            if (cleanedPrevious !== previous.manifest) writeManifest(options.catalog.manifestDir, cleanedPrevious);
            updateWorkflowNodePositions(sourceWorkflowPath(options, source), validPositions);
            options.invalidate();
            res.json({ ok: true, plugin: cleanedPrevious });
            return;
          }
          const previousSpec = previous.status === 'valid'
            ? previous.manifest
            : await introspectWorkflow(source.json, objectInfoData);
          const cleanedManifest = removeLegacyConnectedInputs(manifest, source.json, objectInfoData);
          const structureError = validateManifestStructure(previousSpec, cleanedManifest);
          if (structureError) {
            jsonError(res, 400, structureError);
            return;
          }
          const graph = buildWorkflowGraph(source.json, objectInfoData, previousSpec);
          const paramError = validateParamMappings(cleanedManifest, graph);
          if (paramError) {
            jsonError(res, 400, paramError);
            return;
          }
          const requireOutput = previous.status === 'valid' && previous.manifest.outputs.some(output => !output.hidden);
          const manifestError = await validateWorkflowManifest(cleanedManifest, source.json, objectInfoData, requireOutput);
          if (manifestError) {
            jsonError(res, 400, manifestError);
            return;
          }
          const normalized: WorkflowManifestRecord = { ...cleanedManifest, source: sourceFor(source), providerId: options.providerId ?? 'default', hasManifest: true, editable: true };
          await validateConfiguredWorkflow(normalized, source.json, objectInfoData);

          // 预生成阶段：LLM Skill 或默认协议的任何失败都发生在写盘之前
          let skillContent: string | null = null;
          if (body.overwriteSkill === true) {
            skillContent = options.generateSkill
              ? await options.generateSkill(normalized)
              : generatePluginSkill(normalized);
          }
          let responseProtocol: PluginResponseProtocol | null = null;
          if (body.overwriteResponse === true) {
            responseProtocol = defaultPluginResponseProtocol();
            const protocolErrors = validatePluginResponseProtocol(responseProtocol, normalized);
            if (protocolErrors.length > 0) {
              jsonError(res, 400, protocolErrors.join('；'));
              return;
            }
          }

          writeManifest(options.catalog.manifestDir, normalized);
          updateWorkflowNodePositions(sourceWorkflowPath(options, source), validPositions);
          try {
            if (body.overwriteSkill === true && skillContent !== null) {
              writeCustomSkill(id, skillContent, skillsDir);
            } else {
              syncPluginSkill(normalized, skillsDir); // 只补缺失/自动版，不覆盖自定义
            }
            if (body.overwriteResponse === true && responseProtocol !== null) {
              writePluginResponseProtocol(id, responseProtocol, skillsDir);
            } else {
              syncPluginResponseProtocol(normalized, skillsDir);
            }
          } catch (error) {
            console.error(`[workflow-plugin] 配置 ${id} 的 Skill/response 同步失败:`, error);
          }
          options.invalidate();
          res.json({ ok: true, plugin: normalized });
          return;
        }
        if (req.method === 'POST' && action === 'redetect') {
          const read = readManifest(options.catalog.manifestDir, id);
          const current = read.status === 'valid' ? read.manifest : await introspectWorkflow(source.json, await objectInfoOf(options));
          const detected = await introspectWorkflow(source.json, await objectInfoOf(options));
          res.json(await mergeRedetectedSpec(current, detected));
          return;
        }
        if (req.method === 'PUT' && !action) {
          const body = (req.body ?? {}) as WorkflowManifestRecord & { nodePositions?: Record<string, WorkflowNodePosition> };
          const { nodePositions, ...manifest } = body;
          if (!manifest || manifest.id !== id) {
            jsonError(res, 400, 'manifest.id 必须与 URL 中的工作流 ID 一致');
            return;
          }
          const previous = readManifest(options.catalog.manifestDir, id);
          const previousSpec = previous.status === 'valid'
            ? previous.manifest
            : await introspectWorkflow(source.json, await objectInfoOf(options));
          const objectInfoData = await objectInfoOf(options);
          const cleanedManifest = removeLegacyConnectedInputs(manifest, source.json, objectInfoData);
          const structureError = validateManifestStructure(previousSpec, cleanedManifest);
          if (structureError) {
            jsonError(res, 400, structureError);
            return;
          }
          const graph = buildWorkflowGraph(source.json, objectInfoData, previousSpec);
          const paramError = validateParamMappings(cleanedManifest, graph);
          if (paramError) {
            jsonError(res, 400, paramError);
            return;
          }
          const requireOutput = previous.status === 'valid' && previous.manifest.outputs.some(output => !output.hidden);
          const error = await validateWorkflowManifest(cleanedManifest, source.json, objectInfoData, requireOutput);
          if (error) {
            jsonError(res, 400, error);
            return;
          }
          const normalized = { ...cleanedManifest, source: sourceFor(source), providerId: options.providerId ?? 'default', hasManifest: true, editable: true };
          await validateConfiguredWorkflow(normalized, source.json, objectInfoData);
          writeManifest(options.catalog.manifestDir, normalized);
          if (isUiFormat(source.json)) {
            updateWorkflowNodePositions(sourceWorkflowPath(options, source), validNodePositions(nodePositions));
          }
          try {
            const spec = await skillSpec(id);
            if (spec) syncPluginResponseProtocol(spec, skillsDir);
          } catch (error) {
            console.error(`[workflow-skill] 同步 ${id} 回复协议失败:`, error);
          }
          options.invalidate();
          res.json({ ok: true, plugin: normalized });
          return;
        }
        if (req.method === 'DELETE' && !action) {
          if (source.source.type === 'imported') {
            deleteImportedWorkflow(options.dataRoot, id);
          }
          deleteManifest(options.catalog.manifestDir, id);
          try {
            deletePluginSkill(id, skillsDir);
            deletePluginResponseProtocol(id, skillsDir);
          } catch (error) {
            console.error(`[workflow-skill] 删除 ${id} skill 失败:`, error);
          }
          options.invalidate();
          res.json({ ok: true });
          return;
        }
      }

      if (req.method === 'GET' && subPath === '') {
        res.json(await pluginList(options));
        return;
      }
      next();
    } catch (error) {
      jsonError(res, 400, (error as Error).message);
    }
  };
}
