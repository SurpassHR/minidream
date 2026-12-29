import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorLogStore } from './error-log.js';

describe('ErrorLogStore', () => {
  let dir: string;
  let store: ErrorLogStore;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'minidream-errlog-'));
    store = new ErrorLogStore(path.join(dir, 'error-logs.jsonl'), 3);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('persists structured errors, redacts base64 data URLs, filters, and rotates at maxEntries', () => {
    store.record({
      source: 'mcp_form_validation',
      code: 'FORM_VALIDATION_FAILED',
      workflowId: 'moss-t2i',
      message: 'negative missing',
      details: { image: 'data:image/png;base64,AAAABBBBCCCCDDDD' },
    });
    store.record({
      source: 'task_queue',
      code: 'GATEWAY_TASK_FAILED',
      workflowId: 'krea2-t2i',
      taskId: 'task-1',
      message: 'boom 1',
    });
    store.record({
      source: 'task_queue',
      code: 'GATEWAY_TASK_FAILED',
      workflowId: 'moss-t2i',
      taskId: 'task-2',
      message: 'boom 2',
    });
    store.record({
      source: 'video_export',
      code: 'VIDEO_EXPORT_FAILED',
      message: 'ffmpeg failed',
    });

    const all = store.list();
    // rotated to keep newest 3 entries
    expect(all).toHaveLength(3);
    expect(all[0]?.code).toBe('VIDEO_EXPORT_FAILED');
    expect(all.some(e => e.code === 'FORM_VALIDATION_FAILED')).toBe(false);

    const byWorkflow = store.list({ workflowId: 'moss-t2i' });
    expect(byWorkflow).toHaveLength(1);
    expect(byWorkflow[0]?.taskId).toBe('task-2');

    // fresh store confirms JSONL persistence + data-url redaction
    const store2 = new ErrorLogStore(path.join(dir, 'redacted.jsonl'));
    store2.record({
      source: 'mcp_form_validation',
      code: 'FORM_VALIDATION_FAILED',
      message: 'bad',
      details: { preview: 'data:image/png;base64,ABCDEFGH' },
    });
    expect(JSON.stringify(store2.list()[0]?.details)).toContain('data-url redacted');

    store2.clear();
    expect(store2.list()).toEqual([]);
  });
});
