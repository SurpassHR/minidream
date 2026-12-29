import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({
  spawn: spawnMock,
}));

import {
  buildAgentInput,
  generateConversationTitle,
  handlePiJsonEvent,
  normalizePiToolName,
  parsePiModelList,
  toolCallFingerprint,
  runAgentStream,
  runPluginSkillChat,
  runPluginSkillCreator,
  sanitizePluginSkillToSpec,
  sanitizeTitle,
  type AgentStreamEvent,
} from './bridge.js';

interface FakeChild {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  exitCode: number | null;
  kill: ReturnType<typeof vi.fn>;
  on: (event: string, listener: (...args: any[]) => void) => FakeChild;
  once: (event: string, listener: (...args: any[]) => void) => FakeChild;
  emit: (event: string, ...args: any[]) => boolean;
}

function createFakeChild(): FakeChild {
  const events = new EventEmitter();
  const child = {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    kill: vi.fn((signal: string) => {
      child.exitCode = signal === 'SIGKILL' ? 137 : 143;
      queueMicrotask(() => events.emit('close', child.exitCode));
      return true;
    }),
    on(event: string, listener: (...args: any[]) => void) {
      events.on(event, listener);
      return child;
    },
    once(event: string, listener: (...args: any[]) => void) {
      events.once(event, listener);
      return child;
    },
    emit: (event: string, ...args: any[]) => events.emit(event, ...args),
  } as FakeChild;
  return child;
}

describe('Agent Bridge', () => {
  beforeEach(() => spawnMock.mockReset());
  afterEach(() => vi.restoreAllMocks());

  it('buildAgentInput 组装提示词与多模态参考图', () => {
    const input = buildAgentInput({
      message: '生成一只发光的赛博朋克鹿',
      images: ['/uploads/ref1.png', 'https://example.com/ref2.jpg'],
      context: '当前处于科幻故事第一幕',
    });

    expect(input).toContain('【上下文信息】\n当前处于科幻故事第一幕');
    expect(input).toContain('[image1]: /uploads/ref1.png');
    expect(input).toContain('[image2]: https://example.com/ref2.jpg');
    expect(input).toContain('【用户指令】\n生成一只发光的赛博朋克鹿');
  });

  it('解析完整 message 事件中的 thinking 与 text 内容', () => {
    const events: AgentStreamEvent[] = [];
    handlePiJsonEvent({
      type: 'message',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先分析用户需求。' },
          { type: 'text', text: '这是最终回复。' },
        ],
      },
    }, event => events.push(event));

    expect(events).toEqual([
      { type: 'thinking', delta: '先分析用户需求。' },
      { type: 'text', delta: '这是最终回复。' },
    ]);
  });

  it('generateConversationTitle 用轻量无工具参数调用 Pi，并返回清洗后的标题', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);
    const promise = generateConversationTitle('用 Krea2 生成一只可爱的小猫在花园里玩耍', {
      model: 'deepseek/deepseek-v4-flash',
    });
    const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
    expect(spawnArgs).toEqual(expect.arrayContaining(['--print', '--no-tools', '--no-session', '--thinking', 'off']));
    expect(spawnArgs).toEqual(expect.arrayContaining(['--model', 'deepseek/deepseek-v4-flash']));
    expect(spawnArgs).toEqual(expect.arrayContaining(['--append-system-prompt', expect.any(String)]));
    expect(spawnArgs).toContain('--no-skills');

    // 模拟 pi 输出：一行状态日志 + 一行标题
    child.stdout.write('[auto-name] API 503 (...)\n');
    child.stdout.write('可爱小猫图片\n');
    child.kill('SIGKILL');
    await expect(promise).resolves.toBe('可爱小猫图片');
  });

  it('generateConversationTitle 无有效输出时重试后返回 null', async () => {
    spawnMock.mockImplementation(() => createFakeChild());
    const promise = generateConversationTitle('hi', { timeoutMs: 30 });
    await expect(promise).resolves.toBeNull();
    // 自动重试了一次
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it('sanitizeTitle 清理引号、结束符 token 与标点', () => {
    expect(sanitizeTitle('\n"可爱的小猫图片。"\n')).toBe('可爱的小猫图片');
    expect(sanitizeTitle('</s>可爱小猫图片')).toBe('可爱小猫图片');
    expect(sanitizeTitle('<|endoftext|>Krea2 小猫图')).toBe('Krea2 小猫图');
  });

  it('sanitizeTitle 对散文/对话输出判定无效返回空串', () => {
    expect(sanitizeTitle('这个平台主要提供以下功能，让我详细介绍一下这里面的核心能力')).toBe('');
    expect(sanitizeTitle('需要我详细介绍某个具体功能吗？')).toBe('');
    expect(sanitizeTitle('[auto-name] API 503 (...)\n重试中')).toBe('');
  });

  it('解析 pi 模型列表并标记 thinking 和 image 能力', () => {
    expect(parsePiModelList([
      'provider model context max-out thinking images',
      'anthropic claude-sonnet-4 200k 8k yes yes',
      'openai gpt-4o 128k 4k no yes',
    ].join('\n'))).toEqual([
      { id: 'anthropic/claude-sonnet-4', provider: 'anthropic', thinking: true, images: true },
      { id: 'openai/gpt-4o', provider: 'openai', thinking: false, images: true },
    ]);
  });

  it('buildAgentInput 保留会话素材 imageN 命名作为标签', () => {
    const input = buildAgentInput({
      message: '用 @image2 做图生图',
      images: [
        { name: 'image1', dataUrl: 'data:image/png;base64,AAA' },
        { name: 'image2', dataUrl: 'data:image/png;base64,BBB' },
      ],
    });

    expect(input).toContain('[image1]: image1');
    expect(input).toContain('[image2]: image2');
    expect(input).toContain('【用户指令】\n用 @image2 做图生图');
  });

  it('buildAgentInput 展示已上传文件名并保留 @imageN 标签', () => {
    const input = buildAgentInput({
      message: '放大 @image1',
      images: [{ name: 'image1', filename: 'chat-1750000000000-0.png' }],
    });

    expect(input).toContain('[image1]: chat-1750000000000-0.png');
    expect(input).toContain('【用户指令】\n放大 @image1');
  });

  it('buildAgentInput 在无上下文和图片时直接输出指令', () => {
    const input = buildAgentInput({
      message: '测试指令',
    });
    expect(input).toBe('【用户指令】\n测试指令');
  });

  it('buildAgentInput 不再拼接虚构对话历史（改由 Pi 扩展注入）', () => {
    const input = buildAgentInput({
      message: '画一只猫',
    });

    expect(input).toBe('【用户指令】\n画一只猫');
    expect(input).not.toContain('【对话历史】');
  });

  it('message_start 不生成用户可见占位状态，并转发 message_end 错误', () => {
    const events: AgentStreamEvent[] = [];

    handlePiJsonEvent({
      type: 'message_start',
      message: { role: 'assistant' },
    }, event => events.push(event));
    handlePiJsonEvent({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: '模型认证失败',
      },
    }, event => events.push(event));

    expect(events).toEqual([
      { type: 'error', error: '模型认证失败' },
    ]);
  });

  it('generation.submit 工具调用保留完整 prompt 参数', () => {
    const events: AgentStreamEvent[] = [];
    handlePiJsonEvent({
      type: 'tool_execution_start',
      toolCallId: 'call-1',
      toolName: 'generation.submit',
      args: {
        workflowId: 'image_seedvr2_upscale',
        prompt: 'Enhance the input image while preserving the original details.',
      },
    }, event => events.push(event));

    expect(events).toEqual([
      {
        type: 'tool_call',
        tool: {
          id: 'call-1',
          name: 'generation.submit',
          args: {
            workflowId: 'image_seedvr2_upscale',
            prompt: 'Enhance the input image while preserving the original details.',
          },
        },
      },
    ]);
  });

  it('Pi 的 mcp 包装事件会展开为 generation.submit 并保留 prompt', () => {
    const events: AgentStreamEvent[] = [];
    handlePiJsonEvent({
      type: 'tool_execution_start',
      toolCallId: 'call-mcp-1',
      toolName: 'mcp',
      args: {
        tool: 'director_generation_submit',
        args: {
          workflowId: 'image_krea2_turbo_t2i',
          prompt: 'A cinematic image generation prompt.',
        },
      },
    }, event => events.push(event));

    expect(events[0]).toEqual(expect.objectContaining({
      type: 'tool_call',
      tool: expect.objectContaining({
        name: 'generation.submit',
        args: {
          workflowId: 'image_krea2_turbo_t2i',
          prompt: 'A cinematic image generation prompt.',
        },
      }),
    }));
  });

  it('generation.submit 工具调用兼容 JSON 字符串参数和命名空间名称', () => {
    const events: AgentStreamEvent[] = [];
    handlePiJsonEvent({
      type: 'tool_execution_start',
      toolCallId: 'call-2',
      toolName: 'director.generation.submit',
      arguments: JSON.stringify({
        workflowId: 'image_seedvr2_upscale',
        prompt: 'Upscale the referenced image.',
      }),
    }, event => events.push(event));

    expect(events[0]).toEqual(expect.objectContaining({
      type: 'tool_call',
      tool: expect.objectContaining({
        name: 'director.generation.submit',
        args: {
          workflowId: 'image_seedvr2_upscale',
          prompt: 'Upscale the referenced image.',
        },
      }),
    }));
  });

  it('相同调用 ID 或相同规范化业务参数生成相同指纹，便于过滤 Pi 重复事件', () => {
    expect(toolCallFingerprint({
      id: 'call-1',
      name: 'generation.submit',
      args: { workflowId: 'image_krea2_turbo_t2i', prompt: '同一提示词' },
    })).toBe('id:call-1');
    expect(toolCallFingerprint({
      name: 'generation.submit',
      args: { workflowId: 'image_krea2_turbo_t2i', prompt: '同一提示词' },
    })).toBe(toolCallFingerprint({
      name: 'generation.submit',
      args: { prompt: '同一提示词', workflowId: 'image_krea2_turbo_t2i' },
    }));
  });

  it('使用 v1 的 JSON 增量模式并在 agent_end 后立即终止 Pi', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);
    const events: AgentStreamEvent[] = [];

    const resultPromise = runAgentStream('用户消息', {
      onEvent: event => events.push(event),
      idleTimeoutMs: 1000,
    });
    child.stdout.write(JSON.stringify({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: '首字' },
    }) + '\n');
    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');

    const result = await resultPromise;
    expect(spawnMock).toHaveBeenCalledWith('pi', expect.arrayContaining(['--mode', 'json']), expect.any(Object));
    const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
    expect(spawnArgs).not.toContain('--print');
    expect(spawnArgs).toEqual(expect.arrayContaining(['--thinking', 'minimal']));
    expect(spawnArgs).toContain('--no-skills');
    expect(spawnArgs).toContain('--no-context-files');
    const skillIndex = spawnArgs.indexOf('--skill');
    const skillPath = spawnArgs[skillIndex + 1];
    expect(skillPath).toMatch(/\.pi\/skills\/director-copilot\/SKILL\.md$/);
    expect(skillPath && existsSync(skillPath)).toBe(true);
    expect(spawnArgs).not.toContain('--model');
    expect(events).toContainEqual({ type: 'text', delta: '首字' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(events.filter(event => event.type === 'end')).toHaveLength(1);
    expect(result.exitCode).toBe(143);
  });

  it('runPluginSkillChat 将 widget 参数和当前 Skill 传入 Agent，并返回说明与新 Skill', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);
    const spec = {
      id: 'test_plugin',
      name: '测试插件',
      description: '测试',
      inputs: [{ id: 'prompt-1', kind: 'text' as const, label: '提示词', nodeId: '1', field: 'text', classType: 'Text' }],
      params: [
        { id: 'steps-3', label: '步数', nodeId: '3', field: 'steps', type: 'INT' as const, default: 20, min: 1, max: 50, llm: true },
        { id: 'lora-554', label: 'LoRA', nodeId: '554', field: 'lora', type: 'combo' as const, default: [], llm: false, multiple: true },
        { id: 'bypass-582', label: '跳过宽度', nodeId: '582', field: '', type: 'BOOLEAN' as const, default: false, bypass: true },
        { id: 'bypass-583', label: '跳过高度', nodeId: '583', field: '', type: 'BOOLEAN' as const, default: false, bypass: true },
      ],
      outputs: [],
    };
    const currentSkill = `---
name: test_plugin
description: 测试
---

# 测试

## 用途

旧用途

## 输入

- 提示词

## 可控制参数

- 步数

## 输出

- 无

## 使用规则

- 旧规则
`;
    const promise = runPluginSkillChat(spec, currentSkill, [{ role: 'user', content: '隐藏 prompt 预览' }], '请把 prompt 预览隐藏');
    const input = child.stdin.read()?.toString() ?? '';
    expect(input).toContain('steps-3');
    expect(input).toContain('旧用途');
    expect(input).not.toContain('lora-554');
    expect(input).not.toContain('bypass-582');
    expect(input).not.toContain('bypass-583');
    expect(input).toContain('隐藏 prompt 预览');

    child.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: JSON.stringify({ reply: '已隐藏 prompt 预览。', skill: currentSkill.replace('prompt: visible', 'prompt: hidden') }) } }) + String.fromCharCode(10));
    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + String.fromCharCode(10));
    child.stdin.end();

    await expect(promise).resolves.toEqual({
      reply: '已隐藏 prompt 预览。',
      skill: expect.stringContaining('name: test_plugin'),
    });
  });

  it('sanitizePluginSkillToSpec 只保留 manifest 中可由 LLM 控制的参数', () => {
    const spec = {
      id: 'test_plugin',
      name: '测试插件',
      description: '测试',
      inputs: [],
      params: [
        { id: 'value-582', label: '宽度', nodeId: '582', field: 'value', type: 'INT' as const, default: 1024, llm: true },
        { id: 'value-583', label: '高度', nodeId: '583', field: 'value', type: 'INT' as const, default: 1024, llm: true },
        { id: 'lora-554', label: 'LoRA', nodeId: '554', field: 'lora', type: 'combo' as const, default: [], llm: false },
        { id: 'bypass-582', label: '跳过宽度', nodeId: '582', field: '', type: 'BOOLEAN' as const, default: false, bypass: true },
      ],
      outputs: [],
    };
    const content = `---\nname: test_plugin\ndescription: 测试\n---\n\n# 测试插件\n\n## 用途\n\n测试用途\n\n## 输入\n\n无\n\n## 可控制参数\n\n- **宽度**（id \`value-582\`；类型 整数）\n- **高度**（id \`value-583\`；类型 整数）\n- **LoRA**（id \`lora-554\`；类型 下拉选项）\n- **跳过宽度**（id \`bypass-582\`）\n\n## 输出\n\n无\n\n## 使用规则\n\n- value-582 和 value-583 可调整。\n- bypass-582 可以跳过宽度。\n- LoRA 由用户手动选择。\n`;
    const result = sanitizePluginSkillToSpec(spec, content);
    expect(result).toContain('value-582');
    expect(result).toContain('value-583');
    expect(result).not.toContain('lora-554');
    expect(result).not.toContain('bypass-582');
    expect(result).not.toContain('跳过宽度');
    expect(result).not.toContain('LoRA');
  });

  it('sanitizePluginSkillToSpec 每项重建为一行：带 id/节点标题且合并模型描述，不重复', () => {
    const spec = {
      id: 'test_plugin',
      name: '测试插件',
      description: '测试',
      inputs: [],
      params: [
        { id: 'value-582', label: 'value', nodeId: '582', field: 'value', type: 'INT' as const, default: 1024, llm: true, nodeTitle: 'Width' },
        { id: 'value-583', label: 'value', nodeId: '583', field: 'value', type: 'INT' as const, default: 1024, llm: true, nodeTitle: 'Height' },
        { id: 'lora-554', label: 'lora', nodeId: '554', field: 'lora', type: 'combo' as const, default: [], llm: false },
        { id: 'bypass-582', label: '跳过Width', nodeId: '582', field: '', type: 'BOOLEAN' as const, default: false, bypass: true },
      ],
      outputs: [],
    };
    const content = `---\nname: test_plugin\ndescription: 测试\n---\n\n# 测试插件\n\n## 用途\n\n测试用途\n\n## 输入\n\n无\n\n## 可控制参数\n\n- **Width**（整数）：图像宽度，以像素为单位。\n- **Height**（整数）：图像高度，以像素为单位。\n- LoRA 列表（需用户手动选择）。\n- 跳过 Width 节点。\n\n## 输出\n\n无\n\n## 使用规则\n\n- 宽度和高度可调整。\n`;
    const result = sanitizePluginSkillToSpec(spec, content);
    // 每个参数恰好一行，带 id + 节点标题，并合并模型描述
    expect(result.match(/value-582/g)).toHaveLength(1);
    expect(result.match(/value-583/g)).toHaveLength(1);
    expect(result).toContain('**Width（value）**（id `value-582`');
    expect(result).toContain('：图像宽度，以像素为单位。');
    expect(result).toContain('**Height（value）**（id `value-583`');
    expect(result).not.toContain('LoRA');
    expect(result).not.toContain('跳过');
  });

  it('sanitizePluginSkillToSpec 输入/输出为空时按 spec 重建且带 id', () => {
    const spec = {
      id: 'test_plugin',
      name: '测试插件',
      description: '测试',
      inputs: [
        { id: 'input-text-555-text', kind: 'text' as const, label: 'text', nodeId: '555', field: 'text', classType: 'Text', nodeTitle: 'Positive Prompt' },
      ],
      params: [
        { id: 'value-582', label: 'value', nodeId: '582', field: 'value', type: 'INT' as const, default: 1024, llm: true, nodeTitle: 'Width' },
      ],
      outputs: [
        { id: 'images-578', kind: 'image' as const, label: 'Preview Image', nodeId: '578', classType: 'PreviewImage' },
      ],
    };
    const content = `---\nname: test_plugin\ndescription: 测试\n---\n\n# 测试插件\n\n## 用途\n\n测试用途\n\n## 输入\n\n## 可控制参数\n\n## 输出\n\n## 使用规则\n\n- 按提示词生成。\n`;
    const result = sanitizePluginSkillToSpec(spec, content);
    // 输入/输出空时从 spec 重建：每项带 id
    expect(result).toContain('**Positive Prompt（text）**（id `input-text-555-text`；类型 文本）');
    expect(result).toContain('**Width（value）**（id `value-582`；类型 整数；默认 1024）');
    expect(result).toContain('**Preview Image**（id `images-578`；类型 图像）');
  });

  it('sanitizePluginSkillToSpec 删除英文 skip 规则但保留 Width/Height 参数', () => {
    const spec = {
      id: 'test_plugin',
      name: '测试插件',
      description: '测试',
      inputs: [],
      params: [
        { id: 'value-582', label: 'Width', nodeId: '582', field: 'value', type: 'INT' as const, default: 1024, llm: true },
        { id: 'value-583', label: 'Height', nodeId: '583', field: 'value', type: 'INT' as const, default: 1024, llm: true },
        { id: 'bypass-582', label: 'Bypass Width', nodeId: '582', field: '', type: 'BOOLEAN' as const, default: false, bypass: true },
      ],
      outputs: [],
    };
    const content = `---\nname: test_plugin\ndescription: 测试\n---\n\n# 测试插件\n\n## 用途\n\n测试用途\n\n## 输入\n\n无\n\n## 可控制参数\n\n- value-582 Width\n- value-583 Height\n\n## 输出\n\n无\n\n## 使用规则\n\n- Skip Width and Height for this workflow.\n- The Width and Height parameters control the output size.\n`;
    const result = sanitizePluginSkillToSpec(spec, content);
    expect(result).toContain('value-582');
    expect(result).toContain('value-583');
    expect(result).not.toMatch(/skip width|bypass/i);
  });

  it('runPluginSkillCreator 只向生成器传入 LLM 可控参数', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);
    const spec = {
      id: 'test_plugin',
      name: '测试插件',
      description: '测试',
      inputs: [
        { id: 'hidden-input', kind: 'text' as const, label: '内部输入', nodeId: '9', field: 'text', classType: 'Text', hidden: true },
      ],
      params: [
        { id: 'value-582', label: '宽度', nodeId: '582', field: 'value', type: 'INT' as const, default: 1024, llm: true, nodeTitle: 'Width' },
        { id: 'value-583', label: '高度', nodeId: '583', field: 'value', type: 'INT' as const, default: 1024, llm: true, nodeTitle: 'Height' },
        { id: 'lora-554', label: 'LoRA', nodeId: '554', field: 'lora', type: 'combo' as const, default: [], llm: false, multiple: true },
        { id: 'bypass-582', label: '跳过宽度', nodeId: '582', field: '', type: 'BOOLEAN' as const, default: false, bypass: true },
        { id: 'bypass-583', label: '跳过高度', nodeId: '583', field: '', type: 'BOOLEAN' as const, default: false, bypass: true },
      ],
      outputs: [
        { id: 'hidden-output', kind: 'text' as const, label: '内部输出', nodeId: '9', classType: 'PreviewAny', hidden: true },
      ],
    };

    const resultPromise = runPluginSkillCreator(spec, { timeoutMs: 2000 });
    const input = child.stdin.read()?.toString() ?? '';
    expect(input).toContain('value-582');
    expect(input).not.toContain('hidden-input');
    expect(input).not.toContain('内部输入');
    expect(input).not.toContain('hidden-output');
    expect(input).not.toContain('内部输出');
    expect(input).toContain('value-583');
    expect(input).not.toContain('lora-554');
    expect(input).not.toContain('bypass-582');
    expect(input).not.toContain('bypass-583');
    // 生成器输入应带节点标题（title），供模型生成可读参数名
    expect(input).toContain('"title": "Width"');
    expect(input).toContain('"title": "Height"');

    child.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '---\nname: test_plugin\ndescription: 测试\n---\n\n# 测试插件\n\n## 用途\n\n测试用途\n\n## 输入\n\n无\n\n## 可控制参数\n\n- value-582\n- value-583\n\n## 输出\n\n无\n\n## 使用规则\n\n- 按提示词直接生成即可，无额外素材要求。\n' } }) + '\n');
    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
    child.stdin.end();
    await expect(resultPromise).resolves.toContain('value-582');
  });

  it('runPluginSkillCreator 加载 plugin-creator skill 并解析围栏输出', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);
    const spec = {
      id: 'test_plugin',
      name: '测试插件',
      description: '测试',
      inputs: [],
      params: [{ id: 'steps-3', label: '步数', nodeId: '3', field: 'steps', type: 'INT' as const, default: 20 }],
      outputs: [],
    };

    const resultPromise = runPluginSkillCreator(spec, { timeoutMs: 2000 });
    const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
    expect(spawnArgs).toContain('--no-tools');
    expect(spawnArgs).toContain('--no-skills');
    expect(spawnArgs).toContain('--no-context-files');
    const skillIndex = spawnArgs.indexOf('--skill');
    expect(spawnArgs[skillIndex + 1]).toMatch(/\.pi\/skills\/provider-model-onboarding\/SKILL\.md$/);
    expect(spawnArgs).not.toContain('--session-id');

    // 用户 prompt 写入 stdin
    const input = child.stdin.read()?.toString() ?? '';
    expect(input).toContain('test_plugin');
    expect(input).toContain('steps-3');

    child.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '```markdown\n---\nname: test_plugin\ndescription: 测试\n---\n\n# 测试插件\n\n## 用途\n\n测试用途\n\n## 输入\n\n无\n\n## 可控制参数\n\n- **步数**（id `steps-3`；类型 整数；默认 20）\n\n## 输出\n\n无\n\n## 使用规则\n\n- 按提示词直接生成即可，无额外素材要求。\n```' } }) + '\n');
    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
    child.stdin.end();

    const result = await resultPromise;
    expect(result).toContain('name: test_plugin');
    expect(result).toContain('## 可控制参数');
    expect(result).toContain('steps-3');
  });

  it('runPluginSkillCreator 无围栏时返回清理后的完整输出', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);
    const spec = { id: 'p', name: 'P', inputs: [], params: [], outputs: [] };

    const resultPromise = runPluginSkillCreator(spec, { timeoutMs: 2000 });
    child.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '---\nname: p\ndescription: P\n---\n\n# P\n\n## 用途\n\n测试\n\n## 输入\n\n无\n\n## 可控制参数\n\n无\n\n## 输出\n\n无\n\n## 使用规则\n\n- 无额外素材要求。\n' } }) + '\n');
    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
    child.stdin.end();

    await expect(resultPromise).resolves.toContain('name: p');
  });

  it('runPluginSkillCreator 输出不符合 SKILL.md 格式时重试一次', async () => {
    // 第一次输出 prompt 模板（无 frontmatter + 章节），第二次输出正确的 SKILL.md
    const child1 = createFakeChild();
    const child2 = createFakeChild();
    spawnMock.mockReturnValueOnce(child1).mockReturnValueOnce(child2);
    const spec = { id: 'p', name: 'P', inputs: [], params: [], outputs: [] };

    const resultPromise = runPluginSkillCreator(spec, { timeoutMs: 2000 });
    // 第一次：输出 prompt 模板（没有 SKILL.md 章节）
    child1.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Environment: [场景描述]\nForeground: [前景描述]' } }) + '\n');
    child1.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
    child1.stdin.end();
    // 等待第一次完成，然后触发第二次
    await new Promise(r => setTimeout(r, 100));
    child2.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '---\nname: p\ndescription: P\n---\n\n# P\n\n## 用途\n\n测试\n\n## 输入\n\n无\n\n## 可控制参数\n\n无\n\n## 输出\n\n无\n\n## 使用规则\n\n- 无额外素材要求。\n' } }) + '\n');
    child2.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
    child2.stdin.end();

    const result = await resultPromise;
    expect(result).toContain('name: p');
    expect(result).toContain('## 可控制参数');
  });

  it('重建上下文时禁用持久 Pi session，并只注入传入的可见历史', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);

    const resultPromise = runAgentStream('新的用户消息', {
      sessionId: 'session-old',
      rebuildContext: true,
      contextHistory: [{ role: 'user', content: '保留的历史' }],
      idleTimeoutMs: 1000,
    });
    const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
    expect(spawnArgs).toContain('--no-session');
    expect(spawnArgs).not.toContain('session-old');
    const extensionPath = spawnArgs[spawnArgs.indexOf('--extension') + 1]!;
    expect(readFileSync(extensionPath, 'utf8')).toContain('保留的历史');
    expect(readFileSync(extensionPath, 'utf8')).not.toContain('已删除的历史');

    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
    await resultPromise;
    expect(existsSync(extensionPath)).toBe(false);
  });

  it('新版 Pi 的 mcp__director__ 工具名归一化为项目工具名', () => {
    expect(normalizePiToolName('mcp__director__workflow_list')).toBe('workflow.list');
    expect(normalizePiToolName('mcp__director__generation_submit')).toBe('generation.submit');
    expect(normalizePiToolName('other_tool')).toBe('other_tool');
    const events: AgentStreamEvent[] = [];
    handlePiJsonEvent({
      type: 'tool_execution_start',
      toolCallId: 'call-1',
      toolName: 'mcp__director__workflow_list',
      args: {},
    }, event => events.push(event));
    expect(events[0]).toMatchObject({ type: 'tool_call', tool: { name: 'workflow.list', args: {} } });
  });

  it('显式模型配置会透传给 Pi', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);

    const resultPromise = runAgentStream('用户消息', {
      model: 'openai/gpt-4o',
      thinking: 'off',
      idleTimeoutMs: 1000,
    });
    const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
    expect(spawnArgs).toEqual(expect.arrayContaining(['--model', 'openai/gpt-4o', '--thinking', 'off']));

    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + String.fromCharCode(10));
    await resultPromise;
  });

  it('Agent 结束后清理本轮临时 MCP 配置', async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);

    const resultPromise = runAgentStream('用户消息', {
      mcpServerUrl: 'http://127.0.0.1:4777/api/mcp',
      idleTimeoutMs: 1000,
    });
    const spawnArgs = spawnMock.mock.calls[0]?.[1] as string[];
    const mcpConfigPath = spawnArgs[spawnArgs.indexOf('--mcp-config') + 1]!;
    expect(mcpConfigPath).toMatch(/server\/data\/\.mcp-tmp\/mcp-.*\.json$/);
    expect(mcpConfigPath).toBeTruthy();

    child.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
    await resultPromise;

    const { existsSync } = await import('node:fs');
    expect(existsSync(mcpConfigPath)).toBe(false);
  });
});
