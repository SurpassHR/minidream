import { describe, expect, it } from 'vitest';
import {
  renderResponseBlocks,
  structuredGenerationResponseProtocol,
  type PluginResponseContext,
} from './workflow-response.js';

describe('structuredGenerationResponseProtocol', () => {
  const baseContext: PluginResponseContext = {
    plugin: { name: 'Moss T2I', description: '文生图' },
    input: { prompt: '雨夜书店', negative: '模糊' },
    param: { width: 1344, height: 768, seed: 20250308 },
    generation: {
      prompt: '雨夜书店',
      negativePrompt: '模糊',
      formSummary: 'width: 1344\nheight: 768',
      workflowName: 'Moss T2I',
    },
    route: {
      requestedWorkflow: 'moss-t2i',
      finalWorkflow: 'moss-t2i',
      reason: 'user selected',
    },
    result: {
      status: '已完成（产出 1 项：image）',
      count: 1,
      types: 'image',
    },
    assistant: { reply: '已提交' },
  };

  it('按模型 -> 提示词 -> 提交表单参数 -> 执行状态顺序渲染', () => {
    const protocol = structuredGenerationResponseProtocol();
    const submitBlocks = renderResponseBlocks(protocol, baseContext, 'submit');
    expect(submitBlocks.map(block => [block.id, block.order])).toEqual([
      ['generation-route', 0],
      ['generation-prompt', 1],
      ['generation-form', 2],
    ]);

    const completeBlocks = renderResponseBlocks(protocol, baseContext, 'complete');
    expect(completeBlocks.map(block => [block.id, block.order])).toEqual([
      ['generation-status', 3],
    ]);
  });
});
