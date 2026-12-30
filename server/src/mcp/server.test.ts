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
          {
            id: 'moss-t2i',
            kind: 'image',
            label: 'Moss T2I',
            exposed: true,
            inputs: [
              { name: 'prompt', role: 'prompt', type: 'string', required: true },
              { name: 'negative', role: 'negative', type: 'string', required: true, title: '反向提示词' },
              { name: 'width', role: 'width', type: 'integer', required: true },
              { name: 'height', role: 'height', type: 'integer', required: true },
              { name: 'seed', role: 'seed', type: 'integer', required: true },
            ],
            output_modalities: ['image'],
            loras: [{
              node: '1606',
              title: 'Power Lora Loader (rgthree)',
              rows: [
                { key: 'lora_1', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, on: true },
                { key: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.8, on: false },
              ],
            }],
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
      'skill.list', 'skill.read',
      'workflow.list', 'workflow.form', 'workflow.skill', 'generation.submit', 'generation.status', 'generation.cancel',
      'canvas.list', 'canvas.image_view', 'canvas.run_node', 'canvas.video_info', 'canvas.video_frame', 'gateway.status', 'gateway.models.refresh',
    ]));
    expect(names.some(n => n.startsWith('provider.') || n.startsWith('model.'))).toBe(false);
  });

  it('workflow.list 返回网关模型摘要', async () => {
    const { text, isError } = await call('workflow.list');
    expect(isError).toBe(false);
    const parsed = JSON.parse(text);
    expect(parsed.map((m: any) => m.id)).toEqual(['krea2-t2i', 'mmh3-fl2v', 'moss-t2i']);
    expect(parsed[2].requiredInputs).toContain('negative');
    expect(parsed[0].params.map((p: any) => p.id)).toEqual(['width', 'seed', 'steps']);
    expect(parsed[1].inputs.find((i: any) => i.id === 'image0')?.required).toBe(true);
    expect(parsed[2].loraGroups).toEqual([{
      node: '1606',
      title: 'Power Lora Loader (rgthree)',
      rows: [
        { row: 'lora_1', name: 'MOSS/lenovo_moss.safetensors', strength: 0.6, enabled: true },
        { row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.8, enabled: false },
      ],
    }]);
  });

  it('workflow.skill 返回模型说明，未知模型报错', async () => {
    const { text, isError } = await call('workflow.skill', { workflowId: 'krea2-t2i' });
    expect(isError).toBe(false);
    expect(text).toContain('# KREA2 T2I');
    expect(text).toContain('steps');
    const mossSkill = await call('workflow.skill', { workflowId: 'moss-t2i' });
    expect(mossSkill.isError).toBe(false);
    expect(mossSkill.text).toContain('## LoRA');
    expect(mossSkill.text).toContain('lora_overrides');
    expect(mossSkill.text).toContain('MOSS/lenovo_moss.safetensors');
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
    const missingParsed = JSON.parse(missingParams.text);
    expect(missingParsed.code).toBe('FORM_VALIDATION_FAILED');
    expect(missingParsed.errors.map((e: any) => e.fieldId)).toEqual(expect.arrayContaining(['width', 'seed']));

    const missingImages = await call('generation.submit', {
      workflowId: 'mmh3-fl2v',
      prompt: 'a cat running',
    });
    expect(missingImages.isError).toBe(true);
    const missingImgParsed = JSON.parse(missingImages.text);
    expect(missingImgParsed.code).toBe('FORM_VALIDATION_FAILED');
    expect(missingImgParsed.errors.map((e: any) => e.fieldId)).toContain('image0');

    const mossForm = await call('workflow.form', { workflowId: 'moss-t2i' });
    expect(mossForm.isError).toBe(false);
    const formJson = JSON.parse(mossForm.text);
    expect(formJson.requiredFieldIds).toEqual(expect.arrayContaining(['prompt', 'negative', 'width', 'height', 'seed']));
    expect(formJson.submissionTemplate.formValues).toHaveProperty('negative', '');

    const missingNegative = await call('generation.submit', {
      workflowId: 'moss-t2i',
      formValues: { prompt: 'a cat', width: 1024, height: 1024, seed: 42 },
    });
    expect(missingNegative.isError).toBe(true);
    const negParsed = JSON.parse(missingNegative.text);
    expect(negParsed.code).toBe('FORM_VALIDATION_FAILED');
    expect(negParsed.errors.map((e: any) => e.fieldId)).toContain('negative');

    const withFormValues = await call('generation.submit', {
      workflowId: 'moss-t2i',
      formValues: { prompt: 'a cat', negative: 'blurry, low quality', width: 1024, height: 1024, seed: 42 },
    });
    expect(withFormValues.isError).toBe(false);
    expect(JSON.parse(withFormValues.text).ok).toBe(true);

    const withLora = await call('generation.submit', {
      workflowId: 'moss-t2i',
      formValues: {
        prompt: 'a cat',
        negative: 'blurry',
        width: 1024,
        height: 1024,
        seed: 42,
        lora_overrides: [{ node: '1606', row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.5, enabled: true }],
      },
    });
    expect(withLora.isError).toBe(false);
    const loraTask = taskQueue.get(JSON.parse(withLora.text).taskId);
    expect(loraTask?.params?.lora_overrides).toEqual([
      { node: '1606', row: 'lora_2', name: 'MOSS/off.safetensors', strength: 0.5, enabled: true },
    ]);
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

  it('canvas.create / canvas.set_stage 透传 sessionId 并在缺省 canvasId 时回退到绑定画布', async () => {
    const boundBySession = new Map<string, string>();
    const docs = new Map<string, any>();
    const canvasMcp = createMcpServer({
      taskQueue,
      port: 0,
      canvas: {
        list: () => [],
        getSessionCanvasId: sid => boundBySession.get(sid),
        get: id => docs.get(id) ?? null,
        create: async (input, sessionId) => {
          const doc = {
            id: input.id || 'canvas-s1',
            title: input.title || '测试',
            version: 1 as const,
            nodes: [],
            edges: [],
            viewport: { x: 0, y: 0, scale: 1 },
            workflow: input.kind || input.stage ? { kind: 'short-video' as const, stage: input.stage ?? 'script' } : undefined,
            createdAt: 1,
            updatedAt: 1,
          };
          docs.set(doc.id, doc);
          if (sessionId) boundBySession.set(sessionId, doc.id);
          return { canvas: doc };
        },
        setStage: async (id, stage) => {
          const doc = docs.get(id);
          doc.workflow = { kind: 'short-video', stage };
          return { canvas: doc };
        },
        addNodes: async id => ({ canvas: docs.get(id), created: [] }),
        updateNodes: async id => ({ canvas: docs.get(id), updated: [] }),
        deleteNodes: async id => ({ canvas: docs.get(id), deleted: [] }),
        connect: async id => ({ canvas: docs.get(id), connected: [] }),
        disconnect: async id => ({ canvas: docs.get(id), removed: [] }),
        runNode: async () => ({ taskId: 't1', status: 'queued' }),
        videoInfo: async id => ({
          canvasId: id,
          nodeId: 'vid-1',
          title: 'Shot 1',
          width: 608,
          height: 1056,
          duration: 5.166,
          fps: 24,
          frameCount: 124,
          hasAudio: true,
        }),
        videoFrame: async id => ({
          info: {
            canvasId: id,
            nodeId: 'vid-1',
            title: 'Shot 1',
            width: 608,
            height: 1056,
            duration: 5.166,
            fps: 24,
            frameCount: 124,
            hasAudio: true,
          },
          frame: {
            dataBase64: 'aGVsbG8=',
            mimeType: 'image/jpeg',
            width: 304,
            height: 528,
            frame: 12,
            time: 0.5,
          },
        }),
      },
    });

    const createdRes = await canvasMcp.handleRpcMessage(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'canvas.create', arguments: { title: '雨夜', kind: 'short-video', stage: 'script' } },
      },
      { sessionId: 'sess-a' },
    );
    const createdText = (createdRes.result as { content: Array<{ text: string }> }).content[0]!.text;
    expect(JSON.parse(createdText).canvasId).toBe('canvas-s1');
    expect(boundBySession.get('sess-a')).toBe('canvas-s1');

    // 不传 canvasId，自动回退到 sess-a 绑定的 canvas-s1
    const stageRes = await canvasMcp.handleRpcMessage(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'canvas.set_stage', arguments: { stage: 'asset' } },
      },
      { sessionId: 'sess-a' },
    );
    const stagePayload = JSON.parse((stageRes.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(stagePayload.canvasId).toBe('canvas-s1');
    expect(stagePayload.workflow.stage).toBe('asset');

    const infoRes = await canvasMcp.handleRpcMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'canvas.video_info', arguments: { nodeId: 'vid-1' } },
    }, { sessionId: 'sess-a' });
    const infoPayload = JSON.parse((infoRes.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(infoPayload).toMatchObject({ canvasId: 'canvas-s1', nodeId: 'vid-1', frameCount: 124, fps: 24, duration: 5.166 });

    const frameRes = await canvasMcp.handleRpcMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'canvas.video_frame', arguments: { nodeId: 'vid-1', frame: 12 } },
    }, { sessionId: 'sess-a' });
    const frameContent = (frameRes.result as { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }).content;
    expect(frameContent[0]!.type).toBe('text');
    expect(JSON.parse(frameContent[0]!.text!)).toMatchObject({ ok: true, canvasId: 'canvas-s1', nodeId: 'vid-1', extractedFrame: { frame: 12, time: 0.5 } });
    expect(frameContent[1]).toMatchObject({ type: 'image', data: 'aGVsbG8=', mimeType: 'image/jpeg' });
  });

  it('skill.list 与 skill.read 可读取全局 Skill 正文与参考文档，并拒绝非法路径', async () => {
    const listed = await call('skill.list');
    expect(listed.isError).toBe(false);
    const skills = JSON.parse(listed.text) as Array<{ id: string; references: string[] }>;
    expect(skills.map(skill => skill.id)).toEqual(
      expect.arrayContaining(['director-copilot', 'short-video-script', 'moody-h3-prompt-writing']),
    );

    const scriptSkill = await call('skill.read', { id: 'short-video-script' });
    expect(scriptSkill.isError).toBe(false);
    expect(scriptSkill.text).toContain('纯环境空镜');

    const refDoc = await call('skill.read', {
      id: 'moody-h3-prompt-writing',
      refFile: 'full-reference-guide.md',
    });
    expect(refDoc.isError).toBe(false);
    expect(refDoc.text.length).toBeGreaterThan(100);

    const missing = await call('skill.read', { id: 'not-exist-skill' });
    expect(missing.isError).toBe(true);

    const invalidRef = await call('skill.read', { id: 'moody-h3-prompt-writing', refFile: '../SKILL.md' });
    expect(invalidRef.isError).toBe(true);

    const missingId = await call('skill.read', {});
    expect(missingId.isError).toBe(true);
  });
});
