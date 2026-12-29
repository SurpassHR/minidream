import type { WorkflowInput, WorkflowParam, WorkflowSpec } from './workflow.js';

export type WorkflowFormSection = 'text' | 'media' | 'param' | 'lora';

export type WorkflowFormFieldKind =
  | 'text'
  | 'image'
  | 'video'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'seed'
  | 'string';

export interface WorkflowFormField {
  id: string;
  section: WorkflowFormSection;
  kind: WorkflowFormFieldKind;
  type: string;
  label: string;
  required: boolean;
  primary?: boolean;
  default?: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  description?: string;
}

export interface WorkflowLoraRowField {
  row?: string;
  name: string;
  strength: number;
  enabled: boolean;
}

export interface WorkflowLoraGroupField {
  node: string;
  title?: string;
  rows: WorkflowLoraRowField[];
}

export interface WorkflowLoraOverride {
  node: string;
  row?: string;
  name?: string;
  strength?: number;
  enabled?: boolean;
  add?: boolean;
}

export interface WorkflowInputForm {
  schemaVersion: 1;
  workflowId: string;
  name: string;
  kind?: string;
  outputModalities: string[];
  fields: WorkflowFormField[];
  requiredFieldIds: string[];
  loraGroups?: WorkflowLoraGroupField[];
  submissionTemplate: {
    workflowId: string;
    formValues: Record<string, unknown>;
    files?: Record<string, string | string[]>;
  };
}

export type WorkflowFormErrorCode =
  | 'MISSING_REQUIRED'
  | 'INVALID_TYPE'
  | 'OUT_OF_RANGE'
  | 'INVALID_OPTION'
  | 'UNSUPPORTED_MEDIA'
  | 'MEDIA_COUNT_LOW'
  | 'MEDIA_COUNT_HIGH'
  | 'INVALID_LORA';

export interface WorkflowFormValidationError {
  fieldId: string;
  section: WorkflowFormSection;
  code: WorkflowFormErrorCode;
  message: string;
  expected?: string;
}

export interface RawFormSubmission {
  formValues?: Record<string, unknown>;
  files?: Record<string, unknown>;
  prompt?: string;
  params?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  images?: unknown[];
  videos?: unknown[];
  lora_overrides?: unknown;
  loraOverrides?: unknown;
}

export interface NormalizedFormSubmission {
  formValues: Record<string, unknown>;
  prompt: string;
  inputValues: Record<string, unknown>;
  params: Record<string, unknown>;
  images: string[];
  videos: string[];
  files: Record<string, string[]>;
}

function mapParamKind(param: WorkflowParam): WorkflowFormFieldKind {
  switch (param.type) {
    case 'INT':
      return 'integer';
    case 'FLOAT':
      return 'number';
    case 'BOOLEAN':
      return 'boolean';
    case 'SEED':
      return 'seed';
    case 'combo':
      return 'enum';
    default:
      return 'string';
  }
}

function minMediaRequired(input: Pick<WorkflowInput, 'required' | 'min'>): number {
  return Math.max(input.required ? 1 : 0, typeof input.min === 'number' && input.min > 0 ? input.min : 0);
}

function maxMediaAllowed(input: Pick<WorkflowInput, 'type' | 'max'>): number | undefined {
  if (input.type === 'file_list') {
    return typeof input.max === 'number' && input.max > 0 ? input.max : undefined;
  }
  return 1;
}

function toStringList(value: unknown): string[] {
  if (typeof value === 'string') {
    const t = value.trim();
    return t ? [t] : [];
  }
  if (Array.isArray(value)) {
    return value
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }
  return [];
}

export function defaultLoraOverrides(groups: WorkflowSpec['loras'] = []): WorkflowLoraOverride[] {
  const overrides: WorkflowLoraOverride[] = [];
  for (const group of groups ?? []) {
    for (const row of group.rows) {
      overrides.push({
        node: group.node,
        ...(row.key ? { row: row.key } : {}),
        name: row.name,
        strength: row.strength,
        enabled: row.on,
      });
    }
  }
  return overrides;
}

/**
 * 用节点/请求提供的部分覆盖项合并网关预设，生成完整的 lora_overrides 数组。
 * 未匹配到的行保持网关预设；支持按 (node,row) 匹配，旧节点 id 可按 row 回退匹配。
 */
export function resolveLoraOverrides(
  groups: WorkflowSpec['loras'] = [],
  value?: unknown,
): WorkflowLoraOverride[] {
  const groupList = (groups ?? []).filter(group => group.rows.length > 0);
  if (groupList.length === 0) return [];
  const saved = Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    : [];
  return groupList.flatMap(group => group.rows.map(row => {
    const rowKey = row.key;
    const match = saved.find(item => {
      const itemRow = typeof item.row === 'string' ? item.row : '';
      const itemNode = typeof item.node === 'string' ? item.node : '';
      if (rowKey) return itemRow === rowKey && (!itemNode || itemNode === group.node);
      return !itemRow && (!itemNode || itemNode === group.node);
    }) ?? (rowKey && group.rows.length > 1
      ? saved.find(item => typeof item.row === 'string' && item.row === rowKey)
      : undefined);
    const name = match && typeof match.name === 'string' && match.name.trim()
      ? match.name.trim()
      : row.name;
    const strength = match && typeof match.strength === 'number' && Number.isFinite(match.strength)
      ? match.strength
      : row.strength;
    const enabled = match && typeof match.enabled === 'boolean'
      ? match.enabled
      : row.on;
    return {
      node: group.node,
      ...(rowKey ? { row: rowKey } : {}),
      name,
      strength,
      enabled,
    };
  }));
}

function loraGroupsForForm(spec: WorkflowSpec): WorkflowLoraGroupField[] {
  return (spec.loras ?? [])
    .filter(group => group.rows.length > 0)
    .map(group => ({
      node: group.node,
      ...(group.title ? { title: group.title } : {}),
      rows: group.rows.map(row => ({
        ...(row.key ? { row: row.key } : {}),
        name: row.name,
        strength: row.strength,
        enabled: row.on,
      })),
    }));
}

/**
 * 从网关转换后的 WorkflowSpec 生成机器可读的结构化输入表单。
 * Agent 必须先获取本表单并按 fields 逐项填写 submissionTemplate 后提交。
 */
export function buildWorkflowInputForm(spec: WorkflowSpec): WorkflowInputForm {
  const fields: WorkflowFormField[] = [];
  const formTemplate: Record<string, unknown> = {};
  const filesTemplate: Record<string, string | string[]> = {};

  for (const input of spec.inputs) {
    if (input.hidden) continue;
    if (input.kind === 'image' || input.kind === 'video') {
      const minReq = minMediaRequired(input);
      const isList = input.type === 'file_list';
      fields.push({
        id: input.id,
        section: 'media',
        kind: input.kind,
        type: input.type ?? (isList ? 'file_list' : 'file'),
        label: input.label,
        required: minReq > 0,
        ...(minReq > 0 ? { min: minReq } : {}),
        ...(typeof input.max === 'number' ? { max: input.max } : {}),
        ...(input.description ? { description: input.description } : {}),
      });
      filesTemplate[input.id] = isList ? [] : '';
      continue;
    }

    if (input.kind === 'text') {
      fields.push({
        id: input.id,
        section: 'text',
        kind: 'text',
        type: input.type ?? 'string',
        label: input.label,
        required: input.required === true || input.primary === true,
        ...(input.primary ? { primary: true } : {}),
        ...(input.defaultValue !== undefined ? { default: input.defaultValue } : {}),
        ...(input.description ? { description: input.description } : {}),
      });
      if (input.required || input.primary) {
        formTemplate[input.id] = typeof input.defaultValue === 'string' ? input.defaultValue : '';
      } else if (input.defaultValue !== undefined) {
        formTemplate[input.id] = input.defaultValue;
      }
    }
  }

  for (const param of spec.params) {
    if (param.hidden || param.llm === false || param.bypass) continue;
    const kind = mapParamKind(param);
    fields.push({
      id: param.id,
      section: 'param',
      kind,
      type: param.type,
      label: param.label,
      required: param.required === true,
      ...(param.default !== undefined ? { default: param.default } : {}),
      ...(typeof param.min === 'number' ? { min: param.min } : {}),
      ...(typeof param.max === 'number' ? { max: param.max } : {}),
      ...(typeof param.step === 'number' ? { step: param.step } : {}),
      ...(param.options?.length ? { options: param.options } : {}),
      ...(param.description ? { description: param.description } : {}),
    });
    if (param.required) {
      formTemplate[param.id] = param.default !== undefined && param.default !== '' ? param.default : null;
    } else if (param.default !== undefined) {
      formTemplate[param.id] = param.default;
    }
  }

  const requiredFieldIds = fields.filter(f => f.required).map(f => f.id);
  const outputModalities = spec.outputs.filter(o => !o.hidden).map(o => o.kind);
  const loraGroups = loraGroupsForForm(spec);
  const loraOverrides = defaultLoraOverrides(spec.loras);
  if (loraOverrides.length > 0) {
    formTemplate.lora_overrides = loraOverrides;
  }

  return {
    schemaVersion: 1,
    workflowId: spec.id,
    name: spec.name,
    ...(spec.kind ? { kind: spec.kind } : {}),
    outputModalities,
    fields,
    requiredFieldIds,
    ...(loraGroups.length > 0 ? { loraGroups } : {}),
    submissionTemplate: {
      workflowId: spec.id,
      formValues: formTemplate,
      ...(Object.keys(filesTemplate).length > 0 ? { files: filesTemplate } : {}),
    },
  };
}

/**
 * 归一化新旧两种提交格式（formValues/files 优先，兼容 prompt/params/inputs/images/videos）。
 */
export function normalizeFormSubmission(
  spec: WorkflowSpec,
  raw: RawFormSubmission,
): NormalizedFormSubmission {
  const formValues: Record<string, unknown> = {};
  if (raw.inputs && typeof raw.inputs === 'object') Object.assign(formValues, raw.inputs);
  if (raw.params && typeof raw.params === 'object') Object.assign(formValues, raw.params);
  if (typeof raw.prompt === 'string') {
    const primary = spec.inputs.find(i => !i.hidden && i.kind === 'text' && i.primary)
      ?? spec.inputs.find(i => !i.hidden && i.kind === 'text' && i.id === 'prompt');
    const primaryId = primary?.id ?? 'prompt';
    if (formValues[primaryId] === undefined) formValues[primaryId] = raw.prompt;
  }
  if (raw.formValues && typeof raw.formValues === 'object') {
    Object.assign(formValues, raw.formValues);
  }

  const topLora = raw.lora_overrides !== undefined ? raw.lora_overrides : raw.loraOverrides;
  const loraRaw = topLora !== undefined
    ? topLora
    : formValues.lora_overrides !== undefined
      ? formValues.lora_overrides
      : formValues.loraOverrides;
  delete formValues.loraOverrides;
  if (loraRaw !== undefined) {
    formValues.lora_overrides = loraRaw;
  } else {
    delete formValues.lora_overrides;
  }

  const files: Record<string, string[]> = {};
  if (raw.files && typeof raw.files === 'object') {
    for (const [key, val] of Object.entries(raw.files)) {
      const list = toStringList(val);
      if (list.length > 0) files[key] = list;
    }
  }

  const rawImages = Array.isArray(raw.images) ? toStringList(raw.images) : [];
  const rawVideos = Array.isArray(raw.videos) ? toStringList(raw.videos) : [];

  const textInputs = spec.inputs.filter(i => !i.hidden && i.kind === 'text');
  const mediaInputs = spec.inputs.filter(i => !i.hidden && (i.kind === 'image' || i.kind === 'video'));
  const mediaIds = new Set(mediaInputs.map(i => i.id));
  const paramIds = new Set(
    spec.params.filter(p => !p.hidden && p.llm !== false && !p.bypass).map(p => p.id),
  );

  // 支持把媒体槽位值直接写在 formValues 里（例如 formValues.image0 = "chat-1.png"）
  for (const media of mediaInputs) {
    if (!files[media.id] && formValues[media.id] !== undefined) {
      const list = toStringList(formValues[media.id]);
      if (list.length > 0) files[media.id] = list;
    }
  }

  const inputValues: Record<string, unknown> = {};
  const params: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(formValues)) {
    if (mediaIds.has(key)) continue;
    if (key === 'lora_overrides') {
      params.lora_overrides = value;
      continue;
    }
    const matchedText = textInputs.find(i => i.id === key);
    if (matchedText) {
      inputValues[key] = value;
      if (!matchedText.primary && key !== 'prompt') {
        params[key] = value;
      }
    } else if (paramIds.has(key)) {
      params[key] = value;
    } else {
      params[key] = value;
    }
  }

  const primaryPrompt = textInputs.find(i => i.primary) ?? textInputs.find(i => i.id === 'prompt');
  const promptVal = primaryPrompt ? formValues[primaryPrompt.id] : formValues.prompt;
  const prompt = typeof promptVal === 'string'
    ? promptVal
    : typeof raw.prompt === 'string'
      ? raw.prompt
      : '';

  // 合并 files 槽位与顶层 images/videos 列表供下游 TaskQueue 使用
  const imagesFromFiles = mediaInputs
    .filter(i => i.kind === 'image')
    .flatMap(i => files[i.id] ?? []);
  const videosFromFiles = mediaInputs
    .filter(i => i.kind === 'video')
    .flatMap(i => files[i.id] ?? []);

  const images = rawImages.length > 0 ? rawImages : imagesFromFiles;
  const videos = rawVideos.length > 0 ? rawVideos : videosFromFiles;

  // 若只传了顶层 images/videos 未填 files，按顺序自动映射进槽位以供统一校验
  const allocate = (kind: 'image' | 'video', items: string[]) => {
    let cursor = 0;
    const slots = mediaInputs.filter(i => i.kind === kind);
    for (const slot of slots) {
      if (files[slot.id]?.length) continue;
      if (slot.type === 'file_list') {
        const rest = items.slice(cursor);
        if (rest.length > 0) {
          files[slot.id] = rest;
          cursor = items.length;
        }
      } else if (cursor < items.length) {
        files[slot.id] = [items[cursor]!];
        cursor += 1;
      }
    }
  };
  allocate('image', images);
  allocate('video', videos);

  return {
    formValues,
    prompt,
    inputValues,
    params,
    images,
    videos,
    files,
  };
}

export type WorkflowFormValidationResult =
  | { ok: true; form: WorkflowInputForm; data: NormalizedFormSubmission }
  | { ok: false; form: WorkflowInputForm; errors: WorkflowFormValidationError[] };

/**
 * 通用结构化表单校验：严格按照网关导出的字段定义校验必填、类型、范围、枚举与媒体数量。
 */
export function validateWorkflowForm(
  spec: WorkflowSpec,
  normalized: NormalizedFormSubmission,
): WorkflowFormValidationResult {
  const form = buildWorkflowInputForm(spec);
  const errors: WorkflowFormValidationError[] = [];

  const hasImageSlot = form.fields.some(f => f.section === 'media' && f.kind === 'image');
  const hasVideoSlot = form.fields.some(f => f.section === 'media' && f.kind === 'video');
  if (!hasImageSlot && normalized.images.length > 0) {
    errors.push({
      fieldId: 'images',
      section: 'media',
      code: 'UNSUPPORTED_MEDIA',
      message: `模型 ${spec.id} 不接受参考图输入`,
    });
  }
  if (!hasVideoSlot && normalized.videos.length > 0) {
    errors.push({
      fieldId: 'videos',
      section: 'media',
      code: 'UNSUPPORTED_MEDIA',
      message: `模型 ${spec.id} 不接受参考视频输入`,
    });
  }

  const loraRaw = normalized.formValues.lora_overrides;
  if (loraRaw !== undefined && loraRaw !== null) {
    const groups = spec.loras ?? [];
    if (!Array.isArray(loraRaw)) {
      errors.push({
        fieldId: 'lora_overrides',
        section: 'lora',
        code: 'INVALID_LORA',
        message: '参数「LoRA」($lora_overrides) 必须是数组，每项形如 { node, row?, strength?, enabled? }',
        expected: 'array',
      });
    } else if (groups.length === 0 && loraRaw.length > 0) {
      errors.push({
        fieldId: 'lora_overrides',
        section: 'lora',
        code: 'INVALID_LORA',
        message: `模型 ${spec.id} 没有暴露可覆盖的 LoRA 加载器`,
        expected: '[]',
      });
    } else {
      loraRaw.forEach((item, index) => {
        const fieldId = `lora_overrides[${index}]`;
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}] 必须是对象`,
            expected: '{ node, row?, name?, strength?, enabled? }',
          });
          return;
        }
        const ov = item as Record<string, unknown>;
        const node = typeof ov.node === 'string' ? ov.node.trim() : '';
        if (!node) {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}].node 必须是非空字符串（加载器节点 id）`,
            expected: 'string',
          });
          return;
        }
        const group = groups.find(g => g.node === node);
        if (!group) {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}].node="${node}" 不是本模型暴露的 LoRA 加载器`,
            expected: groups.map(g => g.node).join(' | '),
          });
          return;
        }
        const hasRow = typeof ov.row === 'string' && ov.row.trim() !== '';
        const singleRow = group.rows.length === 1 && (!group.rows[0]?.key || group.rows[0]?.key === '');
        if (!hasRow && !singleRow) {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}] 缺少 row（加载器 ${node} 为多行加载器）`,
            expected: group.rows.map(r => r.key).join(' | '),
          });
          return;
        }
        if (hasRow && singleRow) {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}] 对应的加载器 ${node} 是单行加载器，不能指定 row`,
            expected: 'omit row',
          });
          return;
        }
        if (hasRow && !group.rows.some(r => r.key === String(ov.row).trim())) {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}].row="${String(ov.row)}" 在加载器 ${node} 中不存在`,
            expected: group.rows.map(r => r.key).join(' | '),
          });
          return;
        }
        if (ov.name !== undefined && typeof ov.name !== 'string') {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}].name 必须是字符串`,
            expected: 'string',
          });
        }
        if (ov.strength !== undefined && (typeof ov.strength !== 'number' || !Number.isFinite(ov.strength))) {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}].strength 必须是有限数字`,
            expected: 'number',
          });
        }
        if (ov.enabled !== undefined && typeof ov.enabled !== 'boolean') {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}].enabled 必须是布尔值`,
            expected: 'boolean',
          });
        }
        if (ov.add !== undefined && typeof ov.add !== 'boolean') {
          errors.push({
            fieldId,
            section: 'lora',
            code: 'INVALID_LORA',
            message: `lora_overrides[${index}].add 必须是布尔值`,
            expected: 'boolean',
          });
        }
      });
    }
  }

  for (const field of form.fields) {
    if (field.section === 'media') {
      const providedList = normalized.files[field.id] ?? [];
      const minReq = typeof field.min === 'number' ? field.min : (field.required ? 1 : 0);
      const maxCap = field.type === 'file_list' ? field.max : 1;
      if (providedList.length < minReq) {
        errors.push({
          fieldId: field.id,
          section: 'media',
          code: 'MEDIA_COUNT_LOW',
          message: `媒体槽位「${field.label}」(${field.id}) 至少需要 ${minReq} 项，当前 ${providedList.length} 项`,
          expected: `${field.kind} >= ${minReq}`,
        });
      }
      if (typeof maxCap === 'number' && maxCap > 0 && providedList.length > maxCap) {
        errors.push({
          fieldId: field.id,
          section: 'media',
          code: 'MEDIA_COUNT_HIGH',
          message: `媒体槽位「${field.label}」(${field.id}) 最多允许 ${maxCap} 项，当前 ${providedList.length} 项`,
          expected: `${field.kind} <= ${maxCap}`,
        });
      }
      continue;
    }

    const value = normalized.formValues[field.id];
    const isEmpty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

    if (field.section === 'text') {
      if (field.required && isEmpty) {
        errors.push({
          fieldId: field.id,
          section: 'text',
          code: 'MISSING_REQUIRED',
          message: `必填文本字段「${field.label}」(${field.id}) 缺失或为空`,
          expected: 'non-empty string',
        });
      } else if (!isEmpty && typeof value !== 'string') {
        errors.push({
          fieldId: field.id,
          section: 'text',
          code: 'INVALID_TYPE',
          message: `文本字段「${field.label}」(${field.id}) 必须是字符串`,
          expected: 'string',
        });
      }
      continue;
    }

    // section === 'param'
    if (isEmpty) {
      if (field.required) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'MISSING_REQUIRED',
          message: `必填参数「${field.label}」(${field.id}) 未填写`,
          expected: field.options?.length ? `one of: ${field.options.join(' | ')}` : field.kind,
        });
      }
      continue;
    }

    if (field.kind === 'integer' || field.kind === 'seed') {
      const n = Number(value);
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'INVALID_TYPE',
          message: `参数「${field.label}」(${field.id}) 必须是整数`,
          expected: 'integer',
        });
        continue;
      }
      if (typeof field.min === 'number' && n < field.min) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'OUT_OF_RANGE',
          message: `参数「${field.label}」(${field.id})=${n} 小于最小值 ${field.min}`,
          expected: `>= ${field.min}`,
        });
      }
      if (typeof field.max === 'number' && n > field.max) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'OUT_OF_RANGE',
          message: `参数「${field.label}」(${field.id})=${n} 大于最大值 ${field.max}`,
          expected: `<= ${field.max}`,
        });
      }
    } else if (field.kind === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n)) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'INVALID_TYPE',
          message: `参数「${field.label}」(${field.id}) 必须是数值`,
          expected: 'number',
        });
        continue;
      }
      if (typeof field.min === 'number' && n < field.min) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'OUT_OF_RANGE',
          message: `参数「${field.label}」(${field.id})=${n} 小于最小值 ${field.min}`,
          expected: `>= ${field.min}`,
        });
      }
      if (typeof field.max === 'number' && n > field.max) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'OUT_OF_RANGE',
          message: `参数「${field.label}」(${field.id})=${n} 大于最大值 ${field.max}`,
          expected: `<= ${field.max}`,
        });
      }
    } else if (field.kind === 'boolean') {
      const validBool =
        typeof value === 'boolean' ||
        value === 'true' ||
        value === 'false' ||
        value === 0 ||
        value === 1;
      if (!validBool) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'INVALID_TYPE',
          message: `参数「${field.label}」(${field.id}) 必须是布尔值`,
          expected: 'boolean',
        });
      }
    } else if (field.kind === 'enum' && field.options?.length) {
      const str = String(value);
      if (!field.options.includes(str)) {
        errors.push({
          fieldId: field.id,
          section: 'param',
          code: 'INVALID_OPTION',
          message: `参数「${field.label}」(${field.id})="${str}" 不在允许选项中`,
          expected: field.options.join(' | '),
        });
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, form, errors };
  }
  return { ok: true, form, data: normalized };
}

/**
 * 将已提交的非主提示词表单字段格式化为紧凑文本，供 Minidream 结构化输出块展示。
 */
export function formatFormSummary(
  spec: WorkflowSpec,
  values: Record<string, unknown>,
  files?: Record<string, string[]>,
): string {
  const lines: string[] = [];
  const primaryIds = new Set(spec.inputs.filter(i => !i.hidden && i.primary).map(i => i.id));
  for (const input of spec.inputs) {
    if (input.hidden || primaryIds.has(input.id)) continue;
    if (input.kind === 'image' || input.kind === 'video') {
      const count = files?.[input.id]?.length ?? 0;
      if (count > 0) lines.push(`${input.id}: ${count} ${input.kind}(s)`);
    } else if (input.kind === 'text') {
      const v = values[input.id];
      if (typeof v === 'string' && v.trim()) {
        lines.push(`${input.id}: ${v.trim()}`);
      }
    }
  }
  for (const param of spec.params) {
    if (param.hidden || param.llm === false || param.bypass) continue;
    const v = values[param.id];
    if (v !== undefined && v !== null && v !== '') {
      lines.push(`${param.id}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
    }
  }
  if (Array.isArray(values.lora_overrides)) {
    const enabled = values.lora_overrides.filter(
      item => item && typeof item === 'object' && (item as { enabled?: unknown }).enabled !== false,
    ) as Array<{ name?: unknown; strength?: unknown }>;
    if (enabled.length > 0) {
      lines.push(`lora: ${enabled.map(item => `${String(item.name ?? '?')} (${String(item.strength ?? 1)})`).join(', ')}`);
    }
  }
  return lines.join('\n');
}
