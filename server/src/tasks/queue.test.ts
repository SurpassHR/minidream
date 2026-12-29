import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DraftStore } from '../drafts.js';
import { TaskQueue, extractHistoryError, isOomError, resolveSessionAssetLabels, scaleResolution } from './queue.js';
import type { TaskItem } from './types.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'director-tasks-'));
  file = join(dir, 'tasks.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('extractHistoryError：ComfyUI 执行错误识别', () => {
  it('status=error 时返回 execution_error 消息', () => {
    const history = {
      status: {
        status_str: 'error',
        messages: [
          ['execution_start', {}],
          ['execution_error', { message: 'ValueError: height and width must be > 0' }],
        ],
      },
    };
    expect(extractHistoryError(history)).toBe('ComfyUI 执行出错：ValueError: height and width must be > 0');
  });

  it('status=success 或无状态时返回 null', () => {
    expect(extractHistoryError({ status: { status_str: 'success' } })).toBeNull();
    expect(extractHistoryError(undefined)).toBeNull();
    expect(extractHistoryError({})).toBeNull();
  });
});

describe('TaskQueue 基础功能与单测', () => {
  it('初始化时空文件返回空列表', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    expect(queue.list()).toEqual([]);
  });

  it('提交任务并落盘持久化', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const task = queue.submit({
      workflowId: 'image_krea2_turbo_t2i',
      prompt: 'a cinematic portrait of a cybernetic deer in neon forest',
    });

    expect(task.id).toBeTruthy();
    expect(task.status).toBe('queued');
    expect(task.type).toBe('image_generation');
    expect(task.stages.length).toBeGreaterThan(0);
    expect(queue.get(task.id)).toEqual(task);

    // 验证持久化重新加载
    const queue2 = new TaskQueue({ dataFile: file, autoStart: false });
    expect(queue2.get(task.id)).toEqual(task);
  });

  it('服务重启时将 running 状态任务恢复为 interrupted', () => {
    const initialData: TaskItem[] = [
      {
        id: 'task-running-1',
        type: 'image_generation',
        status: 'running',
        workflowId: 'image_krea2_turbo_t2i',
        prompt: 'test prompt',
        stages: [{ id: 'stage-1', name: 'Sampling', status: 'active', logs: [] }],
        createdAt: Date.now() - 1000,
        updatedAt: Date.now() - 500,
      },
      {
        id: 'task-queued-1',
        type: 'video_generation',
        status: 'queued',
        workflowId: 'video-minimax-h3-t2v',
        prompt: 'video prompt',
        stages: [{ id: 'stage-1', name: 'Pending', status: 'pending', logs: [] }],
        createdAt: Date.now() - 200,
        updatedAt: Date.now() - 200,
      },
    ];
    writeFileSync(file, JSON.stringify(initialData, null, 2), 'utf8');

    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const tasks = queue.list();
    const interruptedTask = tasks.find(t => t.id === 'task-running-1');
    const queuedTask = tasks.find(t => t.id === 'task-queued-1');

    expect(interruptedTask?.status).toBe('interrupted');
    expect(queuedTask?.status).toBe('queued');
  });

  it('任务取消：排队中任务可直接取消', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const task = queue.submit({
      workflowId: 'image_krea2_turbo_t2i',
      prompt: 'to be cancelled',
    });

    const cancelled = queue.cancel(task.id);
    expect(cancelled).toBe(true);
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
    const task = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'cancel me', sessionId: 'session-1' });
    await startedPromise;
    expect(queue.cancel(task.id)).toBe(true);
    release();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(queue.get(task.id)?.status).toBe('canceled');
  });

  it('可以在提交后绑定会话归属', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const task = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'bind later' });

    expect(queue.bindSession(task.id, 'session-1')).toBe(true);
    expect(queue.get(task.id)?.sessionId).toBe('session-1');
  });

  it('按 sessionId 批量取消未完成任务', () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: false });
    const task1 = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'one', sessionId: 'session-1' });
    const task2 = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'two', sessionId: 'session-1' });
    const task3 = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'three', sessionId: 'session-2' });

    const canceled = queue.cancelBySession('session-1');
    expect(canceled.map(t => t.id)).toEqual(expect.arrayContaining([task1.id, task2.id]));
    expect(queue.get(task1.id)?.status).toBe('canceled');
    expect(queue.get(task2.id)?.status).toBe('canceled');
    expect(queue.get(task3.id)?.status).toBe('queued');
  });

  it('订阅任务时能收到进度更新', async () => {
    const queue = new TaskQueue({ dataFile: file, autoStart: true, executor: async (_task, onProgress) => {
      onProgress({ stage: 'Sampling', step: 2, totalSteps: 4, progress: 50 });
      return { outputs: [] };
    }});
    const events: string[] = [];
    const task = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'progress' });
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
          url: '/comfyui/view?filename=result.png',
          filename: 'result.png',
          data: Buffer.from('local-image'),
          mime: 'image/png',
        }],
      }),
    });
    const task = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'save locally' });

    await new Promise<void>(resolve => {
      const check = () => queue.get(task.id)?.status === 'completed' ? resolve() : setTimeout(check, 10);
      check();
    });

    const result = queue.get(task.id);
    expect(result?.outputs?.[0]?.url).toMatch(/^\/api\/drafts\/draft-/);
    expect(draftStore.list()).toHaveLength(1);
    expect(result?.status).toBe('completed');
  });

  it('本地草稿保存失败时任务不能标记为完成', async () => {
    const draftStore = new DraftStore({ indexFile: join(dir, 'drafts.json'), outputDir: join(dir, 'drafts') });
    const originalSave = draftStore.saveFromBuffer.bind(draftStore);
    draftStore.saveFromBuffer = async () => { throw new Error('disk full'); };
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      drafts: draftStore,
      executor: async () => ({ outputs: [{ kind: 'image', url: '/comfyui/view?filename=result.png', filename: 'result.png', data: Buffer.from('x') }] }),
    });
    const task = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'fail save' });

    await new Promise<void>(resolve => {
      const check = () => queue.get(task.id)?.status === 'failed' ? resolve() : setTimeout(check, 10);
      check();
    });

    expect(queue.get(task.id)?.error).toContain('disk full');
    draftStore.saveFromBuffer = originalSave;
  });

  it('串行排队执行与事件触发', async () => {
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      executor: async (task, onProgress) => {
        onProgress({ stage: 'Sampling', step: 10, totalSteps: 20, progress: 50 });
        await new Promise(r => setTimeout(r, 50));
        return {
          outputs: [
            {
              kind: 'image',
              url: '/comfyui/view?filename=test.png',
              filename: 'test.png',
            },
          ],
        };
      },
    });

    const events: string[] = [];
    queue.on('task:change', t => {
      events.push(`${t.id}:${t.status}`);
    });

    const task1 = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'task 1' });
    const task2 = queue.submit({ workflowId: 'image_krea2_turbo_t2i', prompt: 'task 2' });

    // 等待两个任务全部完成
    await new Promise<void>(resolve => {
      const check = () => {
        const t1 = queue.get(task1.id);
        const t2 = queue.get(task2.id);
        if (t1?.status === 'completed' && t2?.status === 'completed') {
          resolve();
        } else {
          setTimeout(check, 20);
        }
      };
      check();
    });

    const finalT1 = queue.get(task1.id);
    const finalT2 = queue.get(task2.id);
    expect(finalT1?.status).toBe('completed');
    expect(finalT1?.outputs?.[0]?.filename).toBe('test.png');
    expect(finalT2?.status).toBe('completed');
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
          {
            role: 'user',
            content: '生成一张图',
          },
          {
            role: 'assistant',
            content: 'ok',
            tasks: [{
              id: 'task-a',
              workflowId: 'image_krea2_turbo_t2i',
              outputs: [
                { kind: 'image', filename: 'draft-aaa.png', url: '/api/drafts/draft-aaa/file' },
                { kind: 'image', filename: 'draft-aaa.png', url: '/api/drafts/draft-aaa/file' },
              ],
            }],
            stages: [{
              outputs: [
                { kind: 'video', filename: 'video-1.mp4', url: '/comfyui/view?filename=video-1.mp4' },
              ],
            }],
          },
        ],
      }],
      activeId: 'session-1',
    }), 'utf8');

    const map = resolveSessionAssetLabels(sessionsFile, 'session-1');
    // 同名 URL 去重：image1 指向第一个（也是唯一）图像产物
    expect(map.get('image1')?.filename).toBe('draft-aaa.png');
    expect(map.has('image2')).toBe(false);
    expect(map.get('video1')?.filename).toBe('video-1.mp4');
  });

  it('会话不存在或无 sessionsFile 时返回空映射', () => {
    expect(resolveSessionAssetLabels(undefined, 'session-x').size).toBe(0);
    expect(resolveSessionAssetLabels(join(dir, 'sessions.json'), 'session-x').size).toBe(0);
  });
});

describe('OOM 自动恢复辅助', () => {
  it('识别 CUDA OOM 错误并忽略普通错误', () => {
    expect(isOomError(new Error('ComfyUI 执行出错：CUDA out of memory. Tried to allocate 434 MiB'))).toBe(true);
    expect(isOomError(new Error('OutOfMemoryError'))).toBe(true);
    expect(isOomError(new Error('工作流校验失败'))).toBe(false);
  });

  it('降分辨率保持 64 对齐且不低于 256', () => {
    expect(scaleResolution({ width: 1024, height: 1024 }, 0.75)).toEqual({ width: 768, height: 768 });
    expect(scaleResolution({ width: 1024, height: 1024 }, 0.5)).toEqual({ width: 512, height: 512 });
    expect(scaleResolution({ width: 512, height: 512 }, 0.5)).toEqual({ width: 256, height: 256 });
  });
});

describe('跨模型切换自动释放显存', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'minidream-vram-switch-'));
    file = join(dir, 'tasks.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const waitDone = (queue: TaskQueue, ids: string[]) =>
    new Promise<void>(resolve => {
      const check = () => {
        if (ids.every(id => queue.get(id)?.status === 'completed')) resolve();
        else setTimeout(check, 10);
      };
      check();
    });

  it('连续执行同一模型时不释放显存', async () => {
    const freed: Array<string | undefined> = [];
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      vramSettleMs: 0,
      freeMemory: async baseUrl => { freed.push(baseUrl); },
      executor: async () => ({ outputs: [] }),
    });
    const t1 = queue.submit({ workflowId: 'model-a', prompt: '1' });
    const t2 = queue.submit({ workflowId: 'model-a', prompt: '2' });
    await waitDone(queue, [t1.id, t2.id]);
    expect(freed).toEqual([]);
  });

  it('同一提供商切换模型时自动释放显存并记录日志', async () => {
    const events: string[] = [];
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      vramSettleMs: 0,
      provider: () => ({
        baseUrl: 'http://127.0.0.1:8188',
        specs: async () => [],
        workflowJson: () => null,
        objectInfo: async () => ({}),
      }),
      freeMemory: async baseUrl => { events.push(`free:${baseUrl}`); },
      executor: async task => {
        events.push(`run:${task.workflowId}`);
        return { outputs: [] };
      },
    });
    const t1 = queue.submit({ workflowId: 'model-a', prompt: '1' });
    const t2 = queue.submit({ workflowId: 'model-b', prompt: '2' });
    await waitDone(queue, [t1.id, t2.id]);

    expect(events).toEqual(['run:model-a', 'free:http://127.0.0.1:8188', 'run:model-b']);
    const logs = (queue.get(t2.id)?.stages ?? []).flatMap(s => s.logs);
    expect(logs.some(log => log.includes('model-a') && log.includes('model-b') && log.includes('释放显存'))).toBe(true);
  });

  it('不同 ComfyUI 提供商地址独立追踪上次加载模型', async () => {
    const freed: Array<string | undefined> = [];
    const urls: Record<string, string> = {
      p1: 'http://127.0.0.1:8188',
      p2: 'http://127.0.0.1:8189',
    };
    const queue = new TaskQueue({
      dataFile: file,
      autoStart: true,
      vramSettleMs: 0,
      provider: pid => (urls[pid] ? {
        baseUrl: urls[pid]!,
        specs: async () => [],
        workflowJson: () => null,
        objectInfo: async () => ({}),
      } : undefined),
      freeMemory: async baseUrl => { freed.push(baseUrl); },
      executor: async () => ({ outputs: [] }),
    });
    const t1 = queue.submit({ providerId: 'p1', workflowId: 'model-a', prompt: '1' });
    const t2 = queue.submit({ providerId: 'p2', workflowId: 'model-b', prompt: '2' });
    const t3 = queue.submit({ providerId: 'p1', workflowId: 'model-c', prompt: '3' });
    await waitDone(queue, [t1.id, t2.id, t3.id]);

    expect(freed).toEqual(['http://127.0.0.1:8188']);
  });
});
