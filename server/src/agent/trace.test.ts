import { describe, expect, it } from 'vitest';
import { applyTraceEvent, compactTraceForStorage, isToolResultError, type TraceItem } from './trace.js';

describe('agent trace reducer', () => {
  it('按时间顺序交错记录思考、正文、工具调用与耗时', () => {
    let trace: TraceItem[] = [];
    trace = applyTraceEvent(trace, { type: 'agent:thinking', delta: '先查' }, 1000);
    trace = applyTraceEvent(trace, { type: 'agent:thinking', delta: '文件。' }, 2000);
    trace = applyTraceEvent(trace, { type: 'agent:text', delta: '我先读取' }, 5000);
    trace = applyTraceEvent(trace, { type: 'agent:text', delta: '配置。' }, 5500);
    trace = applyTraceEvent(trace, {
      type: 'tool:call',
      callId: 'c1',
      name: 'read',
      args: { path: 'server/src/index.ts' },
    }, 6000);
    trace = applyTraceEvent(trace, {
      type: 'tool:result',
      callId: 'c1',
      name: 'read',
      result: { content: 'ok' },
    }, 6400);
    trace = applyTraceEvent(trace, { type: 'agent:thinking', delta: '再改代码。' }, 7000);
    trace = applyTraceEvent(trace, {
      type: 'tool:call',
      callId: 'c2',
      name: 'edit',
      args: { path: 'server/src/index.ts' },
    }, 9000);
    trace = applyTraceEvent(trace, {
      type: 'tool:result',
      callId: 'c2',
      name: 'edit',
      result: { isError: true, content: 'failed' },
    }, 9300);
    trace = applyTraceEvent(trace, { type: 'agent:text', delta: '修改遇到错误。' }, 10000);
    trace = applyTraceEvent(trace, { type: 'agent:end' }, 11000);

    expect(trace.map(item => item.kind)).toEqual(['thinking', 'text', 'tool', 'thinking', 'tool', 'text']);
    expect(trace[0]).toMatchObject({ kind: 'thinking', content: '先查文件。', startedAt: 1000, endedAt: 5000, durationMs: 4000 });
    expect(trace[1]).toMatchObject({ kind: 'text', content: '我先读取配置。', startedAt: 5000, endedAt: 6000 });
    expect(trace[2]).toMatchObject({ kind: 'tool', callId: 'c1', status: 'done', durationMs: 400 });
    expect(trace[3]).toMatchObject({ kind: 'thinking', content: '再改代码。', durationMs: 2000 });
    expect(trace[4]).toMatchObject({ kind: 'tool', callId: 'c2', status: 'error', durationMs: 300 });
    expect(trace[5]).toMatchObject({ kind: 'text', content: '修改遇到错误。', endedAt: 11000 });
  });

  it('过滤重复 callId 并识别 MCP 错误响应', () => {
    let trace: TraceItem[] = [];
    trace = applyTraceEvent(trace, { type: 'tool:call', callId: 'dup', name: 'workflow.form', args: { workflowId: 'moss-t2i' } }, 100);
    trace = applyTraceEvent(trace, { type: 'tool:call', callId: 'dup', name: 'workflow.form', args: { workflowId: 'moss-t2i' } }, 110);
    expect(trace).toHaveLength(1);

    expect(isToolResultError({ isError: true })).toBe(true);
    expect(isToolResultError({ ok: false })).toBe(true);
    expect(isToolResultError({ content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'missing' }) }] })).toBe(true);
    expect(isToolResultError({ content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] })).toBe(false);
  });

  it('compactTraceForStorage 脱敏长 data URL 并截断超长文本', () => {
    const bigDataUrl = `data:image/png;base64,${'A'.repeat(400)}`;
    const bigText = 'x'.repeat(5000);
    const trace: TraceItem[] = [{
      id: 't1',
      kind: 'tool',
      callId: 't1',
      name: 'generation.submit',
      args: { image: bigDataUrl, note: bigText },
      result: { text: bigText },
      status: 'done',
      startedAt: 0,
      endedAt: 100,
      durationMs: 100,
    }];
    const compacted = compactTraceForStorage(trace);
    expect(compacted[0]?.kind).toBe('tool');
    if (compacted[0]?.kind === 'tool') {
      expect(compacted[0].args?.image).toBe('[data-url]');
      expect(String(compacted[0].args?.note)).toContain('[truncated 1000 chars]');
      expect(String((compacted[0].result as { text: string }).text)).toContain('[truncated 1000 chars]');
    }
  });
});
