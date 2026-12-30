import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createPromptTemplate,
  deletePromptTemplate,
  readPromptStore,
  updateModelPromptDefaults,
  updateJailbreakPrompts,
  updatePromptTemplate,
  updateSystemPrompt,
} from './prompts.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'minidream-prompts-'));
  file = join(dir, 'prompts.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('提示词管理存储', () => {
  it('系统提示词可保存、读取并支持清空', () => {
    expect(readPromptStore(file).systemPrompt).toBe('');
    updateSystemPrompt('回答保持简洁', file);
    expect(readPromptStore(file).systemPrompt).toBe('回答保持简洁');
    updateSystemPrompt('', file);
    expect(readPromptStore(file).systemPrompt).toBe('');
  });

  it('破限提示词支持多段保存、修改、删除和清空', () => {
    expect(readPromptStore(file).jailbreakPrompts).toEqual([]);
    updateSystemPrompt('基础系统提示词', file);
    const saved = updateJailbreakPrompts([
      { id: 'jb-a', content: '第一段规则' },
      { id: 'jb-b', content: '第二段规则' },
    ], file);
    expect(saved.jailbreakPrompts).toEqual([
      { id: 'jb-a', content: '第一段规则' },
      { id: 'jb-b', content: '第二段规则' },
    ]);
    expect(readPromptStore(file).systemPrompt).toBe('基础系统提示词');
    expect(readPromptStore(file).jailbreakPrompts).toHaveLength(2);

    const edited = updateJailbreakPrompts([
      { id: 'jb-b', content: '修改后的第二段' },
      { id: 'jb-c', content: '新增第三段' },
    ], file);
    expect(edited.jailbreakPrompts.map(item => item.content)).toEqual(['修改后的第二段', '新增第三段']);

    expect(updateJailbreakPrompts([], file).jailbreakPrompts).toEqual([]);
  });

  it('兼容旧版单个 jailbreakPrompt 字符串并迁移为多段结构', () => {
    const raw = {
      systemPrompt: '',
      jailbreakPrompt: '旧版破限提示词',
      templates: [],
      modelDefaults: {},
    };
    writeFileSync(file, JSON.stringify(raw), 'utf8');
    expect(readPromptStore(file).jailbreakPrompts).toEqual([
      { id: 'jb-legacy', content: '旧版破限提示词' },
    ]);
  });

  it('提示词模板支持创建、修改、删除和空字段校验', () => {
    const created = createPromptTemplate({ name: '雨夜电影感', content: 'rainy night cinematic' }, file);
    const id = created.templates[0]!.id;
    expect(readPromptStore(file).templates).toHaveLength(1);
    const updated = updatePromptTemplate(id, { name: '雨夜写实', content: 'rainy night realistic', description: '写实风格' }, file);
    expect(updated.templates[0]).toMatchObject({ name: '雨夜写实', content: 'rainy night realistic', description: '写实风格' });
    expect(() => createPromptTemplate({ name: '', content: 'x' }, file)).toThrow(/名称/);
    expect(() => createPromptTemplate({ name: 'x', content: '   ' }, file)).toThrow(/内容/);
    expect(deletePromptTemplate(id, file).templates).toEqual([]);
  });

  it('模型默认正向/负向/风格词可更新和清空', () => {
    updateModelPromptDefaults('moss-t2i', { positive: '电影感', negative: '文字', style: '35mm' }, file);
    expect(readPromptStore(file).modelDefaults['moss-t2i']).toEqual({ positive: '电影感', negative: '文字', style: '35mm' });
    updateModelPromptDefaults('moss-t2i', {}, file);
    expect(readPromptStore(file).modelDefaults['moss-t2i']).toBeUndefined();
  });
});
