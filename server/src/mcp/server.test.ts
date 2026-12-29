import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TaskQueue } from '../tasks/queue.js';
import { configureGateway } from '../gateway.js';
import { invalidateModelCache } from '../workflow.js';
import { createMcpServer, type McpServerInstance } from './server.js';
import type { JsonRpcResponse } from './types.js';

let server: import('node:http').Server;
let taskQueue: TaskQueue;
let dir: string;
let mcp: McpServerInstance;

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await mcp.handleRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as JsonRpcResponse;
  const result = res.result as { content: Array<{ text?: string }>; isError?: boolean };
  return { text: result.content?.[0]?.text ?? '', isError: Boolean(result.isError) };
}

beforeAll(async () => {
  const { createServer } = await import('node:http');
  server = createServer((req, res) => {
    if (req.url === '/api/v1/workflows') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        workflows: [
          {
            id: 'krea2-t2i',
            kind: 'image',
            label: 'KREA2 T2I',
            description: '文生图',
            exposed: true,
            inputs: [
              { name: 'prompt', role: 'prompt', type: 'string', required: true, description: '正向提示词' },
              { name: 'width', role: 'width', type: 'integer', required: true, description: '宽度' },
              { name: 'seed', role: 'seed', type: 'integer', required: true },
              { name: 'steps', type: 'integer', default: 20, description: '步数' },
            ],
            defaults: { width: 1024, height: 1024 },
            output_modalities: ['image'],
          },
          {
            id: 'mmh3-fl2v',
            kind: 'video',
            label: 'Minimax-H3 FL2V',
            exposed: true,
            inputs: [
              { name: 'prompt', role: 'prompt', type: 'string', required: true },
              { name: 'image0', role: 'reference_image', type: 'file', media_kind: 'image', required: true },
            ],
            output_modalities: ['video'],
          },
        ],
      }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  configureGateway({ baseUrl: `http://127.0.0.1:${addr.port}` });
  invalidateModelCache();
  dir = mkdtempSync(join(tmpdir(), 'mcp-test-'));
  // autoStart:false 让任务停留在 queued，便于验证取消
  taskQueue = new TaskQueue({ dataFile: join(dir, 'tasks.json'), autoStart: false });
  mcp = createMcpServer({
    taskQueue,
    port: 0,
    gateway: {
      status: async () => ({ connected: true }),
      refreshModels: async () => ({ count: 2 }),
    },
  });
});

afterAll(async () => {
  mcp?.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
  await new Promise<void>(resolve => server.close(() => resolve()));
});

describe('Director MCP Server', () => {
  it('tools/list 暴露模型与生成工具，不再暴露提供商/导入工具', async () => {
    const res = (await mcp.handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as JsonRpcResponse;
    const names = ((res.result as { tools: Array<{ name: string }> }).tools).map(t => t.name);
    expect(names).toEqual(expect.arrayContaining([
      'workflow.list', 'workflow.skill', 'generation.submit', 'generation.status', 'generation.cancel',
      'canvas.list', 'canvas.run_node', 'gateway.status', 'gateway.models.refresh',
    ]));
    expect(names.some(n => n.startsWith('provider.') || n.startsWith('model.'))).toBe(false);
  });

  it('workflow.list 返回网关模型摘要', async () => {
    const { text, isError } = await call('workflow.list');
    expect(isError).toBe(false);
    const parsed = JSON.parse(text);
    expect(parsed.map((m: any) => m.id)).toEqual(['krea2-t2i', 'mmh3-fl2v']);
    expect(parsed[0].params.map((p: any) => p.id)).toEqual(['width', 'seed', 'steps']);
    expect(parsed[1].inputs.find((i: any) => i.id === 'image0')?.required).toBe(true);
  });

  it('workflow.skill 返回模型说明，未知模型报错', async () => {
    const { text, isError } = await call('workflow.skill', { workflowId: 'krea2-t2i' });
    expect(isError).toBe(false);
    expect(text).toContain('# KREA2 T2I');
    expect(text).toContain('steps');
    const missing = await call('workflow.skill', { workflowId: 'nope' });
    expect(missing.isError).toBe(true);
  });

  it('generation.submit 创建队列任务并返回 route', async () => {
    const { text, isError } = await call('generation.submit', {
      workflowId: 'krea2-t2i',
      prompt: 'a cat',
      params: { width: 1024, height: 1024, seed: 42, steps: 30 },
      sessionId: 'session-1',
    });
    expect(isError).toBe(false);
    const payload = JSON.parse(text);
    expect(payload.taskId).toBeTruthy();
    expect(payload.route.finalWorkflowId).toBe('krea2-t2i');
    const task = taskQueue.get(payload.taskId);
    expect(task?.status).toBe('queued');
    expect(task?.params).toEqual({ width: 1024, height: 1024, seed: 42, steps: 30 });
    expect(task?.sessionId).toBe('session-1');
  });

  it('generation.submit 拒绝缺少必填参数或参考图的提交', async () => {
    const missingParams = await call('generation.submit', {
      workflowId: 'krea2-t2i',
      prompt: 'a cat',
    });
    expect(missingParams.isError).toBe(true);
    expect(missingParams.text).toContain('缺少必填项');
    expect(missingParams.text).toContain('width');
    expect(missingParams.text).toContain('seed');

    const missingImages = await call('generation.submit', {
      workflowId: 'mmh3-fl2v',
      prompt: 'a cat running',
    });
    expect(missingImages.isError).toBe(true);
    expect(missingImages.text).toContain('缺少必填项');
    expect(missingImages.text).toContain('参考图');
  });

  it('generation.cancel 取消排队任务', async () => {
    const submit = await call('generation.submit', {
      workflowId: 'krea2-t2i',
      prompt: 'cancel me',
      params: { width: 1024, height: 1024, seed: 7 },
    });
    const { taskId } = JSON.parse(submit.text);
    const res = await call('generation.cancel', { taskId });
    expect(JSON.parse(res.text).canceled).toBe(true);
    expect(taskQueue.get(taskId)?.status).toBe('canceled');
  });

  it('gateway.status / gateway.models.refresh 可用', async () => {
    expect(JSON.parse((await call('gateway.status')).text).connected).toBe(true);
    expect(JSON.parse((await call('gateway.models.refresh')).text).count).toBe(2);
  });
});
