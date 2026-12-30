import type { WorkflowInput, WorkflowLoraGroup, WorkflowLoraOverride, WorkflowOutput, WorkflowParam, WorkflowSpec } from '../../api';
import type { CanvasNode, CanvasPoint } from './canvasTypes';

export const GENERATOR_HEADER_H = 32;
export const GENERATOR_PAD_TOP = 10;
export const GENERATOR_SELECTOR_ROW_H = 28;
export const GENERATOR_BODY_GAP = 8;
export const GENERATOR_SLOT_ROW_H = 30;
export const GENERATOR_SLOT_GAP = 4;

/** Vertical offset from generator node top edge to the top of the first media input slot row */
export const GENERATOR_SLOT_START_Y =
  GENERATOR_HEADER_H + GENERATOR_PAD_TOP + GENERATOR_SELECTOR_ROW_H + GENERATOR_BODY_GAP;

/** Center-to-center pitch between consecutive media input slot rows */
export const GENERATOR_SLOT_ROW_PITCH = GENERATOR_SLOT_ROW_H + GENERATOR_SLOT_GAP;

export interface VisibleWorkflowSchema {
  isFallback: boolean;
  textInputs: WorkflowInput[];
  mediaInputs: WorkflowInput[];
  params: WorkflowParam[];
  loraGroups: WorkflowLoraGroup[];
  primaryOutput: WorkflowOutput | undefined;
}

const FALLBACK_TEXT_INPUT: WorkflowInput = {
  id: 'prompt',
  kind: 'text',
  label: 'Prompt',
  nodeId: '',
  field: 'prompt',
  classType: '',
  primary: true,
};

const FALLBACK_MEDIA_INPUT: WorkflowInput = {
  id: 'reference',
  kind: 'image',
  label: '参考图',
  nodeId: '',
  field: 'image',
  classType: '',
};

const FALLBACK_SCHEMA: VisibleWorkflowSchema = {
  isFallback: true,
  textInputs: [FALLBACK_TEXT_INPUT],
  mediaInputs: [FALLBACK_MEDIA_INPUT],
  params: [],
  loraGroups: [],
  primaryOutput: undefined,
};

const RATIO_PRESETS: Array<{ label: string; value: number }> = [
  { label: '1:1', value: 1 },
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
];

const VIDEO_WORKFLOW_RE = /\b(video|t2v|i2v|r2v|fl2v|l2v)\b|视频|video[-_]|[-_](t2v|i2v|r2v)/i;

export function isVideoWorkflow(spec?: WorkflowSpec): boolean {
  if (!spec) return false;
  if (spec.outputs.some(output => output.kind === 'video')) return true;
  const text = `${spec.id} ${spec.name} ${spec.description ?? ''}`;
  return VIDEO_WORKFLOW_RE.test(text);
}

export function extractWorkflowSchema(spec?: WorkflowSpec): VisibleWorkflowSchema {
  if (!spec) return FALLBACK_SCHEMA;

  const textInputs = spec.inputs
    .filter(input => !input.hidden && input.kind === 'text')
    .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));

  const mediaInputs = spec.inputs.filter(
    input => !input.hidden && (input.kind === 'image' || input.kind === 'video'),
  );

  const params = spec.params.filter(
    param => !param.hidden && param.llm !== false && !param.bypass,
  );

  const visibleOutputs = spec.outputs.filter(output => !output.hidden);
  const primaryOutput =
    visibleOutputs.find(output => output.kind === 'image' || output.kind === 'video') ??
    visibleOutputs[0];

  return {
    isFallback: false,
    textInputs,
    mediaInputs,
    params,
    loraGroups: spec.loras ?? [],
    primaryOutput,
  };
}

export function defaultLoraOverrides(groups: WorkflowLoraGroup[]): WorkflowLoraOverride[] {
  const overrides: WorkflowLoraOverride[] = [];
  for (const group of groups) {
    for (const row of group.rows) {
      overrides.push({
        node: group.node,
        row: row.key,
        name: row.name,
        strength: row.strength,
        enabled: row.on,
      });
    }
  }
  return overrides;
}

export function resolveLoraOverrides(
  groups: WorkflowLoraGroup[],
  value: unknown,
): WorkflowLoraOverride[] {
  if (!groups.length) return [];
  if (Array.isArray(value)) {
    const saved = value.filter((item): item is WorkflowLoraOverride =>
      Boolean(item && typeof item === 'object' && typeof (item as { node?: unknown }).node === 'string' && typeof (item as { row?: unknown }).row === 'string'),
    );
    return groups.flatMap(group =>
      group.rows.map(row => {
        const prev = saved.find(item => item.row === row.key && item.node === group.node)
          ?? saved.find(item => item.row === row.key);
        return {
          node: group.node,
          row: row.key,
          name: row.name,
          strength: typeof prev?.strength === 'number' ? prev.strength : row.strength,
          enabled: typeof prev?.enabled === 'boolean' ? prev.enabled : row.on,
        };
      }),
    );
  }
  return defaultLoraOverrides(groups);
}

export function defaultParamValues(
  params: WorkflowParam[],
  loraGroups: WorkflowLoraGroup[] = [],
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const param of params) {
    if (param.default !== undefined) {
      values[param.id] = param.default;
    }
  }
  if (loraGroups.length > 0) {
    values.lora_overrides = defaultLoraOverrides(loraGroups);
  }
  return values;
}

export function resolveEffectiveParams(
  params: WorkflowParam[],
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const param of params) {
    if (overrides[param.id] !== undefined) {
      result[param.id] = overrides[param.id];
    } else if (param.default !== undefined) {
      result[param.id] = param.default;
    }
  }
  return result;
}

export function inferRatioFromParams(
  params: Record<string, unknown>,
  fallbackRatio: string,
): string {
  for (const [key, value] of Object.entries(params)) {
    const k = key.toLowerCase();
    if ((k.includes('ratio') || k.includes('aspect')) && typeof value === 'string') {
      const match = value.match(/(\d+)\s*[:xX/]\s*(\d+)/);
      if (match) {
        const w = Number(match[1]);
        const h = Number(match[2]);
        if (w > 0 && h > 0) return nearestPresetRatio(w / h);
      }
    }
  }

  let width: number | null = null;
  let height: number | null = null;
  for (const [key, value] of Object.entries(params)) {
    const k = key.toLowerCase();
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num) || num <= 0) continue;
    if (width === null && (k === 'width' || k.endsWith('_width') || k === 'w')) width = num;
    if (height === null && (k === 'height' || k.endsWith('_height') || k === 'h')) height = num;
  }

  if (width && height) {
    return nearestPresetRatio(width / height);
  }
  return fallbackRatio || '16:9';
}

function nearestPresetRatio(ratio: number): string {
  let best = RATIO_PRESETS[0]!;
  let minDiff = Infinity;
  for (const preset of RATIO_PRESETS) {
    const diff = Math.abs(Math.log(ratio / preset.value));
    if (diff < minDiff) {
      minDiff = diff;
      best = preset;
    }
  }
  return best.label;
}

export function matchesMediaSlotId(slotId: string | undefined, inputId: string, inputType?: string): boolean {
  if (!slotId) return false;
  if (slotId === inputId) return true;
  if (inputType !== 'file_list') return false;
  return slotId.startsWith(`${inputId}_`)
    || slotId.startsWith(`${inputId}-`)
    || slotId.startsWith(`${inputId}[`)
    || slotId.startsWith(`${inputId}.`);
}

export function inputSlotPortPosition(node: CanvasNode, slotIndex: number): CanvasPoint {
  const safeIndex = Math.max(0, slotIndex);
  return {
    x: node.x,
    y: node.y + GENERATOR_SLOT_START_Y + safeIndex * GENERATOR_SLOT_ROW_PITCH + GENERATOR_SLOT_ROW_H / 2,
  };
}
