import { describe, expect, it } from 'vitest';
import { resolveAgentSystemPrompt } from './system-prompt.js';

describe('resolveAgentSystemPrompt', () => {
  it('appends jailbreak prompt after custom or default system prompt', () => {
    expect(resolveAgentSystemPrompt('基础提示')).toBe('基础提示');
    expect(resolveAgentSystemPrompt('基础提示', '  破限规则  ')).toBe('基础提示\n\n破限规则');
    expect(resolveAgentSystemPrompt('基础提示', ['第一段', '  ', '第二段'])).toBe('基础提示\n\n第一段\n\n第二段');
    expect(resolveAgentSystemPrompt('', '破限规则')).toContain('Minidream');
    expect(resolveAgentSystemPrompt('', '破限规则').endsWith('\n\n破限规则')).toBe(true);
    expect(resolveAgentSystemPrompt('', '')).not.toContain('破限规则');
    expect(resolveAgentSystemPrompt('', [])).not.toContain('破限规则');
  });
});
