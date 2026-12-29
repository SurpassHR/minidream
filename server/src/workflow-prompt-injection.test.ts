import { describe, expect, it } from 'vitest';
import { buildPrompt, introspectWorkflow } from './workflow.js';

describe('prompt injection for hidden auto-detected text inputs', () => {
  it('未配置 manifest 时 hidden 文本输入仍接收用户提示词', async () => {
    const json = {
      '555': {
        class_type: 'Text Multiline',
        inputs: { text: '旧模板默认提示词' },
        _meta: { title: 'Positive Prompt', promptPlaceholder: true },
      },
      '578': {
        class_type: 'SaveImage',
        inputs: { images: ['555', 0] },
      },
    };
    const oi = {
      'Text Multiline': { input: { required: { text: ['STRING', {}] } } },
      SaveImage: { input: { required: { images: ['IMAGE', {}] } } },
    };
    const detected = await introspectWorkflow(json, oi);
    expect(detected.inputs[0]).toMatchObject({ id: 'text-555', kind: 'text', primary: true });
    // 未配置 manifest 时自动识别结果全部标记 hidden
    const spec = {
      ...detected,
      inputs: detected.inputs.map(i => ({ ...i, hidden: true })),
      outputs: detected.outputs.map(o => ({ ...o, hidden: true })),
    };
    const prompt = await buildPrompt(spec, json, {
      objectInfoData: oi,
      prompt: '生成一张白底可口可乐产品图',
    });
    expect(prompt['555'].inputs.text).toBe('生成一张白底可口可乐产品图');
  });
});
