import { describe, expect, it } from 'vitest';
import {
  buildWorkflowInputForm,
  formatFormSummary,
  normalizeFormSubmission,
  resolveLoraOverrides,
  validateWorkflowForm,
} from './workflow-form.js';
import type { WorkflowSpec } from './workflow.js';

const mossSpec: WorkflowSpec = {
  id: 'moss-t2i',
  name: 'Moss T2I',
  kind: 'image',
  inputs: [
    { id: 'prompt', kind: 'text', type: 'string', label: '提示词', nodeId: '', field: 'prompt', classType: '', required: true, primary: true },
    { id: 'negative', kind: 'text', type: 'string', label: '反向提示词', nodeId: '', field: 'negative', classType: '', required: true },
  ],
  params: [
    { id: 'width', label: '宽度', nodeId: '', field: 'width', type: 'INT', default: 1024, required: true, min: 256, max: 2048 },
    { id: 'steps', label: '步数', nodeId: '', field: 'steps', type: 'INT', default: 20, min: 1, max: 60 },
    { id: 'ratio', label: '比例', nodeId: '', field: 'ratio', type: 'combo', default: '16:9', required: true, options: ['16:9', '1:1'] },
  ],
  outputs: [{ id: 'image', kind: 'image', label: '图片', nodeId: '', classType: '' }],
  loras: [{
    node: '1606',
    title: 'Power Lora Loader (rgthree)',
    rows: [
      { key: 'lora_1', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, on: true },
      { key: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.8, on: false },
    ],
  }],
};

const ref2vSpec: WorkflowSpec = {
  id: 'mmh3-ref2v',
  name: 'Minimax-H3 Ref2V',
  kind: 'video',
  inputs: [
    { id: 'prompt', kind: 'text', type: 'string', label: '提示词', nodeId: '', field: 'prompt', classType: '', required: true, primary: true },
    { id: 'images', kind: 'image', type: 'file_list', label: '参考图列表', nodeId: '', field: 'images', classType: '', required: true, min: 1, max: 3 },
  ],
  params: [],
  outputs: [{ id: 'video', kind: 'video', label: '视频', nodeId: '', classType: '' }],
};

describe('workflow-form', () => {
  it('builds structured form with requiredFieldIds and submissionTemplate', () => {
    const form = buildWorkflowInputForm(mossSpec);
    expect(form.schemaVersion).toBe(1);
    expect(form.workflowId).toBe('moss-t2i');
    expect(form.requiredFieldIds).toEqual(['prompt', 'negative', 'width', 'ratio']);
    expect(form.submissionTemplate.formValues).toMatchObject({
      prompt: '',
      negative: '',
      width: 1024,
      ratio: '16:9',
      steps: 20,
    });
    expect(form.submissionTemplate.files).toBeUndefined();

    const refForm = buildWorkflowInputForm(ref2vSpec);
    expect(refForm.submissionTemplate.files).toEqual({ images: [] });
  });

  it('rejects missing required fields, out-of-range values, invalid enum, and unsupported media', () => {
    const norm = normalizeFormSubmission(mossSpec, {
      formValues: { prompt: 'hello', width: 4096, ratio: '99:1' },
      images: ['unwanted.png'],
    });
    const res = validateWorkflowForm(mossSpec, norm);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const codes = res.errors.map(e => `${e.fieldId}:${e.code}`);
    expect(codes).toContain('negative:MISSING_REQUIRED');
    expect(codes).toContain('width:OUT_OF_RANGE');
    expect(codes).toContain('ratio:INVALID_OPTION');
    expect(codes).toContain('images:UNSUPPORTED_MEDIA');
  });

  it('enforces file_list min/max bounds and passes valid submission', () => {
    const tooFew = validateWorkflowForm(ref2vSpec, normalizeFormSubmission(ref2vSpec, { formValues: { prompt: 'go' } }));
    expect(tooFew.ok).toBe(false);
    if (!tooFew.ok) {
      expect(tooFew.errors[0]?.code).toBe('MEDIA_COUNT_LOW');
    }

    const tooMany = validateWorkflowForm(
      ref2vSpec,
      normalizeFormSubmission(ref2vSpec, { formValues: { prompt: 'go' }, files: { images: ['a.png', 'b.png', 'c.png', 'd.png'] } }),
    );
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.errors[0]?.code).toBe('MEDIA_COUNT_HIGH');
    }

    const valid = validateWorkflowForm(
      ref2vSpec,
      normalizeFormSubmission(ref2vSpec, { formValues: { prompt: 'go' }, files: { images: ['a.png', 'b.png'] } }),
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.images).toEqual(['a.png', 'b.png']);
      expect(formatFormSummary(ref2vSpec, valid.data.formValues, valid.data.files)).toContain('images: 2 image(s)');
    }
  });

  it('exposes loraGroups and validates/submits lora_overrides', () => {
    const form = buildWorkflowInputForm(mossSpec);
    expect(form.loraGroups).toEqual([{
      node: '1606',
      title: 'Power Lora Loader (rgthree)',
      rows: [
        { row: 'lora_1', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, enabled: true },
        { row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.8, enabled: false },
      ],
    }]);
    expect(form.submissionTemplate.formValues.lora_overrides).toEqual([
      { node: '1606', row: 'lora_1', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, enabled: true },
      { node: '1606', row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.8, enabled: false },
    ]);

    const valid = validateWorkflowForm(mossSpec, normalizeFormSubmission(mossSpec, {
      formValues: {
        prompt: 'a cat',
        negative: 'blurry',
        width: 1024,
        ratio: '16:9',
        lora_overrides: [{ node: '1606', row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.5, enabled: true }],
      },
    }));
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.params.lora_overrides).toEqual([
        { node: '1606', row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.5, enabled: true },
      ]);
      expect(formatFormSummary(mossSpec, valid.data.formValues)).toContain('MOSS/off.safetensors (0.5)');
    }

    const invalid = validateWorkflowForm(mossSpec, normalizeFormSubmission(mossSpec, {
      formValues: {
        prompt: 'a cat',
        negative: 'blurry',
        width: 1024,
        ratio: '16:9',
        lora_overrides: [
          { node: '9999', row: 'lora_1', strength: 0.5 },
          { node: '1606', row: 'missing', strength: 0.5 },
          { node: '1606', row: 'lora_1', strength: 'high', enabled: 'yes' },
        ],
      },
    }));
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.every(e => e.code === 'INVALID_LORA')).toBe(true);
      expect(invalid.errors.map(e => e.fieldId)).toEqual([
        'lora_overrides[0]',
        'lora_overrides[1]',
        'lora_overrides[2]',
        'lora_overrides[2]',
      ]);
    }

    const unsupported = validateWorkflowForm(ref2vSpec, normalizeFormSubmission(ref2vSpec, {
      formValues: { prompt: 'go' },
      files: { images: ['a.png'] },
      lora_overrides: [{ node: '1606', row: 'lora_1', enabled: false }],
    }));
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) expect(unsupported.errors[0]?.code).toBe('INVALID_LORA');
  });

  it('resolves partial lora overrides against gateway presets', () => {
    const resolved = resolveLoraOverrides(mossSpec.loras, [
      { node: 'old-node', row: 'lora_2', strength: 0.5, enabled: true },
      { node: '1606', row: 'unknown', strength: 9, enabled: true },
    ]);
    expect(resolved).toEqual([
      { node: '1606', row: 'lora_1', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, enabled: true },
      { node: '1606', row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.5, enabled: true },
    ]);

    const resolvedDefault = resolveLoraOverrides(mossSpec.loras, undefined);
    expect(resolvedDefault).toHaveLength(2);
    expect(resolvedDefault[0]?.enabled).toBe(true);
    expect(resolvedDefault[1]?.enabled).toBe(false);

    const single = resolveLoraOverrides([{
      node: '88',
      rows: [{ key: '', name: 'single.safetensors', strength: 1, on: true }],
    }], [{ node: '88', strength: 0.4 }]);
    expect(single).toEqual([
      { node: '88', name: 'single.safetensors', strength: 0.4, enabled: true },
    ]);
  });
});
