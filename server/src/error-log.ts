import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export type ErrorLogSource =
  | 'mcp_form_validation'
  | 'mcp_tool'
  | 'gateway_http'
  | 'task_queue'
  | 'chat_preflight'
  | 'video_export'
  | 'agent';

export interface ErrorLogEntry {
  id: string;
  timestamp: string;
  source: ErrorLogSource;
  code: string;
  message: string;
  workflowId?: string;
  taskId?: string;
  gatewayTaskId?: string;
  sessionId?: string;
  details?: unknown;
}

export interface ErrorLogFilter {
  limit?: number;
  source?: ErrorLogSource;
  workflowId?: string;
  taskId?: string;
}

const MAX_STRING_LEN = 600;
const MAX_DEPTH = 4;

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/^data:[^;]+;base64,/i.test(value)) {
      return `[data-url redacted, length=${value.length}]`;
    }
    return value.length > MAX_STRING_LEN ? `${value.slice(0, MAX_STRING_LEN)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map(item => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      out[k] = sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/**
 * 独立结构化错误日志（JSONL）：所有表单校验、MCP、网关与任务失败统一落盘，
 * 排查问题时直接读取本日志或 GET /api/logs/errors，无需翻找 LLM 对话文本。
 */
export class ErrorLogStore {
  private readonly filePath: string;
  private readonly maxEntries: number;

  constructor(filePath: string, maxEntries = 500) {
    this.filePath = filePath;
    this.maxEntries = maxEntries;
  }

  private readAll(): ErrorLogEntry[] {
    if (!existsSync(this.filePath)) return [];
    try {
      const content = readFileSync(this.filePath, 'utf8');
      const items: ErrorLogEntry[] = [];
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as ErrorLogEntry;
          if (parsed && typeof parsed.id === 'string' && typeof parsed.message === 'string') {
            items.push(parsed);
          }
        } catch {
          /* skip corrupted line */
        }
      }
      return items;
    } catch {
      return [];
    }
  }

  private writeAll(entries: ErrorLogEntry[]): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const body = entries.map(e => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
    writeFileSync(tmp, body, 'utf8');
    renameSync(tmp, this.filePath);
  }

  public record(input: Omit<ErrorLogEntry, 'id' | 'timestamp'>): ErrorLogEntry {
    const entry: ErrorLogEntry = {
      id: `err-${randomUUID().slice(0, 12)}`,
      timestamp: new Date().toISOString(),
      source: input.source,
      code: input.code,
      message: input.message,
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.gatewayTaskId ? { gatewayTaskId: input.gatewayTaskId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.details !== undefined ? { details: sanitizeValue(input.details) } : {}),
    };

    try {
      const current = this.readAll();
      current.push(entry);
      const trimmed = current.length > this.maxEntries
        ? current.slice(current.length - this.maxEntries)
        : current;
      this.writeAll(trimmed);
    } catch {
      /* never crash request path on log write error */
    }

    console.error(
      `[ERROR_LOG] source=${entry.source} code=${entry.code}` +
      `${entry.workflowId ? ` workflow=${entry.workflowId}` : ''}` +
      `${entry.taskId ? ` task=${entry.taskId}` : ''}` +
      ` msg=${entry.message}`,
    );
    return entry;
  }

  public list(filter: ErrorLogFilter = {}): ErrorLogEntry[] {
    const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
    const filtered = this.readAll().filter(entry => {
      if (filter.source && entry.source !== filter.source) return false;
      if (filter.workflowId && entry.workflowId !== filter.workflowId) return false;
      if (filter.taskId && entry.taskId !== filter.taskId) return false;
      return true;
    });
    return filtered.reverse().slice(0, limit);
  }

  public clear(): void {
    this.writeAll([]);
  }
}
