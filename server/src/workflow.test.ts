import { describe, expect, it } from 'vitest';
import { toWorkflowSpec } from './workflow.js';

describe('toWorkflowSpec：网关工作流 → 前端模型契约', () => {
  it('映射参考图输入、文本输入、参数与输出', () => {
    const spec = toWorkflowSpec({
      id: 'krea2-doublerefs',
      kind: 'image',
      label: 'KREA2 I2I (Double Refs)',
      description: '双参考图',
      inputs: [
        { name: 'prompt', role: 'prompt', type: 'string', description: '正向提示词' },
        { name: 'negative', role: 'negative', type: 'string', description: '反向提示词' },
        { name: 'image', role: 'reference_image', type: 'file', media_kind: 'image', required: true },
        { name: 'image2', role: 'reference_image', type: 'file', media_kind: 'image', required: true },
        { name: 'width', role: 'width', type: 'integer' },
        { name: 'height', role: 'height', type: 'integer' },
        { name: 'seed', role: 'seed', type: 'integer' },
        { name: 'steps', type: 'integer', default: 20 },
        { name: 'sampler_name', type: 'enum', map: { euler: 'euler', ddim: 'ddim' } },
      ],
      defaults: { ratio: '2:3' },
      output_modalities: ['image'],
    });

    expect(spec.id).toBe('krea2-doublerefs');
    expect(spec.name).toBe('KREA2 I2I (Double Refs)');
    expect(spec.inputs.filter(i => i.kind === 'image').map(i => i.id)).toEqual(['image', 'image2']);
    expect(spec.inputs.find(i => i.id === 'prompt')?.primary).toBe(true);
    expect(spec.inputs.find(i => i.id === 'negative')?.kind).toBe('text');
    expect(spec.params.map(p => p.id)).toEqual(['width', 'height', 'seed', 'steps', 'sampler_name']);
    expect(spec.params.find(p => p.id === 'seed')?.type).toBe('SEED');
    expect(spec.params.find(p => p.id === 'steps')?.default).toBe(20);
    expect(spec.params.find(p => p.id === 'sampler_name')?.options).toEqual(['euler', 'ddim']);
    expect(spec.outputs.map(o => o.kind)).toEqual(['image']);
  });

  it('保留 LoRA loader 行配置，供画布节点加载', () => {
    const spec = toWorkflowSpec({
      id: 'moss-t2i',
      kind: 'image',
      label: 'Moss T2I',
      inputs: [{ name: 'prompt', role: 'prompt', type: 'string', required: true }],
      output_modalities: ['image'],
      loras: [{
        node: '1056',
        title: 'Power Lora Loader (rgthree)',
        rows: [
          { key: 'lora_2', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, on: true },
          { key: 'lora_3', name: 'MOSS/off.safetensors', strength: 1.2, on: false },
        ],
      }],
    });
    expect(spec.loras).toEqual([{
      node: '1056',
      title: 'Power Lora Loader (rgthree)',
      rows: [
        { key: 'lora_2', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, on: true },
        { key: 'lora_3', name: 'MOSS/off.safetensors', strength: 1.2, on: false },
      ],
    }]);
  });

  it('保留 file_list 媒体槽位的 min/max 约束', () => {
    const spec = toWorkflowSpec({
      id: 'mmh3-ref2v',
      kind: 'video',
      label: 'Minimax-H3 Ref2V',
      inputs: [
        { name: 'prompt', role: 'prompt', type: 'string', required: true },
        { name: 'refs', role: 'reference_image', type: 'file_list', media_kind: 'image', required: true, min: 1, max: 4 },
        { name: 'motion_video', type: 'file', media_kind: 'video', required: false },
      ],
      output_modalities: ['video'],
    });
    const refs = spec.inputs.find(i => i.id === 'refs');
    expect(refs).toMatchObject({ kind: 'image', type: 'file_list', required: true, min: 1, max: 4 });
    expect(spec.inputs.find(i => i.id === 'motion_video')).toMatchObject({ kind: 'video', required: false });
  });

  it('视频模型输出为 video', () => {
    const spec = toWorkflowSpec({
      id: 'mmh3-fl2v',
      kind: 'video',
      label: 'Minimax-H3 FL2V',
      inputs: [
        { name: 'prompt', role: 'prompt', type: 'string', required: true },
        { name: 'image0', role: 'reference_image', type: 'file', media_kind: 'image', required: true },
      ],
      output_modalities: ['video'],
    });
    expect(spec.outputs[0]?.kind).toBe('video');
    expect(spec.inputs.find(i => i.id === 'image0')?.kind).toBe('image');
  });
});
