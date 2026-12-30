import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DraftStore } from '../drafts.js';
import { configureGateway } from '../gateway.js';
import { invalidateModelCache } from '../workflow.js';
import { TaskQueue, resolveSessionAssetLabels } from './queue.js';
import type { TaskItem } from './types.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'director-tasks-'));
  file = join(dir, 'tasks.json');
  invalidateModelCache();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const waitFor = (queue: TaskQueue, id: string, done = (t: TaskItem) => t.status === 'completed') =>
  new Promise<TaskItem>(resolve => {
    const check = () => {
      const task = queue.get(id);
      if (task && done(task)) resolve(task);
      else setTimeout(check, 10);
    };
    check();
  });

describe('TaskQueue 基础功能', () => {
  it('初始化时空文件返回空列表', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    expect(queue.list()).toEqual([]);
  });

  it('提交任务并落盘持久化', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const task = queue.submit({
      workflowId: 'krea2-t2i',
      prompt: 'a cinematic portrait of a cybernetic deer in neon forest',
    });

    expect(task.id).toBeTruthy();
    expect(task.status).toBe('queued');
    expect(task.stages.length).toBeGreaterThan(0);
    expect(queue.get(task.id)).toEqual(task);

    const queue2 = new TaskQueue({ dataFile: file, autoStart: false });
    expect(queue2.get(task.id)).toEqual(task);
  });

  it('服务重启时将 running 状态任务恢复为 interrupted', () => {
    const initialData: TaskItem[] = [
      {
        id: 'task-running-1',
        type: 'image_generation',
        status: 'running',
        workflowId: 'krea2-t2i',
        prompt: 'test prompt',
        stages: [{ id: 'stage-1', name: 'Sampling', status: 'active', logs: [] }],
        createdAt: Date.now() - 1000,
        updatedAt: Date.now() - 500,
      },
      {
        id: 'task-queued-1',
        type: 'video_generation',
        status: 'queued',
        workflowId: 'mmh3-fl2v',
        prompt: 'video prompt',
        stages: [{ id: 'stage-1', name: 'Pending', status: 'pending', logs: [] }],
        createdAt: Date.now() - 200,
        updatedAt: Date.now() - 200,
      },
    ];
    writeFileSync(file, JSON.stringify(initialData, null, 2), 'utf8');

    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const tasks = queue.list();
    expect(tasks.find(t => t.id === 'task-running-1')?.status).toBe('interrupted');
    expect(tasks.find(t => t.id === 'task-queued-1')?.status).toBe('queued');
  });

  it('任务取消：排队中任务可直接取消', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const task = queue.submit({ workflowId: 'krea2-t2i', prompt: 'to be cancelled' });
    expect(queue.cancel(task.id)).toBe(true);
    expect(queue.get(task.id)?.status).toBe('canceled');
  });

  it('运行中任务取消后 executor 返回也不会恢复为 completed', async () => {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    const releasePromise = new Promise<void>(resolve => { release = resolve; });
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      executor: async (_task, _onProgress, signal) => {
        started();
        await releasePromise;
        expect(signal?.aborted).toBe(true);
        return { outputs: [] };
      },
    });
    const task = queue.submit({ workflowId: 'krea2-t2i', prompt: 'cancel me', sessionId: 'session-1' });
    await startedPromise;
    expect(queue.cancel(task.id)).toBe(true);
    release();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(queue.get(task.id)?.status).toBe('canceled');
  });

  it('可以在提交后绑定会话归属并按会话批量取消', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const task1 = queue.submit({ workflowId: 'krea2-t2i', prompt: 'one', sessionId: 'session-1' });
    const task2 = queue.submit({ workflowId: 'krea2-t2i', prompt: 'two', sessionId: 'session-1' });
    const task3 = queue.submit({ workflowId: 'krea2-t2i', prompt: 'three', sessionId: 'session-2' });

    expect(queue.bindSession(task3.id, 'session-3')).toBe(true);
    expect(queue.get(task3.id)?.sessionId).toBe('session-3');

    const canceled = queue.cancelBySession('session-1');
    expect(canceled.map(t => t.id)).toEqual(expect.arrayContaining([task1.id, task2.id]));
    expect(queue.get(task1.id)?.status).toBe('canceled');
    expect(queue.get(task2.id)?.status).toBe('canceled');
    expect(queue.get(task3.id)?.status).toBe('queued');
  });

  it('订阅任务时能收到进度更新', async () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: true, executor: async (_task, onProgress) => {
      onProgress({ stage: '采样计算', step: 2, totalSteps: 4, progress: 50 });
      return { outputs: [] };
    }});
    const events: string[] = [];
    const task = queue.submit({ workflowId: 'krea2-t2i', prompt: 'progress' });
    const unsubscribe = queue.subscribeTask(task.id, event => events.push(event));
    await new Promise(resolve => setTimeout(resolve, 30));
    unsubscribe();
    expect(events).toContain('updated');
  });

  it('任务完成前将输出转存为本地草稿 URL', async () => {
    const draftStore = new DraftStore({ indexFile: join(dir, 'drafts.json'), outputDir: join(dir, 'drafts') });
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      drafts: draftStore,
      executor: async () => ({
        outputs: [{
          kind: 'image',
          url: 'https://example.invalid/result.png',
          filename: 'result.png',
          data: Buffer.from('local-image'),
          mime: 'image/png',
        }],
      }),
    });
    const task = queue.submit({ workflowId: 'krea2-t2i', prompt: 'save locally' });
    const result = await waitFor(queue, task.id);
    expect(result.outputs?.[0]?.url).toMatch(/^\/api\/drafts\/draft-/);
    expect(draftStore.list()).toHaveLength(1);
  });

  it('本地草稿保存失败时任务不能标记为完成', async () => {
    const draftStore = new DraftStore({ indexFile: join(dir, 'drafts.json'), outputDir: join(dir, 'drafts') });
    const originalSave = draftStore.saveFromBuffer.bind(draftStore);
    draftStore.saveFromBuffer = async () => { throw new Error('disk full'); };
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      drafts: draftStore,
      executor: async () => ({ outputs: [{ kind: 'image', url: '', filename: 'result.png', data: Buffer.from('x') }] }),
    });
    const task = queue.submit({ workflowId: 'krea2-t2i', prompt: 'fail save' });
    const result = await waitFor(queue, task.id, t => t.status === 'failed');
    expect(result.error).toContain('disk full');
    draftStore.saveFromBuffer = originalSave;
  });

  it('串行排队执行与事件触发', async () => {
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      executor: async (_task, onProgress) => {
        onProgress({ stage: '采样计算', step: 10, totalSteps: 20, progress: 50 });
        await new Promise(r => setTimeout(r, 30));
        return { outputs: [{ kind: 'image', url: '', filename: 'test.png' }] };
      },
    });
    const events: string[] = [];
    queue.on('task:change', t => events.push(`${t.id}:${t.status}`));
    const task1 = queue.submit({ workflowId: 'krea2-t2i', prompt: 'task 1' });
    const task2 = queue.submit({ workflowId: 'krea2-t2i', prompt: 'task 2' });
    const finalT1 = await waitFor(queue, task1.id);
    const finalT2 = await waitFor(queue, task2.id);
    expect(finalT1.outputs?.[0]?.filename).toBe('test.png');
    expect(finalT2.status).toBe('completed');
  });
});

describe('resolveSessionAssetLabels：@imageN/@videoN 标签解析', () => {
  it('按会话消息顺序累计 image/video 产物并命名（与前端 extractSessionAssets 同口径）', () => {
    const sessionsFile = join(dir, 'sessions.json');
    writeFileSync(sessionsFile, JSON.stringify({
      sessions: [{
        id: 'session-1',
        title: 't',
        createdAt: 1,
        updatedAt: 2,
        messages: [
          { role: 'user', content: '生成一张图' },
          {
            role: 'assistant',
            content: 'ok',
            tasks: [{
              id: 'task-a',
              workflowId: 'krea2-t2i',
              outputs: [
                { kind: 'image', filename: 'draft-aaa.png', url: '/api/drafts/draft-aaa/file' },
                { kind: 'image', filename: 'draft-aaa.png', url: '/api/drafts/draft-aaa/file' },
              ],
            }],
            stages: [{
              outputs: [
                { kind: 'video', filename: 'video-1.mp4', url: '/api/drafts/draft-bbb/file' },
              ],
            }],
          },
        ],
      }],
      activeId: 'session-1',
    }), 'utf8');

    const map = resolveSessionAssetLabels(sessionsFile, 'session-1');
    expect(map.get('image1')?.filename).toBe('draft-aaa.png');
    expect(map.has('image2')).toBe(false);
    expect(map.get('video1')?.filename).toBe('video-1.mp4');
  });

  it('会话不存在或无 sessionsFile 时返回空映射', () => {
    expect(resolveSessionAssetLabels(undefined, 'session-x').size).toBe(0);
    expect(resolveSessionAssetLabels(join(dir, 'sessions.json'), 'session-x').size).toBe(0);
  });
});

describe('TaskQueue 网关执行', () => {
  it('组装 inputs/files、订阅 SSE 并把网关产物落到本地草稿', async () => {
    const { createServer } = await import('node:http');
    const requests: Array<{ method: string; url: string; body: any }> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', c => (raw += c));
      req.on('end', () => {
        const url = req.url ?? '';
        const body = raw ? JSON.parse(raw) : undefined;
        requests.push({ method: req.method ?? '', url, body });
        if (url === '/api/v1/workflows') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            workflows: [{
              id: 'ref-model',
              kind: 'image',
              label: 'Ref Model',
              exposed: true,
              inputs: [
                { name: 'prompt', role: 'prompt', type: 'string', required: true },
                { name: 'image', role: 'reference_image', type: 'file', media_kind: 'image', required: true },
                { name: 'width', role: 'width', type: 'integer', default: 1024 },
                { name: 'height', role: 'height', type: 'integer', default: 1024 },
                { name: 'seed', role: 'seed', type: 'integer' },
                { name: 'steps', type: 'integer', default: 20 },
              ],
              output_modalities: ['image'],
            }],
          }));
          return;
        }
        if (url === '/api/v1/tasks' && req.method === 'POST') {
          res.statusCode = 202;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ id: 'gt-1', workflow_id: 'ref-model', status: 'queued' }));
          return;
        }
        if (url === '/api/v1/tasks/gt-1' || url === '/api/v1/tasks/gt-1/events') {
          res.setHeader('Content-Type', 'application/json');
          if (url.endsWith('/events')) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.write('event: progress\ndata: {"status":"running","progress":50,"step":10,"max_steps":20,"current_node_title":"KSampler"}\n\n');
            res.write('event: succeeded\ndata: {"status":"succeeded","progress":100}\n\n');
            res.end();
            return;
          }
          res.end(JSON.stringify({ id: 'gt-1', status: 'succeeded', outputs: [{ kind: 'image', filename: 'out.png', url: '/files/out.png' }] }));
          return;
        }
        if (url === '/files/out.png') {
          res.setHeader('Content-Type', 'image/png');
          res.end(Buffer.from('fake-png'));
          return;
        }
        res.statusCode = 404;
        res.end('not found');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    configureGateway({ baseUrl: `http://127.0.0.1:${addr.port}` });

    try {
      const draftStore = new DraftStore({ indexFile: join(dir, 'drafts.json'), outputDir: join(dir, 'drafts') });
      const queue = new TaskQueue({ dataFile: file, autoStart: true, drafts: draftStore });
      const task = queue.submit({
        workflowId: 'ref-model',
        prompt: 'a cat',
        images: ['data:image/png;base64,aGVsbG8='],
        ratio: '16:9',
        size: 1,
        params: {
          steps: 30,
          lora_overrides: [{ node: '308', row: 'lora_1', name: 'a.safetensors', strength: 0.5, enabled: true }],
        },
      });
      const result = await waitFor(queue, task.id);

      const createReq = requests.find(r => r.url === '/api/v1/tasks' && r.method === 'POST');
      expect(createReq?.body.workflow_id).toBe('ref-model');
      expect(createReq?.body.inputs.prompt).toBe('a cat');
      expect(createReq?.body.inputs.steps).toBe(30);
      expect(createReq?.body.inputs.width).toBeGreaterThan(createReq?.body.inputs.height);
      expect(typeof createReq?.body.inputs.seed).toBe('number');
      expect(createReq?.body.files.image).toEqual(['data:image/png;base64,aGVsbG8=']);
      expect(createReq?.body.inputs.lora_overrides).toBeUndefined();
      expect(createReq?.body.lora_overrides).toEqual([{ node: '308', row: 'lora_1', name: 'a.safetensors', strength: 0.5, enabled: true }]);
      expect(result.status).toBe('completed');
      expect(result.outputs?.[0]?.url).toMatch(/^\/api\/drafts\/draft-/);
      expect(draftStore.list()).toHaveLength(1);
      expect(result.generationParams?.steps).toBe(30);
      expect(requests.some(r => r.url === '/api/v1/tasks/gt-1/events')).toBe(true);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('网关任务失败时透传错误信息并标记 failed', async () => {
    const { createServer } = await import('node:http');
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', c => (raw += c));
      req.on('end', () => {
        const url = req.url ?? '';
        res.setHeader('Content-Type', 'application/json');
        if (url === '/api/v1/workflows') {
          res.end(JSON.stringify({ workflows: [{ id: 'm', kind: 'image', label: 'M', exposed: true, inputs: [{ name: 'prompt', role: 'prompt', type: 'string', required: true }], output_modalities: ['image'] }] }));
          return;
        }
        if (url === '/api/v1/tasks' && req.method === 'POST') {
          res.statusCode = 202;
          res.end(JSON.stringify({ id: 'gt-fail', status: 'queued' }));
          return;
        }
        if (url === '/api/v1/tasks/gt-fail/events') {
          res.setHeader('Content-Type', 'text/event-stream');
          res.write('event: failed\ndata: {"status":"failed","error_message":"采样崩溃"}\n\n');
          res.end();
          return;
        }
        if (url === '/api/v1/tasks/gt-fail') {
          res.end(JSON.stringify({ id: 'gt-fail', status: 'failed', error: { message: '采样崩溃' } }));
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    configureGateway({ baseUrl: `http://127.0.0.1:${addr.port}` });
    invalidateModelCache();
    try {
      const queue = new TaskQueue({ dataFile: file, autoStart: true });
      const task = queue.submit({ workflowId: 'm', prompt: 'boom' });
      const result = await waitFor(queue, task.id, t => t.status === 'failed');
      expect(result.error).toContain('采样崩溃');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('保留必填非主文本输入（如 negative）的空字符串并兜底发送给网关', async () => {
    const { createServer } = await import('node:http');
    let submittedBody: any = null;
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', c => (raw += c));
      req.on('end', () => {
        const url = req.url ?? '';
        res.setHeader('Content-Type', 'application/json');
        if (url === '/api/v1/workflows') {
          res.end(JSON.stringify({
            workflows: [{
              id: 'moss-t2i',
              kind: 'image',
              label: 'Moss T2I',
              exposed: true,
              inputs: [
                { name: 'prompt', role: 'prompt', type: 'string', required: true },
                { name: 'negative', role: 'negative', type: 'string', required: true },
              ],
              output_modalities: ['image'],
            }],
          }));
          return;
        }
        if (url === '/api/v1/tasks' && req.method === 'POST') {
          submittedBody = JSON.parse(raw);
          res.statusCode = 202;
          res.end(JSON.stringify({ id: 'gt-neg', status: 'queued' }));
          return;
        }
        if (url === '/api/v1/tasks/gt-neg/events') {
          res.setHeader('Content-Type', 'text/event-stream');
          res.write('event: succeeded\ndata: {"status":"succeeded","outputs":[]}\n\n');
          res.end();
          return;
        }
        if (url === '/api/v1/tasks/gt-neg') {
          res.end(JSON.stringify({ id: 'gt-neg', status: 'succeeded', outputs: [] }));
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    configureGateway({ baseUrl: `http://127.0.0.1:${addr.port}` });
    invalidateModelCache();
    try {
      const queue = new TaskQueue({ dataFile: file, autoStart: true });
      const task = queue.submit({ workflowId: 'moss-t2i', prompt: 'hello', params: { negative: '' } });
      await waitFor(queue, task.id, t => t.status === 'completed');
      expect(submittedBody?.inputs).toHaveProperty('negative', '');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('服务重启后主动同步已有网关任务并拉取已完成产物（不重复创建网关任务）', async () => {
    const { createServer } = await import('node:http');
    const requests: Array<{ method: string; url: string }> = [];
    const server = createServer((req, res) => {
      const url = req.url ?? '';
      requests.push({ method: req.method ?? '', url });
      if (url === '/api/v1/tasks/gt-done') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          id: 'gt-done',
          workflow_id: 'm',
          status: 'succeeded',
          outputs: [{ kind: 'image', filename: 'done.png', url: '/files/done.png' }],
        }));
        return;
      }
      if (url === '/files/done.png') {
        res.setHeader('Content-Type', 'image/png');
        res.end(Buffer.from('done-image'));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    configureGateway({ baseUrl: `http://127.0.0.1:${addr.port}` });
    invalidateModelCache();

    const persisted: TaskItem[] = [{
      id: 'task-recover-1',
      type: 'image_generation',
      status: 'running',
      workflowId: 'm',
      prompt: 'recover me',
      gatewayTaskId: 'gt-done',
      stages: [
        { id: 'stage-prepare', name: '准备中', status: 'completed', logs: [] },
        { id: 'stage-queue', name: '排队中', status: 'completed', logs: [] },
        { id: 'stage-sampling', name: '采样计算', status: 'active', progress: 50, logs: [] },
        { id: 'stage-export', name: '导出产物', status: 'pending', logs: [] },
      ],
      createdAt: 1000,
      updatedAt: 2000,
    }];
    writeFileSync(file, JSON.stringify(persisted, null, 2), 'utf8');

    try {
      const draftStore = new DraftStore({ indexFile: join(dir, 'drafts.json'), outputDir: join(dir, 'drafts') });
      const queue = new TaskQueue({ dataFile: file, autoStart: false, drafts: draftStore });
      expect(queue.get('task-recover-1')?.status).toBe('interrupted');
      queue.recoverPersistedTasks();
      const result = await waitFor(queue, 'task-recover-1');
      expect(result.status).toBe('completed');
      expect(result.gatewayTaskId).toBe('gt-done');
      expect(result.outputs?.[0]?.url).toMatch(/^\/api\/drafts\/draft-/);
      expect(result.stages.every(stage => stage.status === 'completed')).toBe(true);
      expect(requests.some(r => r.url === '/api/v1/tasks' && r.method === 'POST')).toBe(false);
      expect(requests.some(r => r.url === '/api/v1/tasks/gt-done')).toBe(true);
      expect(draftStore.list()).toHaveLength(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('服务重启后无网关任务 ID 的中断任务明确标记失败而非保持卡住', () => {
    const persisted: TaskItem[] = [{
      id: 'task-orphan-1',
      type: 'image_generation',
      status: 'running',
      workflowId: 'm',
      prompt: 'orphan',
      stages: [{ id: 'stage-sampling', name: '采样计算', status: 'active', logs: [] }],
      createdAt: 1000,
      updatedAt: 2000,
    }];
    writeFileSync(file, JSON.stringify(persisted, null, 2), 'utf8');
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    queue.recoverPersistedTasks();
    const task = queue.get('task-orphan-1')!;
    expect(task.status).toBe('failed');
    expect(task.error).toContain('服务重启');
  });
});
