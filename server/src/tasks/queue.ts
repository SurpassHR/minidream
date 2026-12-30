import EventEmitter from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TaskItem, TaskOutput, TaskOutputCandidate, TaskStage, TaskStatus, TaskSubmitInput, TaskType } from './types.js';
import { inferMimeType, type DraftStore } from '../drafts.js';
import { getCachedWorkflow, getWorkflows, type WorkflowSpec } from '../workflow.js';
import { computeResolution } from '../resolution.js';
import { readSettings } from '../settings.js';
import { readPromptStore } from '../prompts.js';
import { readSessions } from '../sessions.js';
import { buildGenerationMetadata } from '../image-metadata.js';
import type { ErrorLogStore } from '../error-log.js';
import {
  cancelGatewayTask,
  createGatewayTask,
  downloadGatewayFile,
  GatewayError,
  getGatewayTask,
  streamGatewayTaskEvents,
  type GatewayTask,
  type GatewayTaskEvent,
} from '../gateway.js';

/**
 * 会话素材标签 → 真实产物 的映射：与前端 extractSessionAssets 同口径，
 * 按会话消息顺序累计 image/video 产物并命名为 image1/image2/video1/video2…。
 * 用于把 Agent 误传的 `@imageN`/`@videoN` 标签解析为真实文件。
 */
export function resolveSessionAssetLabels(
  sessionsFile: string | undefined,
  sessionId: string | undefined,
): Map<string, TaskOutput> {
  const map = new Map<string, TaskOutput>();
  if (!sessionsFile || !sessionId) return map;
  let file;
  try {
    file = readSessions(sessionsFile);
  } catch {
    return map;
  }
  const session = file.sessions.find(s => s.id === sessionId);
  if (!session) return map;
  const counts: Record<'image' | 'video', number> = { image: 0, video: 0 };
  const seen = new Set<string>();
  const collect = (output: TaskOutput | undefined) => {
    if (!output || (output.kind !== 'image' && output.kind !== 'video') || !output.url || seen.has(output.url)) return;
    seen.add(output.url);
    counts[output.kind] += 1;
    map.set(`${output.kind}${counts[output.kind]}`, output);
  };
  for (const msg of session.messages) {
    for (const task of (msg.tasks ?? []) as Array<{ outputs?: TaskOutput[] }>) {
      for (const output of task.outputs ?? []) collect(output);
    }
    for (const stage of (msg.stages ?? []) as Array<{ outputs?: TaskOutput[] }>) {
      for (const output of stage.outputs ?? []) collect(output);
    }
  }
  return map;
}

export interface ProgressUpdate {
  stage?: string;
  step?: number;
  totalSteps?: number;
  progress?: number;
  log?: string;
}

export type TaskExecutor = (
  task: TaskItem,
  onProgress: (update: ProgressUpdate) => void,
  signal?: AbortSignal,
) => Promise<{ outputs?: TaskOutputCandidate[] }>;

export interface TaskQueueOptions {
  dataFile: string;
  settingsFile?: string;
  promptsFile?: string;
  /** 会话存储文件；提供后支持把 @imageN/@videoN 标签解析为会话历史中的真实产物 */
  sessionsFile?: string;
  drafts?: DraftStore;
  /** 聊天素材落地目录（/api/chat 上传的参考图/视频），用于解析 Agent 传入的素材文件名 */
  mediaDir?: string;
  errorLog?: ErrorLogStore;
  autoStart?: boolean;
  executor?: TaskExecutor;
}

function mimeForName(name: string, kind: 'image' | 'video' | 'audio' = 'image'): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (kind === 'video') return 'video/mp4';
  if (kind === 'audio') return 'audio/wav';
  return 'image/png';
}

/** 把网关/ComfyUI 原始错误压缩成用户可读的一句话（去掉大段张量/节点 JSON dump） */
export function formatGenerationError(raw: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return '生成失败';
  const exMsg = /exception_message:\s*([\s\S]*?)\s+exception_type:/.exec(text);
  if (exMsg?.[1]) {
    const exType = /exception_type:\s*([^\s]+)/.exec(text)?.[1];
    const nodeType = /node_type:\s*([^\s]+)/.exec(text)?.[1];
    const nodeId = /node_id:\s*([^\s]+)/.exec(text)?.[1];
    const message = exMsg[1].trim();
    return `ComfyUI 执行出错：${message}${exType ? `（${exType}）` : ''}${nodeType ? ` @ ${nodeType}${nodeId ? ` #${nodeId}` : ''}` : ''}`;
  }
  if (text.startsWith('ComfyUI /prompt HTTP 400:')) {
    const json = text.slice('ComfyUI /prompt HTTP 400:'.length).trim();
    try {
      const body = JSON.parse(json) as any;
      const err = body?.error;
      if (err?.message) {
        const details = typeof err.details === 'string' && err.details.trim() ? `：${err.details.trim().slice(0, 300)}` : '';
        return `工作流校验失败：${err.message}${details}`;
      }
    } catch {
      /* 非 JSON 响应 */
    }
  }
  return text.length > 800 ? `${text.slice(0, 800)}…` : text;
}

function toDataUrl(data: Buffer, mime: string): string {
  return `data:${mime};base64,${data.toString('base64')}`;
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

export class TaskQueue extends EventEmitter {
  private dataFile: string;
  private settingsFile?: string;
  private promptsFile?: string;
  private sessionsFile?: string;
  private drafts?: DraftStore;
  private mediaDir?: string;
  private errorLog?: ErrorLogStore;
  private tasks: Map<string, TaskItem> = new Map();
  private isProcessing = false;
  private customExecutor?: TaskExecutor;
  private currentAbortController?: AbortController;
  private currentGatewayTaskId?: string;
  private lastTimestamp = 0;

  constructor(options: TaskQueueOptions) {
    super();
    this.dataFile = options.dataFile;
    this.settingsFile = options.settingsFile;
    this.promptsFile = options.promptsFile;
    this.sessionsFile = options.sessionsFile;
    this.drafts = options.drafts;
    this.mediaDir = options.mediaDir;
    this.errorLog = options.errorLog;
    this.customExecutor = options.executor;

    this.loadFromDisk();
    if (options.autoStart !== false) {
      this.processNext();
    }
  }

  private loadFromDisk(): void {
    if (!existsSync(this.dataFile)) {
      return;
    }
    try {
      const content = readFileSync(this.dataFile, 'utf8');
      const list = JSON.parse(content);
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === 'object' && item.id) {
            const task: TaskItem = {
              ...item,
              providerId: typeof item.providerId === 'string' && item.providerId ? item.providerId : 'default',
              status: item.status === 'running' ? 'interrupted' : item.status,
              outputs: Array.isArray(item.outputs)
                ? item.outputs.map((output: TaskOutput) => ({
                  ...output,
                  kind: output.kind === 'image' && inferMimeType(output.filename)?.startsWith('video/')
                    ? 'video'
                    : output.kind,
                }))
                : item.outputs,
            };
            this.tasks.set(task.id, task);
            this.lastTimestamp = Math.max(this.lastTimestamp, task.createdAt, task.updatedAt);
          }
        }
      }
    } catch {
      // 容错处理
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.dataFile), { recursive: true });
      const tmp = `${this.dataFile}.tmp`;
      const list = Array.from(this.tasks.values());
      writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
      renameSync(tmp, this.dataFile);
    } catch {
      // 忽略持久化临时异常
    }
  }

  private nextTimestamp(): number {
    this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1);
    return this.lastTimestamp;
  }

  private inferTaskType(workflowId: string, spec?: WorkflowSpec): TaskType {
    if (spec?.outputs.some(o => o.kind === 'video')) return 'video_generation';
    if (workflowId.toLowerCase().includes('video') || workflowId.toLowerCase().includes('h3')) {
      return 'video_generation';
    }
    return 'image_generation';
  }

  public submit(input: TaskSubmitInput): TaskItem {
    const id = `task-${randomUUID().slice(0, 8)}`;
    const now = this.nextTimestamp();
    const spec = getCachedWorkflow(input.workflowId);
    const type = input.type || this.inferTaskType(input.workflowId, spec);

    const initialStages: TaskStage[] = [
      { id: 'stage-prepare', name: '准备中', status: 'active', logs: ['任务已提交'] },
      { id: 'stage-queue', name: '排队中', status: 'pending', logs: [] },
      { id: 'stage-sampling', name: '采样计算', status: 'pending', logs: [] },
      { id: 'stage-export', name: '导出产物', status: 'pending', logs: [] },
    ];

    const task: TaskItem = {
      id,
      type,
      status: 'queued',
      workflowId: input.workflowId,
      providerId: 'default',
      prompt: input.prompt,
      images: input.images,
      videos: input.videos,
      imageUploads: input.imageUploads,
      videoUploads: input.videoUploads,
      params: input.params,
      inputValues: input.inputValues,
      files: input.files,
      sessionId: input.sessionId,
      ratio: input.ratio,
      size: input.size,
      stages: initialStages,
      createdAt: now,
      updatedAt: now,
    };

    this.tasks.set(id, task);
    this.persist();
    this.emit('task:change', task);

    setImmediate(() => this.processNext());

    return task;
  }

  public get(id: string): TaskItem | undefined {
    return this.tasks.get(id);
  }

  public getTask(id: string): TaskItem | undefined {
    return this.get(id);
  }

  /** 在 Agent 工具返回任务 ID 后补充会话归属。 */
  public bindSession(id: string, sessionId: string): boolean {
    const task = this.tasks.get(id);
    if (!task || task.status !== 'queued' && task.status !== 'running') return false;
    task.sessionId = sessionId;
    task.updatedAt = this.nextTimestamp();
    this.persist();
    this.emit('task:change', task);
    return true;
  }

  /** 任务提交后补充生成偏好（比例/尺寸），执行时换算为分辨率。 */
  public setGenPrefs(id: string, ratio?: string, size?: number): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    task.ratio = ratio;
    task.size = size;
    task.updatedAt = this.nextTimestamp();
    this.persist();
    this.emit('task:change', task);
    return true;
  }

  public list(): TaskItem[] {
    return Array.from(this.tasks.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  public listTasks(): TaskItem[] {
    return this.list();
  }

  public cancel(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;

    if (task.status === 'queued') {
      task.status = 'canceled';
      task.updatedAt = this.nextTimestamp();
      this.persist();
      this.emit('task:change', task);
      return true;
    }

    if (task.status === 'running') {
      task.status = 'canceled';
      task.updatedAt = this.nextTimestamp();
      if (this.currentAbortController) {
        this.currentAbortController.abort();
      }
      if (this.currentGatewayTaskId) {
        cancelGatewayTask(this.currentGatewayTaskId).catch(() => undefined);
      }
      this.persist();
      this.emit('task:change', task);
      return true;
    }

    return false;
  }

  public cancelTask(id: string): TaskItem | undefined {
    const task = this.get(id);
    if (!task) return undefined;
    this.cancel(id);
    return this.get(id);
  }

  /** 取消某个会话下所有排队中或运行中的任务。 */
  public cancelBySession(sessionId: string): TaskItem[] {
    return this.list()
      .filter(task => task.sessionId === sessionId && (task.status === 'queued' || task.status === 'running'))
      .map(task => {
        this.cancel(task.id);
        return this.get(task.id)!;
      });
  }

  public subscribeTask(
    id: string,
    listener: (event: 'updated' | 'completed' | 'failed' | 'canceled', task: TaskItem) => void,
  ): () => void {
    const handler = (task: TaskItem) => {
      if (task.id !== id) return;
      if (task.status === 'completed') {
        listener('completed', task);
      } else if (task.status === 'failed') {
        listener('failed', task);
      } else if (task.status === 'canceled') {
        listener('canceled', task);
      } else {
        listener('updated', task);
      }
    };
    this.on('task:change', handler);
    this.on('task:progress', handler);
    return () => {
      this.off('task:change', handler);
      this.off('task:progress', handler);
    };
  }

  private updateTask(id: string, updater: (task: TaskItem) => void): TaskItem | undefined {
    const task = this.tasks.get(id);
    if (!task) return undefined;
    updater(task);
    task.updatedAt = this.nextTimestamp();
    this.persist();
    this.emit('task:change', task);
    return task;
  }

  private async processNext(): Promise<void> {
    if (this.isProcessing) return;

    const nextTask = Array.from(this.tasks.values())
      .filter(t => t.status === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt)[0];

    if (!nextTask) return;

    this.isProcessing = true;
    this.currentAbortController = new AbortController();

    this.updateTask(nextTask.id, t => {
      t.status = 'running';
      if (t.stages[0]) t.stages[0].status = 'completed';
      if (t.stages[1]) t.stages[1].status = 'active';
    });
    console.log(
      `[task:${nextTask.id}] 开始执行 workflowId=${nextTask.workflowId} type=${nextTask.type} ` +
        `images=${nextTask.images?.length ?? 0} videos=${nextTask.videos?.length ?? 0} ` +
        `prompt=${(nextTask.prompt || '').slice(0, 300)}`,
    );

    try {
      if (this.customExecutor) {
        const res = await this.customExecutor(
          nextTask,
          progress => {
            this.handleProgress(nextTask.id, progress);
          },
          this.currentAbortController.signal,
        );

        if (this.tasks.get(nextTask.id)?.status === 'canceled') {
          return;
        }

        const outputs = await this.persistOutputs(nextTask.id, res.outputs);
        this.updateTask(nextTask.id, t => {
          t.status = 'completed';
          t.outputs = outputs;
          t.stages.forEach(s => (s.status = 'completed'));
        });
      } else {
        await this.executeGatewayTask(nextTask, this.currentAbortController.signal);
      }
    } catch (err: any) {
      if (this.tasks.get(nextTask.id)?.status === 'canceled') {
        return;
      }
      console.error(`[task:${nextTask.id}] 任务执行失败 workflowId=${nextTask.workflowId} type=${nextTask.type}`);
      console.error(`[task:${nextTask.id}] 错误:`, err);
      this.errorLog?.record({
        source: 'task_queue',
        code: 'GATEWAY_TASK_FAILED',
        workflowId: nextTask.workflowId,
        taskId: nextTask.id,
        gatewayTaskId: this.currentGatewayTaskId,
        sessionId: nextTask.sessionId,
        message: err?.message || String(err),
        details: {
          params: nextTask.generationParams ?? nextTask.params,
          imageCount: nextTask.images?.length ?? 0,
          videoCount: nextTask.videos?.length ?? 0,
        },
      });
      this.updateTask(nextTask.id, t => {
        t.status = 'failed';
        t.error = err?.message || String(err);
        const lastActive = t.stages.find(s => s.status === 'active');
        if (lastActive) {
          lastActive.status = 'failed';
          lastActive.logs.push(`错误: ${t.error}`);
        }
      });
    } finally {
      this.isProcessing = false;
      this.currentAbortController = undefined;
      this.currentGatewayTaskId = undefined;
      setImmediate(() => this.processNext());
    }
  }

  private handleProgress(taskId: string, progress: ProgressUpdate): void {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'running') return;

    if (progress.stage) {
      const stageObj = task.stages.find(s => s.name === progress.stage || s.id.includes(progress.stage!));
      if (stageObj) {
        stageObj.status = 'active';
        if (progress.step !== undefined) stageObj.step = progress.step;
        if (progress.totalSteps !== undefined) stageObj.totalSteps = progress.totalSteps;
        if (progress.progress !== undefined) stageObj.progress = progress.progress;
        if (progress.log) stageObj.logs.push(progress.log);
      }
    }

    task.updatedAt = this.nextTimestamp();
    this.persist();
    this.emit('task:progress', task);
  }

  private resolveMediaRef(
    raw: string,
    kind: 'image' | 'video',
    task: TaskItem,
    sessionLabels: Map<string, TaskOutput>,
  ): Promise<string | null> | string | null {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) return null;
    if (/^data:/i.test(trimmed)) return trimmed;

    const readLocal = (file: string, fallbackName: string): string | null => {
      try {
        if (!existsSync(file)) return null;
        return toDataUrl(readFileSync(file), mimeForName(fallbackName, kind));
      } catch {
        return null;
      }
    };

    // 会话素材标签 @imageN / @videoN
    if (/^@?(image|video)\d+$/i.test(trimmed)) {
      const key = trimmed.replace(/^@/, '').toLowerCase();
      const output = sessionLabels.get(key);
      if (!output) return null;
      const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(output.url ?? '');
      if (draftMatch?.[1]) {
        const draftPath = this.drafts?.filePath(draftMatch[1]);
        if (draftPath) return readLocal(draftPath, output.filename);
      }
      if (this.mediaDir) {
        const local = join(this.mediaDir, basename(output.filename));
        const data = readLocal(local, output.filename);
        if (data) return data;
      }
      return null;
    }

    // 草稿文件 URL
    const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(trimmed);
    if (draftMatch?.[1]) {
      const draftPath = this.drafts?.filePath(draftMatch[1]);
      if (draftPath) return readLocal(draftPath, `${draftMatch[1]}.png`);
      return null;
    }

    // 聊天素材目录中的文件名（Agent 传入的已上传素材文件名）
    if (this.mediaDir && !trimmed.includes('/') && !/^https?:\/\//i.test(trimmed)) {
      const data = readLocal(join(this.mediaDir, trimmed), trimmed);
      if (data) return data;
    }

    // 本地文件路径
    if (trimmed.startsWith('/') || trimmed.startsWith('./')) {
      return readLocal(trimmed, trimmed);
    }

    // 远程 URL 直接交给网关抓取
    if (/^https?:\/\//i.test(trimmed)) return trimmed;

    return null;
  }

  private async executeGatewayTask(task: TaskItem, signal: AbortSignal): Promise<void> {
    if (task.gatewayTaskId) {
      await this.resumeGatewayTask(task, task.gatewayTaskId, signal);
      return;
    }
    const specs = await getWorkflows();
    let spec = specs.find(s => s.id === task.workflowId);
    if (!spec) {
      spec = (await getWorkflows({ force: true })).find(s => s.id === task.workflowId);
    }
    if (!spec) {
      throw new Error(`网关未暴露模型：${task.workflowId}`);
    }

    const addLog = (text: string, stageId = 'stage-prepare') => {
      this.updateTask(task.id, t => {
        const stage = t.stages.find(s => s.id === stageId) ?? t.stages.find(s => s.status === 'active');
        if (stage && !stage.logs.includes(text)) stage.logs.push(text);
      });
    };

    // 1. 参考素材 → data URL / URL，按模型 file 输入槽位顺序填槽
    const sessionLabels = resolveSessionAssetLabels(this.sessionsFile, task.sessionId);
    const files: Record<string, string[]> = { ...(task.files ?? {}) };

    const imageInputs = spec.inputs.filter(i => i.kind === 'image');
    const videoInputs = spec.inputs.filter(i => i.kind === 'video');

    const resolvedImages: Array<string | null> = task.images
      ? await Promise.all(task.images.map(v => this.resolveMediaRef(String(v), 'image', task, sessionLabels)))
      : [];
    const resolvedVideos: Array<string | null> = task.videos
      ? await Promise.all(task.videos.map(v => this.resolveMediaRef(String(v), 'video', task, sessionLabels)))
      : [];
    const imageItems: string[] = [];
    for (let i = 0; i < Math.max(task.imageUploads?.length ?? 0, resolvedImages.length); i++) {
      const raw = task.imageUploads?.[i]?.dataUrl ?? resolvedImages[i] ?? null;
      if (!raw) continue;
      const local = /^data:/i.test(raw) ? raw : this.resolveMediaRef(raw, 'image', task, sessionLabels);
      const final = await local;
      if (final) imageItems.push(final);
    }
    const videoItems: string[] = [];
    for (let i = 0; i < Math.max(task.videoUploads?.length ?? 0, resolvedVideos.length); i++) {
      const raw = task.videoUploads?.[i]?.dataUrl ?? resolvedVideos[i] ?? null;
      if (!raw) continue;
      const local = /^data:/i.test(raw) ? raw : this.resolveMediaRef(raw, 'video', task, sessionLabels);
      const final = await local;
      if (final) videoItems.push(final);
    }

    // 普通 file 槽位按顺序一张图一个槽位；file_list 槽位接收所有剩余素材（如 ref2v 的多参考图 images）
    let imageCursor = 0;
    for (const input of imageInputs) {
      if (files[input.id]?.length) continue;
      if (input.type === 'file_list') {
        const rest = imageItems.slice(imageCursor);
        if (rest.length) {
          files[input.id] = rest;
          imageCursor = imageItems.length;
        }
      } else if (imageCursor < imageItems.length) {
        files[input.id] = [imageItems[imageCursor]!];
        imageCursor += 1;
      }
    }
    let videoCursor = 0;
    for (const input of videoInputs) {
      if (files[input.id]?.length) continue;
      if (input.type === 'file_list') {
        const rest = videoItems.slice(videoCursor);
        if (rest.length) {
          files[input.id] = rest;
          videoCursor = videoItems.length;
        }
      } else if (videoCursor < videoItems.length) {
        files[input.id] = [videoItems[videoCursor]!];
        videoCursor += 1;
      }
    }

    // 2. 组装 inputs：默认值 ← 显式参数 ← 提示词 / 分辨率 / 种子
    const inputNames = new Set([...imageInputs.map(i => i.id), ...videoInputs.map(i => i.id)]);
    const inputs: Record<string, unknown> = {};
    let loraOverrides: Array<Record<string, unknown>> | undefined;

    for (const p of spec.params) {
      if (p.default !== undefined && p.default !== null) inputs[p.id] = p.default;
    }
    for (const inp of spec.inputs) {
      if (inp.kind !== 'text') continue;
      if (inp.defaultValue !== undefined && inp.defaultValue !== null) inputs[inp.id] = inp.defaultValue;
    }
    const absorbOverrides = (source: Record<string, unknown> | undefined) => {
      if (!source) return;
      for (const [key, value] of Object.entries(source)) {
        if (key === 'lora_overrides') {
          if (Array.isArray(value)) loraOverrides = value as Array<Record<string, unknown>>;
          continue;
        }
        if (!inputNames.has(key) && value !== undefined) inputs[key] = value;
      }
    };
    absorbOverrides(task.inputValues);
    absorbOverrides(task.params);

    const primaryPromptInput = spec.inputs.find(i => i.kind === 'text' && i.primary)
      ?? spec.inputs.find(i => i.kind === 'text' && (i.id === 'prompt'));
    if (primaryPromptInput && task.prompt && task.prompt.trim()) {
      inputs[primaryPromptInput.id] = task.prompt;
    } else if (task.prompt && task.prompt.trim() && !('prompt' in inputs) && !spec.inputs.some(i => i.kind === 'text' && i.id === 'prompt')) {
      // 模型没有 prompt 输入时不强行注入
    }

    // 按模型配置的默认提示词：正向默认词/风格词与负向默认词在提交前合并进 inputs
    const modelDefaults = this.promptsFile ? readPromptStore(this.promptsFile).modelDefaults[spec.id] : undefined;
    if (modelDefaults) {
      const promptKey = primaryPromptInput?.id ?? (spec.inputs.some(i => i.kind === 'text' && i.id === 'prompt') ? 'prompt' : undefined);
      if (promptKey && (modelDefaults.positive || modelDefaults.style)) {
        const base = typeof inputs[promptKey] === 'string' ? inputs[promptKey].trim() : '';
        const parts = [modelDefaults.positive, base, modelDefaults.style].map(v => (v ?? '').trim()).filter(Boolean);
        if (parts.length) inputs[promptKey] = parts.join(' ');
      }
      if (modelDefaults.negative) {
        const negativeKey = spec.inputs.find(i => i.kind === 'text' && /negative/i.test(i.id))?.id
          ?? (spec.params.some(p => /negative/i.test(p.id)) ? 'negative' : undefined);
        if (negativeKey) {
          const base = typeof inputs[negativeKey] === 'string' ? inputs[negativeKey].trim() : '';
          inputs[negativeKey] = [base, modelDefaults.negative.trim()].filter(Boolean).join(', ');
        }
      }
    }

    const isVideo = spec.outputs.some(o => o.kind === 'video');
    const imageGen = this.settingsFile ? readSettings(this.settingsFile).imageGen : undefined;
    const resolution = computeResolution(task.ratio, task.size, isVideo ? 1344 : 2048);
    const paramByName = new Map(spec.params.map(p => [p.id, p]));
    if (resolution) {
      if (paramByName.has('width')) inputs.width = resolution.width;
      if (paramByName.has('height')) inputs.height = resolution.height;
      if (paramByName.has('ratio') && task.ratio) inputs.ratio = task.ratio;
      if (paramByName.has('aspect_ratio') && task.ratio) inputs.aspect_ratio = task.ratio;
    }

    const seedParam = spec.params.find(p => p.id === 'seed' || p.type === 'SEED');
    if (seedParam && (inputs[seedParam.id] === undefined || inputs[seedParam.id] === null || inputs[seedParam.id] === '')) {
      inputs[seedParam.id] = imageGen?.seedMode === 'fixed' && Number.isFinite(imageGen.seed) && imageGen.seed >= 0
        ? Math.floor(imageGen.seed)
        : Math.floor(Math.random() * 2_147_483_647);
    }

    // 类型规整 + 丢弃空值（保留必填文本输入如 negative，避免网关报缺少取值）
    const requiredTextIds = new Set(
      spec.inputs.filter(i => i.kind === 'text' && !i.hidden && i.required).map(i => i.id),
    );
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(inputs)) {
      if (value === undefined || value === null) continue;
      if (typeof value === 'string' && value.trim() === '' && key !== 'prompt' && !requiredTextIds.has(key)) continue;
      const p = paramByName.get(key);
      if (!p) {
        cleaned[key] = value;
        continue;
      }
      if (p.type === 'INT' || p.type === 'SEED') {
        const n = Number(value);
        if (Number.isFinite(n)) cleaned[key] = Math.trunc(n);
      } else if (p.type === 'FLOAT') {
        const n = Number(value);
        if (Number.isFinite(n)) cleaned[key] = n;
      } else if (p.type === 'BOOLEAN') {
        cleaned[key] = value === true || value === 'true' || value === 1;
      } else {
        cleaned[key] = String(value);
      }
    }
    for (const reqId of requiredTextIds) {
      if (!(reqId in cleaned)) cleaned[reqId] = '';
    }

    console.log(`[task:${task.id}] 提交网关 model=${spec.id} inputs=${JSON.stringify(cleaned).slice(0, 600)} files=${Object.keys(files).join(',') || '-'} loras=${loraOverrides?.length ?? 0}`);

    this.updateTask(task.id, t => {
      t.generationParams = { ...cleaned, ...(loraOverrides ? { lora_overrides: loraOverrides } : {}) };
      if (t.stages[1]) t.stages[1].status = 'completed';
      if (t.stages[2]) t.stages[2].status = 'active';
    });

    this.updateTask(task.id, t => {
      t.generationParams = { ...cleaned, ...(loraOverrides ? { lora_overrides: loraOverrides } : {}) };
      if (t.stages[1]) t.stages[1].status = 'completed';
      if (t.stages[2]) t.stages[2].status = 'active';
    });

    // 3. 创建网关任务
    const created = await createGatewayTask({
      workflowId: spec.id,
      inputs: cleaned,
      files,
      ...(loraOverrides ? { loraOverrides: loraOverrides as any } : {}),
      signal,
    });
    this.currentGatewayTaskId = created.id;
    this.updateTask(task.id, t => {
      t.gatewayTaskId = created.id;
    });
    console.log(`[task:${task.id}] 网关任务已创建 gatewayTaskId=${created.id} status=${created.status}`);

    if (signal.aborted) {
      await cancelGatewayTask(created.id).catch(() => undefined);
      return;
    }

    await this.awaitGatewayCompletion(task, created, signal);
  }

  /**
   * 恢复上次服务运行遗留的未完成任务：
   * - running 会被 loadFromDisk 标记为 interrupted；
   * - 已有 gatewayTaskId 的任务重新排队，由 executeGatewayTask 直接同步网关状态并拉取产物；
   * - 没有 gatewayTaskId 的中断任务无法恢复网关结果，明确标记失败避免一直卡住。
   */
  public recoverPersistedTasks(): void {
    for (const task of this.tasks.values()) {
      if (task.status !== 'interrupted') continue;
      if (task.gatewayTaskId) {
        this.updateTask(task.id, t => {
          t.status = 'queued';
          t.error = undefined;
          const failedActive = t.stages.find(stage => stage.status === 'failed');
          if (failedActive) failedActive.status = 'pending';
        });
        console.log(`[task:${task.id}] 检测到未完成任务，重新同步网关任务 gatewayTaskId=${task.gatewayTaskId}`);
      } else {
        this.updateTask(task.id, t => {
          t.status = 'failed';
          t.error = 'Minidream 服务重启导致任务中断，请重新生成';
          const lastActive = t.stages.find(stage => stage.status === 'active');
          if (lastActive) {
            lastActive.status = 'failed';
            lastActive.logs.push(`错误: ${t.error}`);
          }
        });
      }
    }
    this.processNext();
  }

  private async resumeGatewayTask(task: TaskItem, gatewayTaskId: string, signal: AbortSignal): Promise<void> {
    this.currentGatewayTaskId = gatewayTaskId;
    let remote: GatewayTask;
    try {
      remote = await getGatewayTask(gatewayTaskId, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof GatewayError && error.status === 404) {
        throw new Error(`网关任务 ${gatewayTaskId} 不存在（可能已被清理），请重新生成`);
      }
      throw new Error(`同步网关任务失败：${(error as Error).message}`);
    }
    console.log(`[task:${task.id}] 同步网关任务 gatewayTaskId=${gatewayTaskId} status=${remote.status}`);
    await this.awaitGatewayCompletion(task, remote, signal);
  }

  private async awaitGatewayCompletion(task: TaskItem, remote: GatewayTask, signal: AbortSignal): Promise<void> {
    if (remote.status === 'succeeded' || remote.status === 'failed' || remote.status === 'canceled') {
      await this.finishGatewayTask(task, remote, signal);
      return;
    }
    const terminal = await this.waitGatewayTask(task, remote, signal);
    await this.finishGatewayTask(task, terminal, signal);
  }

  private async finishGatewayTask(task: TaskItem, terminal: GatewayTask, signal: AbortSignal): Promise<void> {
    if (signal.aborted || terminal.status === 'canceled') {
      if (this.tasks.get(task.id)?.status !== 'canceled') {
        throw new Error('生成任务已取消');
      }
      return;
    }
    if (terminal.status !== 'succeeded') {
      const errMsg = typeof terminal.error === 'string'
        ? terminal.error
        : terminal.error?.message || '生成失败';
      throw new Error(formatGenerationError(errMsg));
    }

    this.updateTask(task.id, t => {
      if (t.stages[2]) { t.stages[2].status = 'completed'; t.stages[2].progress = 100; }
      if (t.stages[3]) t.stages[3].status = 'active';
    });

    const rawOutputs = Array.isArray(terminal.outputs) ? terminal.outputs : [];
    const outputs: TaskOutputCandidate[] = rawOutputs
      .filter(o => o && typeof o.filename === 'string')
      .map(o => {
        const kind: TaskOutput['kind'] = o.kind === 'video' ? 'video'
          : o.kind === 'audio' ? 'audio'
          : o.kind === 'text' ? 'text'
          : o.kind === 'number' ? 'number'
          : o.kind === 'boolean' ? 'boolean'
          : 'image';
        return {
          kind,
          url: o.url || '',
          filename: o.filename,
          ...(o.mime ? { mime: o.mime } : {}),
        };
      });

    console.log(`[task:${task.id}] 网关执行完成，产出:`, outputs.map(o => `${o.kind}:${o.filename}`));
    const localOutputs = await this.persistOutputs(task.id, outputs);
    this.updateTask(task.id, t => {
      t.status = 'completed';
      t.outputs = localOutputs;
      t.stages.forEach(stage => (stage.status = 'completed'));
    });
  }

  private async waitGatewayTask(
    task: TaskItem,
    created: GatewayTask,
    signal: AbortSignal,
  ): Promise<GatewayTask> {
    let latest: GatewayTask = created;
    let sawTerminal = false;
    let lastNodeTitle = '';
    let lastProgress = -1;
    const isTerminal = (status?: string) => status === 'succeeded' || status === 'failed' || status === 'canceled';
    const streamAbort = new AbortController();

    const applyEvent = (ev: GatewayTaskEvent) => {
      const status = ev.status;
      if (status === 'running' || status === 'queued') {
        this.updateTask(task.id, t => {
          if (status === 'running' && t.stages[1]) t.stages[1].status = 'completed';
          if (status === 'running' && t.stages[2]) t.stages[2].status = 'active';
        });
      }
      const title = typeof ev.current_node_title === 'string' ? ev.current_node_title.trim() : '';
      const progress = typeof ev.progress === 'number' ? ev.progress : undefined;
      const step = typeof ev.step === 'number' ? ev.step : undefined;
      const maxSteps = typeof ev.max_steps === 'number' ? ev.max_steps : undefined;
      const log = title && title !== lastNodeTitle ? `节点: ${title}` : undefined;
      if (title) lastNodeTitle = title;
      if (progress !== undefined || step !== undefined || log) {
        const pct = progress !== undefined ? Math.max(0, Math.min(100, Math.round(progress))) : undefined;
        if (pct !== lastProgress || step !== undefined || log) {
          if (pct !== undefined) lastProgress = pct;
          this.handleProgress(task.id, {
            stage: '采样计算',
            ...(pct !== undefined ? { progress: pct } : {}),
            ...(step !== undefined ? { step } : {}),
            ...(maxSteps !== undefined ? { totalSteps: maxSteps } : {}),
            ...(log ? { log } : {}),
          });
        }
      }
      if (isTerminal(status)) {
        sawTerminal = true;
        latest = {
          ...latest,
          status: status!,
          ...(ev.progress !== undefined ? { progress: ev.progress } : {}),
          ...(ev.error_message ? { error: { message: ev.error_message } } : ev.error ? { error: ev.error as GatewayTask['error'] } : {}),
        };
        // 收到终态即可停止等待 SSE，随后通过 GET task 拉取完整产物。
        streamAbort.abort();
      }
    };

    applyEvent({
      status: created.status,
      progress: created.progress,
      step: created.step,
      max_steps: created.max_steps,
      current_node_title: created.current_node_title,
    });

    let streamFailed = false;
    let streamEnded = false;
    const onOuterAbort = () => streamAbort.abort();
    if (signal.aborted) streamAbort.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });

    const streamPromise = streamGatewayTaskEvents(created.id, applyEvent, streamAbort.signal)
      .catch((e) => {
        if (signal.aborted) return;
        console.warn(`[task:${task.id}] 网关 SSE 中断，降级轮询:`, (e as Error).message);
        streamFailed = true;
      })
      .finally(() => {
        streamEnded = true;
        streamAbort.abort();
      });

    // 即使 SSE 仍挂着也主动轮询网关任务状态，确保终态能及时同步并拉取产物。
    const pollPromise = (async (): Promise<GatewayTask | undefined> => {
      if (isTerminal(created.status)) return created;
      while (!streamEnded && !signal.aborted) {
        await waitWithAbort(3000, streamAbort.signal);
        if (streamEnded || signal.aborted || streamAbort.signal.aborted) return undefined;
        try {
          const remote = await getGatewayTask(created.id, signal);
          latest = remote;
          if (isTerminal(remote.status)) return remote;
          applyEvent({
            status: remote.status,
            progress: remote.progress,
            step: remote.step,
            max_steps: remote.max_steps,
            current_node_title: remote.current_node_title,
          });
        } catch {
          if (signal.aborted) return undefined;
          /* 轮询异常忽略，继续下一轮 */
        }
      }
      return undefined;
    })();

    const raced = await Promise.race([
      streamPromise.then(() => undefined),
      pollPromise,
    ]);
    signal.removeEventListener('abort', onOuterAbort);

    if (signal.aborted) {
      streamAbort.abort();
      return { ...latest, status: 'canceled' };
    }
    if (raced && isTerminal(raced.status)) {
      streamAbort.abort();
      await streamPromise.catch(() => undefined);
      return raced;
    }

    // SSE 已结束但还没拿到终态：若已收到终态事件则补齐完整任务对象，否则进入轮询兜底。
    if (sawTerminal) {
      try {
        return await getGatewayTask(created.id, signal);
      } catch {
        return latest;
      }
    }

    streamAbort.abort();
    const startedAt = Date.now();
    const maxWaitMs = streamFailed ? 3 * 60 * 60 * 1000 : 30 * 60 * 1000;
    while (true) {
      if (signal.aborted) return { ...latest, status: 'canceled' };
      if (Date.now() - startedAt > maxWaitMs) {
        throw new Error('等待生成超时');
      }
      const remote = await getGatewayTask(created.id, signal);
      latest = remote;
      if (remote.status === 'running' || remote.status === 'queued') {
        applyEvent({
          status: remote.status,
          progress: remote.progress,
          step: remote.step,
          max_steps: remote.max_steps,
          current_node_title: remote.current_node_title,
        });
      }
      if (isTerminal(remote.status)) return remote;
      await waitWithAbort(1500, signal);
    }
  }

  private async persistOutputs(taskId: string, outputs?: TaskOutputCandidate[]): Promise<TaskOutput[]> {
    const task = this.tasks.get(taskId);
    const generation = task ? buildGenerationMetadata(task) : undefined;
    if (!outputs?.length || !this.drafts) {
      return (outputs ?? []).map(({ data: _data, mime: _mime, ...output }) => ({
        ...output,
        ...(generation ? { generation } : {}),
      }));
    }
    const local: TaskOutputCandidate[] = [];
    for (const output of outputs) {
      if (output.kind === 'number' || output.kind === 'boolean') {
        local.push({ ...output, ...(generation ? { generation } : {}) });
        continue;
      }
      let data = output.data;
      let mime = output.mime;
      if (!data && output.filename) {
        try {
          const downloaded = await downloadGatewayFile({ url: output.url, filename: output.filename, mime: output.mime });
          data = downloaded.data;
          mime = downloaded.mime ?? mime;
        } catch (e) {
          const msg = (e as Error).message;
          if (this.tasks.get(taskId)?.status === 'canceled') return local.map(({ data: _d, mime: _m, ...o }) => o);
          throw new Error(`下载产物失败（${output.filename}）：${msg}`);
        }
      }
      if (!data) {
        local.push({ ...output, ...(generation ? { generation } : {}) });
        continue;
      }
      const draft = await this.drafts.saveFromBuffer({
        taskId,
        kind: output.kind as 'image' | 'video' | 'audio' | 'text',
        sourceName: output.filename,
        mime,
        data,
        generation,
      });
      local.push({
        ...output,
        ...(generation ? { generation } : {}),
        url: `/api/drafts/${draft.id}/file`,
        filename: draft.filename,
        data: undefined,
        mime: undefined,
      });
    }
    return local.map(({ data: _data, mime: _mime, ...output }) => output);
  }
}
