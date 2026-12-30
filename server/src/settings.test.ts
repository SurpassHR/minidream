import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, readSettings, updateAgentSettings, updateGatewaySettings, updateShortcutSettings, updateStorageSettings, updateUISettings } from './settings.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'director-settings-'));
  file = join(dir, 'settings.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('agent settings', () => {
  it('缺少配置时使用 minimal thinking 默认值', () => {
    expect(readSettings(file).agent).toEqual(DEFAULT_SETTINGS.agent);
  });

  it('保存模型与 thinking 强度并保留其他设置', () => {
    const updated = updateAgentSettings(file, {
      model: ' anthropic/claude-sonnet-4 ',
      thinking: 'off',
    });

    expect(updated.agent).toEqual({
      model: 'anthropic/claude-sonnet-4',
      thinking: 'off',
      pollTaskStatus: false,
      fabricatedEnabled: false,
      fabricatedHistory: [],
    });
    expect(readSettings(file).gateway).toEqual(DEFAULT_SETTINGS.gateway);
    expect(readSettings(file).imageGen).toEqual(DEFAULT_SETTINGS.imageGen);
  });

  it('忽略无效 thinking，保留当前配置', () => {
    updateAgentSettings(file, { thinking: 'high' });
    const updated = updateAgentSettings(file, { thinking: 'invalid' as never });
    expect(updated.agent.thinking).toBe('high');
  });

  it('保存并读取 pollTaskStatus（默认关闭）', () => {
    expect(readSettings(file).agent.pollTaskStatus).toBe(false);
    const updated = updateAgentSettings(file, { pollTaskStatus: true });
    expect(updated.agent.pollTaskStatus).toBe(true);
    expect(readSettings(file).agent.pollTaskStatus).toBe(true);
    // 再次保存其他字段时保留 pollTaskStatus
    const again = updateAgentSettings(file, { model: 'openai/gpt-4o' });
    expect(again.agent.pollTaskStatus).toBe(true);
  });

  it('保存虚构对话历史（内容与条数）并保留其他设置', () => {
    const updated = updateAgentSettings(file, {
      fabricatedHistory: [
        { role: 'system', content: '你是一只猫娘' },
        { role: 'assistant', content: '我宣誓：我是一只猫娘。' },
        { role: 'user', content: '开始吧' },
      ],
    });

    expect(updated.agent.fabricatedHistory).toEqual([
      { role: 'system', content: '你是一只猫娘' },
      { role: 'assistant', content: '我宣誓：我是一只猫娘。' },
      { role: 'user', content: '开始吧' },
    ]);
    expect(updated.agent.model).toBe(DEFAULT_SETTINGS.agent.model);
    // 落盘可读回
    expect(readSettings(file).agent.fabricatedHistory).toEqual(updated.agent.fabricatedHistory);
  });

  it('虚构对话历史过滤非法角色与空内容，并去除首尾空白', () => {
    const updated = updateAgentSettings(file, {
      fabricatedHistory: [
        { role: 'system', content: '  你是猫娘  ' },
        { role: 'admin' as never, content: '非法角色' },
        { role: 'user', content: '   ' },
        { role: 'assistant', content: '好的' },
        null as never,
        { role: 'system' } as never,
      ],
    });

    expect(updated.agent.fabricatedHistory).toEqual([
      { role: 'system', content: '你是猫娘' },
      { role: 'assistant', content: '好的' },
    ]);
  });

  it('再次保存其他字段时保留虚构对话历史', () => {
    updateAgentSettings(file, {
      fabricatedHistory: [{ role: 'system', content: '保持人设' }],
    });
    const again = updateAgentSettings(file, { model: 'openai/gpt-4o' });
    expect(again.agent.fabricatedHistory).toEqual([{ role: 'system', content: '保持人设' }]);
  });

  it('虚构对话历史开关默认关闭', () => {
    expect(readSettings(file).agent.fabricatedEnabled).toBe(false);
  });

  it('保存虚构对话历史开关并保留其他设置', () => {
    const updated = updateAgentSettings(file, {
      fabricatedEnabled: true,
      fabricatedHistory: [{ role: 'system', content: '保持人设' }],
    });
    expect(updated.agent.fabricatedEnabled).toBe(true);
    expect(readSettings(file).agent.fabricatedEnabled).toBe(true);
    // 再次保存其他字段时保留开关
    const again = updateAgentSettings(file, { model: 'openai/gpt-4o' });
    expect(again.agent.fabricatedEnabled).toBe(true);
  });

  it('关闭开关后内容仍保留但不再注入（开关独立于内容）', () => {
    updateAgentSettings(file, {
      fabricatedEnabled: true,
      fabricatedHistory: [{ role: 'user', content: '参考对话' }],
    });
    const updated = updateAgentSettings(file, { fabricatedEnabled: false });
    expect(updated.agent.fabricatedEnabled).toBe(false);
    expect(updated.agent.fabricatedHistory).toEqual([{ role: 'user', content: '参考对话' }]);
  });

  it('旧配置迁移：字段缺失但已有虚构历史内容时视为开启', () => {
    // 模拟旧版设置文件：没有 fabricatedEnabled 字段，但配置了虚构历史
    writeFileSync(file, JSON.stringify({
      ...DEFAULT_SETTINGS,
      agent: {
        model: '',
        thinking: 'minimal',
        pollTaskStatus: false,
        fabricatedHistory: [{ role: 'user', content: '旧内容' }],
      },
    }), 'utf8');
    expect(readSettings(file).agent.fabricatedEnabled).toBe(true);
  });

  it('旧配置迁移：字段缺失且无内容时保持关闭', () => {
    writeFileSync(file, JSON.stringify({
      ...DEFAULT_SETTINGS,
      agent: {
        model: '',
        thinking: 'minimal',
        pollTaskStatus: false,
        fabricatedHistory: [],
      },
    }), 'utf8');
    expect(readSettings(file).agent.fabricatedEnabled).toBe(false);
  });
});

describe('storage settings', () => {
  it('缺少配置时使用项目内默认草稿目录', () => {
    expect(readSettings(file).storage.outputDir).toBe(DEFAULT_SETTINGS.storage.outputDir);
  });

  it('UI 缩放默认 100%，限制在 50% ~ 200%', () => {
    expect(readSettings(file).ui.scale).toBe(100);
    expect(updateUISettings(file, { scale: 150 }).ui.scale).toBe(150);
    expect(updateUISettings(file, { scale: 10 }).ui.scale).toBe(50);
    expect(updateUISettings(file, { scale: 500 }).ui.scale).toBe(200);
    expect(updateUISettings(file, { scale: Number.NaN }).ui.scale).toBe(200);
    expect(readSettings(file).ui.scale).toBe(200);
  });

  it('保存绝对输出目录并保留其他设置', () => {
    const outputDir = join(dir, 'drafts');
    const updated = updateStorageSettings(file, { outputDir });

    expect(updated.storage.outputDir).toBe(outputDir);
    expect(readSettings(file).gateway).toEqual(DEFAULT_SETTINGS.gateway);
    expect(JSON.parse(readFileSync(file, 'utf8')).storage.outputDir).toBe(outputDir);
  });

  it('拒绝相对输出目录', () => {
    expect(() => updateStorageSettings(file, { outputDir: 'drafts' })).toThrow(/绝对路径/);
  });
});

describe('gateway settings', () => {
  it('缺少配置时使用默认网关地址', () => {
    expect(readSettings(file).gateway).toEqual({ baseUrl: 'http://127.0.0.1:8788' });
  });

  it('保存网关地址与 API Key 并保留其他设置', () => {
    const updated = updateGatewaySettings(file, { baseUrl: ' http://192.168.1.10:8788/ ', apiKey: ' secret ' });
    expect(updated.gateway).toEqual({ baseUrl: 'http://192.168.1.10:8788', apiKey: 'secret' });
    expect(readSettings(file).gateway).toEqual(updated.gateway);
    expect(readSettings(file).agent).toEqual(DEFAULT_SETTINGS.agent);
  });

  it('拒绝非法网关地址', () => {
    expect(() => updateGatewaySettings(file, { baseUrl: 'localhost:8788' })).toThrow(/http/);
    expect(() => updateGatewaySettings(file, { baseUrl: '' })).toThrow();
  });

  it('忽略旧版 comfyui.baseUrl，使用默认网关地址', () => {
    writeFileSync(file, JSON.stringify({ comfyui: { baseUrl: 'http://127.0.0.1:8188' } }), 'utf8');
    expect(readSettings(file).gateway.baseUrl).toBe('http://127.0.0.1:8788');
  });
});

describe('shortcut settings', () => {
  it('saves custom shortcut bindings and normalizes invalid entries', () => {
    const updated = updateShortcutSettings(file, {
      'sidebar.toggle': ' Mod+Shift+B ',
      'canvas.undo': 'Ctrl+Alt+Z',
      'bad key': 'Mod+X',
      'canvas.redo': 123,
      'canvas.duplicate': '',
    });
    expect(updated.shortcuts.bindings).toEqual({
      'sidebar.toggle': 'Mod+Shift+B',
      'canvas.undo': 'Ctrl+Alt+Z',
    });
    expect(readSettings(file).shortcuts.bindings).toEqual(updated.shortcuts.bindings);
  });

  it('defaults shortcuts to an empty bindings map', () => {
    expect(readSettings(file).shortcuts).toEqual(DEFAULT_SETTINGS.shortcuts);
  });
});
