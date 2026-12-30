import type { StreamChatEvent, TraceItem } from './api';

const MAX_DATA_URL_LEN = 256;

function isToolResultError(result: unknown): boolean {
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
          // ignore non-JSON text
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

export function applyTraceEvent(trace: TraceItem[], event: StreamChatEvent, now = Date.now()): TraceItem[] {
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

export function formatTraceDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1000) return `${(safe / 1000).toFixed(1)}s`;
  const totalSec = Math.round(safe / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export type TraceToolCategory =
  | 'file-read'
  | 'file-edit'
  | 'command'
  | 'workflow'
  | 'generation'
  | 'canvas'
  | 'tool';

export interface TraceToolDescription {
  category: TraceToolCategory;
  verbKey: string;
  runningKey: string;
  verbParams?: Record<string, unknown>;
  target?: string;
}

function fileBasename(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || raw;
}

function formatLineRange(args?: Record<string, unknown>): string {
  if (!args) return '';
  const offset = typeof args.offset === 'number' && Number.isFinite(args.offset) ? Math.max(1, Math.floor(args.offset)) : undefined;
  const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0 ? Math.floor(args.limit) : undefined;
  const start = typeof args.startLine === 'number' ? args.startLine : offset;
  const end = typeof args.endLine === 'number'
    ? args.endLine
    : start !== undefined && limit !== undefined
      ? start + limit - 1
      : undefined;
  if (start !== undefined && end !== undefined) return ` #L${start}-${end}`;
  if (start !== undefined) return ` #L${start}`;
  return '';
}

function stringArg(args: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!args) return undefined;
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

export function describeTraceTool(name: string, args?: Record<string, unknown>): TraceToolDescription {
  const normalized = name.replace(/^director_/, '').replace(/^[^.]+\.(?=(?:workflow|generation|canvas|gateway|skill)\.)/, '');
  const filePath = stringArg(args, ['path', 'file_path', 'filePath', 'file']);
  const workflowId = stringArg(args, ['workflowId', 'model']);
  const canvasId = stringArg(args, ['canvasId', 'id', 'title']);
  const taskId = stringArg(args, ['taskId']);

  switch (normalized) {
    case 'read':
    case 'read_file':
      return {
        category: 'file-read',
        verbKey: 'chat.trace.toolRead',
        runningKey: 'chat.trace.runningRead',
        target: filePath ? `${fileBasename(filePath)}${formatLineRange(args)}` : undefined,
      };
    case 'edit':
    case 'edit_file':
      return {
        category: 'file-edit',
        verbKey: 'chat.trace.toolEdit',
        runningKey: 'chat.trace.runningEdit',
        target: filePath ? fileBasename(filePath) : undefined,
      };
    case 'write':
    case 'write_file':
      return {
        category: 'file-edit',
        verbKey: 'chat.trace.toolWrite',
        runningKey: 'chat.trace.runningWrite',
        target: filePath ? fileBasename(filePath) : undefined,
      };
    case 'bash':
    case 'exec':
    case 'shell':
    case 'run_command': {
      const cmd = stringArg(args, ['command', 'cmd']);
      const shortCmd = cmd ? (cmd.length > 64 ? `${cmd.slice(0, 64)}…` : cmd) : undefined;
      return {
        category: 'command',
        verbKey: 'chat.trace.toolCommand',
        runningKey: 'chat.trace.runningCommand',
        target: shortCmd,
      };
    }
    case 'grep':
    case 'find':
    case 'ls':
    case 'glob':
      return {
        category: 'file-read',
        verbKey: 'chat.trace.toolSearch',
        runningKey: 'chat.trace.runningSearch',
        target: stringArg(args, ['pattern', 'query', 'path']),
      };
    case 'skill.list':
    case 'skill_list':
      return {
        category: 'workflow',
        verbKey: 'chat.trace.toolSkillList',
        runningKey: 'chat.trace.runningGeneric',
      };
    case 'skill.read':
    case 'skill_read': {
      const id = stringArg(args, ['id']);
      const refFile = stringArg(args, ['refFile']);
      return {
        category: 'file-read',
        verbKey: 'chat.trace.toolSkillRead',
        runningKey: 'chat.trace.runningRead',
        target: id ? (refFile ? `${id}/${refFile}` : id) : refFile,
      };
    }
    case 'workflow.list':
    case 'workflow_list':
      return {
        category: 'workflow',
        verbKey: 'chat.trace.toolWorkflowList',
        runningKey: 'chat.trace.runningGeneric',
      };
    case 'workflow.form':
    case 'workflow_form':
      return {
        category: 'workflow',
        verbKey: 'chat.trace.toolWorkflowForm',
        runningKey: 'chat.trace.runningGeneric',
        target: workflowId,
      };
    case 'workflow.skill':
    case 'workflow_skill':
      return {
        category: 'workflow',
        verbKey: 'chat.trace.toolWorkflowSkill',
        runningKey: 'chat.trace.runningGeneric',
        target: workflowId,
      };
    case 'generation.submit':
    case 'generation_submit':
      return {
        category: 'generation',
        verbKey: 'chat.trace.toolGenerationSubmit',
        runningKey: 'chat.trace.runningGeneration',
        target: workflowId,
      };
    case 'generation.status':
    case 'generation_status':
      return {
        category: 'generation',
        verbKey: 'chat.trace.toolGenerationStatus',
        runningKey: 'chat.trace.runningGeneric',
        target: taskId,
      };
    case 'generation.cancel':
    case 'generation_cancel':
      return {
        category: 'generation',
        verbKey: 'chat.trace.toolGenerationCancel',
        runningKey: 'chat.trace.runningGeneric',
        target: taskId,
      };
    case 'canvas.list':
    case 'canvas_list':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasList',
        runningKey: 'chat.trace.runningGeneric',
      };
    case 'canvas.get':
    case 'canvas_get':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasGet',
        runningKey: 'chat.trace.runningGeneric',
        target: canvasId,
      };
    case 'canvas.create':
    case 'canvas_create':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasCreate',
        runningKey: 'chat.trace.runningGeneric',
        target: stringArg(args, ['title', 'name']),
      };
    case 'canvas.add_nodes':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasAddNodes',
        runningKey: 'chat.trace.runningGeneric',
        target: canvasId,
      };
    case 'canvas.update_nodes':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasUpdateNodes',
        runningKey: 'chat.trace.runningGeneric',
        target: canvasId,
      };
    case 'canvas.delete_nodes':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasDeleteNodes',
        runningKey: 'chat.trace.runningGeneric',
        target: canvasId,
      };
    case 'canvas.connect':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasConnect',
        runningKey: 'chat.trace.runningGeneric',
        target: canvasId,
      };
    case 'canvas.run_node':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasRunNode',
        runningKey: 'chat.trace.runningGeneric',
        target: stringArg(args, ['nodeId']) ?? canvasId,
      };
    case 'canvas.set_stage':
    case 'canvas.update_workflow':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasUpdateWorkflow',
        runningKey: 'chat.trace.runningGeneric',
        target: stringArg(args, ['stage']) ?? canvasId,
      };
    case 'canvas.image_view':
      return {
        category: 'file-read',
        verbKey: 'chat.trace.toolCanvasImageView',
        runningKey: 'chat.trace.runningRead',
        target: stringArg(args, ['nodeId']) ?? canvasId,
      };
    case 'canvas.video_info':
      return {
        category: 'canvas',
        verbKey: 'chat.trace.toolCanvasVideoInfo',
        runningKey: 'chat.trace.runningGeneric',
        target: stringArg(args, ['nodeId']) ?? canvasId,
      };
    case 'canvas.video_frame':
      return {
        category: 'file-read',
        verbKey: 'chat.trace.toolCanvasVideoFrame',
        runningKey: 'chat.trace.runningRead',
        target: stringArg(args, ['nodeId']) ?? canvasId,
      };
    case 'gateway.status':
    case 'gateway_status':
      return {
        category: 'workflow',
        verbKey: 'chat.trace.toolGatewayStatus',
        runningKey: 'chat.trace.runningGeneric',
      };
    case 'gateway.models.refresh':
    case 'gateway_models_refresh':
      return {
        category: 'workflow',
        verbKey: 'chat.trace.toolGatewayRefresh',
        runningKey: 'chat.trace.runningGeneric',
      };
    default:
      return {
        category: 'tool',
        verbKey: 'chat.trace.toolGeneric',
        runningKey: 'chat.trace.runningGeneric',
        target: name,
      };
  }
}

function sanitizePayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.length > MAX_DATA_URL_LEN) {
      return '[data-url]';
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => sanitizePayload(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizePayload(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function formatToolPayload(value: unknown, maxLen = 2400): string {
  let unwrapped = value;
  if (value && typeof value === 'object' && Array.isArray((value as { content?: unknown }).content)) {
    const parts = (value as { content: Array<{ type?: string; text?: string }> }).content;
    if (parts.length === 1 && parts[0]?.type === 'text' && typeof parts[0].text === 'string') {
      const rawText = parts[0].text;
      try {
        unwrapped = JSON.parse(rawText);
      } catch {
        unwrapped = rawText;
      }
    }
  }
  const sanitized = sanitizePayload(unwrapped);
  let text: string;
  if (typeof sanitized === 'string') {
    text = sanitized;
  } else {
    try {
      text = JSON.stringify(sanitized, null, 2);
    } catch {
      text = String(sanitized);
    }
  }
  if (text.length > maxLen) {
    return `${text.slice(0, maxLen)}\n… (${text.length - maxLen} chars truncated)`;
  }
  return text;
}
