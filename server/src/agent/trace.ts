export type TraceItem =
  | {
      id: string;
      kind: 'thinking';
      content: string;
      startedAt: number;
      endedAt?: number;
      durationMs?: number;
    }
  | {
      id: string;
      kind: 'text';
      content: string;
      startedAt: number;
      endedAt?: number;
    }
  | {
      id: string;
      kind: 'tool';
      callId?: string;
      name: string;
      args?: Record<string, unknown>;
      result?: unknown;
      status: 'running' | 'done' | 'error';
      startedAt: number;
      endedAt?: number;
      durationMs?: number;
    };

export type TraceEvent =
  | { type: 'agent:thinking'; delta: string }
  | { type: 'agent:text'; delta: string }
  | { type: 'tool:call'; callId?: string; name: string; args?: Record<string, unknown> }
  | { type: 'tool:result'; callId?: string; name?: string; result?: unknown }
  | { type: 'agent:reply_done' }
  | { type: 'agent:end'; canceled?: boolean };

const MAX_DATA_URL_LEN = 256;
const MAX_STRING_LEN = 4000;

export function isToolResultError(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const obj = result as Record<string, unknown>;
  if (obj.isError === true || obj.ok === false) return true;
  if (Array.isArray(obj.content)) {
    for (const part of obj.content) {
      if (!part || typeof part !== 'object') continue;
      const item = part as Record<string, unknown>;
      if (item.type === 'text' && typeof item.text === 'string') {
        try {
          const parsed = JSON.parse(item.text) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && parsed.ok === false) return true;
        } catch {
          // ignore non-JSON tool result text
        }
      }
    }
  }
  return false;
}

function closeOpenItem(item: TraceItem, now: number): TraceItem {
  if (item.kind === 'thinking' && item.endedAt === undefined) {
    return { ...item, endedAt: now, durationMs: Math.max(0, now - item.startedAt) };
  }
  if (item.kind === 'text' && item.endedAt === undefined) {
    return { ...item, endedAt: now };
  }
  return item;
}

function closeTrailingTextAndThinking(next: TraceItem[], now: number, keepKind?: 'thinking' | 'text'): void {
  for (let i = next.length - 1; i >= 0; i--) {
    const item = next[i]!;
    if (item.kind === 'tool') continue;
    if (item.endedAt !== undefined) continue;
    if (item.kind !== keepKind) {
      next[i] = closeOpenItem(item, now);
    }
  }
}

export function applyTraceEvent(trace: TraceItem[], event: TraceEvent, now = Date.now()): TraceItem[] {
  if (event.type === 'agent:thinking') {
    if (!event.delta) return trace;
    const next = trace.slice();
    closeTrailingTextAndThinking(next, now, 'thinking');
    const last = next[next.length - 1];
    if (last && last.kind === 'thinking' && last.endedAt === undefined) {
      next[next.length - 1] = { ...last, content: last.content + event.delta };
      return next;
    }
    next.push({
      id: `think-${next.length + 1}`,
      kind: 'thinking',
      content: event.delta,
      startedAt: now,
    });
    return next;
  }

  if (event.type === 'agent:text') {
    if (!event.delta) return trace;
    const next = trace.slice();
    closeTrailingTextAndThinking(next, now, 'text');
    const last = next[next.length - 1];
    if (last && last.kind === 'text' && last.endedAt === undefined) {
      next[next.length - 1] = { ...last, content: last.content + event.delta };
      return next;
    }
    next.push({
      id: `text-${next.length + 1}`,
      kind: 'text',
      content: event.delta,
      startedAt: now,
    });
    return next;
  }

  if (event.type === 'tool:call') {
    const next = trace.slice();
    closeTrailingTextAndThinking(next, now);
    if (event.callId && next.some(item => item.kind === 'tool' && item.callId === event.callId)) {
      return next;
    }
    next.push({
      id: event.callId || `tool-${next.length + 1}`,
      kind: 'tool',
      callId: event.callId,
      name: event.name,
      args: event.args,
      status: 'running',
      startedAt: now,
    });
    return next;
  }

  if (event.type === 'tool:result') {
    const next = trace.slice();
    let idx = -1;
    if (event.callId) {
      idx = next.findIndex(item => item.kind === 'tool' && item.callId === event.callId);
    }
    if (idx < 0 && event.name) {
      for (let i = next.length - 1; i >= 0; i--) {
        const item = next[i]!;
        if (item.kind === 'tool' && item.status === 'running' && item.name === event.name) {
          idx = i;
          break;
        }
      }
    }
    if (idx < 0) {
      for (let i = next.length - 1; i >= 0; i--) {
        const item = next[i]!;
        if (item.kind === 'tool' && item.status === 'running') {
          idx = i;
          break;
        }
      }
    }
    if (idx < 0) return next;
    const item = next[idx]!;
    if (item.kind !== 'tool') return next;
    next[idx] = {
      ...item,
      result: event.result,
      status: isToolResultError(event.result) ? 'error' : 'done',
      endedAt: now,
      durationMs: Math.max(0, now - item.startedAt),
    };
    return next;
  }

  if (event.type === 'agent:reply_done' || event.type === 'agent:end') {
    const canceled = event.type === 'agent:end' && event.canceled === true;
    return trace.map(item => {
      if (item.kind === 'tool' && item.status === 'running') {
        return {
          ...item,
          status: canceled ? 'error' : 'done',
          endedAt: now,
          durationMs: Math.max(0, now - item.startedAt),
        };
      }
      return closeOpenItem(item, now);
    });
  }

  return trace;
}

function compactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.length > MAX_DATA_URL_LEN) {
      return '[data-url]';
    }
    if (value.length > MAX_STRING_LEN) {
      return `${value.slice(0, MAX_STRING_LEN)}…[truncated ${value.length - MAX_STRING_LEN} chars]`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => compactValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = compactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function compactTraceForStorage(trace: TraceItem[]): TraceItem[] {
  return trace.map(item => {
    if (item.kind !== 'tool') return item;
    return {
      ...item,
      args: item.args ? compactValue(item.args) as Record<string, unknown> : undefined,
      result: item.result !== undefined ? compactValue(item.result) : undefined,
    };
  });
}
