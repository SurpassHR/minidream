import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TaskQueue } from '../tasks/queue.js';
import { getWorkflows, refreshWorkflows, type WorkflowSpec } from '../workflow.js';
import { generatePluginSkill } from '../workflow-skill.js';
import { summarizeCanvasForLlm, type AddCanvasNodeInput, type ConnectCanvasInput, type UpdateCanvasNodeInput } from '../canvas-ops.js';
import type { CanvasDocument, CanvasSummary, ShortVideoStage } from '../canvas-store.js';
import { SHORT_VIDEO_STAGES } from '../canvas-store.js';
import type { JsonRpcResponse, McpCallToolResult, McpToolDescriptor } from './types.js';

export interface CanvasMcpBridge {
  list(): CanvasSummary[];
  getSessionCanvasId?: (sessionId: string) => string | undefined;
  create(
    input: { id?: string; title?: string; kind?: 'short-video'; stage?: ShortVideoStage },
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument }>;
  get(id: string): CanvasDocument | null;
  setStage(id: string, stage: ShortVideoStage, sessionId?: string): Promise<{ canvas: CanvasDocument }>;
  addNodes(
    id: string,
    nodes: AddCanvasNodeInput[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; created: Array<Record<string, any>> }>;
  updateNodes(
    id: string,
    updates: UpdateCanvasNodeInput[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; updated: string[] }>;
  deleteNodes(
    id: string,
    nodeIds: string[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; deleted: string[] }>;
  connect(
    id: string,
    links: ConnectCanvasInput[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; connected: Array<Record<string, any>> }>;
  disconnect(
    id: string,
    edgeIds: string[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; removed: string[] }>;
  runNode(id: string, nodeId: string, sessionId?: string): Promise<{ taskId: string; status: string }>;
}

export interface GatewayMcpBridge {
  status(): Promise<unknown>;
  refreshModels(): Promise<unknown>;
}

export type WorkflowRouteIntent = 'text_to_image' | 'image_to_image' | 'image_upscale' | 'text_to_video' | 'image_to_video' | 'unknown';

export interface WorkflowRoute {
  requestedWorkflowId: string;
  finalWorkflowId: string;
  providerId?: string;
  intent: WorkflowRouteIntent;
  referenceImageCount: number;
  referenceVideoCount: number;
  forced: boolean;
  reason: string;
  taskId?: string;
}

export interface McpServerOptions {
  port?: number;
  taskQueue: TaskQueue;
  onActivity?: (text: string) => void;
  isStatusPollingEnabled?: () => boolean;
  /** 会话素材标签解析（保留兼容；默认不在 MCP 层改写，由 TaskQueue 统一解析） */
  sessionAssetResolver?: (sessionId: string | undefined, label: string) => string | undefined;
  canvas?: CanvasMcpBridge;
  gateway?: GatewayMcpBridge;
}

export interface McpRequestContext {
  sessionId?: string;
}

export interface McpServerInstance {
  start(): Promise<{ port: number; url: string }>;
  close(): Promise<void>;
  getUrl(): string | undefined;
  handleRpcMessage(reqBody: any, context?: McpRequestContext): Promise<JsonRpcResponse>;
}

const UPSCALE_INTENT = /放大|超分|upscale|enlarge|提升分辨率|分辨率提升|高清化|变清晰|提高清晰|画质增强|画质提升|增强画质|锐化/i;

function summarizeModels(models: WorkflowSpec[]): unknown[] {
  return models.map(spec => ({
    id: spec.id,
    name: spec.name,
    description: spec.description,
    kind: spec.kind,
    inputs: spec.inputs.filter(i => !i.hidden).map(i => ({
      id: i.id,
      kind: i.kind,
      type: i.type,
      label: i.label,
      required: i.required === true,
      ...(i.primary ? { primary: true } : {}),
      description: i.description,
    })),
    requiredInputs: spec.inputs.filter(i => !i.hidden && i.kind !== 'text' && i.required).map(i => i.id),
    requiredParams: spec.params.filter(p => !p.hidden && p.llm !== false && !p.bypass && p.required).map(p => p.id),
    params: spec.params.filter(p => !p.hidden && p.llm !== false && !p.bypass).map(p => ({
      id: p.id,
      label: p.label,
      type: p.type,
      ...(p.required ? { required: true } : {}),
      ...(p.default !== undefined ? { default: p.default } : {}),
      ...(p.min !== undefined ? { min: p.min } : {}),
      ...(p.max !== undefined ? { max: p.max } : {}),
      ...(p.options ? { options: p.options } : {}),
      description: p.description,
    })),
    outputs: spec.outputs.filter(o => !o.hidden).map(o => ({
      kind: o.kind,
      label: o.label,
      description: o.description,
    })),
  }));
}

const MCP_TOOLS: McpToolDescriptor[] = [
  {
    name: 'workflow.list',
    description: '获取系统支持的模型（网关工作流）列表：id、名称、用途描述、输入输出类型与可调参数及用途说明。选择模型前先调用本工具；向用户介绍时用简洁自然语言总结，不要把原始 JSON 贴给用户。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workflow.skill',
    description: '获取某个模型的详细使用说明（Skill）：输入素材要求、可调参数（默认值/范围/选项/用途）与使用规则。选定 workflowId 后调用本工具了解完整参数；不要原样转贴给用户。',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: '模型 ID（来自 workflow.list）' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'generation.submit',
    description: '创建并提交生成任务入队（支持图片生成、图片参考编辑与视频生成）',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: '模型 ID（来自 workflow.list）' },
        prompt: { type: 'string', description: '主提示词（已由导演扩写增强）' },
        images: {
          type: 'array',
          items: { type: 'string' },
          description: '参考图片文件名/URL 列表，可传【参考图片】段展示的文件名或 @imageN 标签（后端自动解析）',
        },
        videos: {
          type: 'array',
          items: { type: 'string' },
          description: '可选的参考视频文件名/URL 列表，可传 @videoN 标签（后端自动解析）',
        },
        params: {
          type: 'object',
          description: '可选的参数覆盖项，键为 workflow.list 返回的参数 id（如 seed/steps/cfg/sampler_name/width/height/negative 等）。',
        },
        inputs: {
          type: 'object',
          description: '可选的输入值覆盖项，键为模型输入名；主提示词仍通过 prompt 传入。',
        },
        sessionId: {
          type: 'string',
          description: '当前对话的会话 ID（通常由服务端自动注入，仅为兼容手动调用保留；使用 @imageN/@videoN 时由后端据此解析会话素材）。',
        },
      },
      required: ['workflowId', 'prompt'],
    },
  },
  {
    name: 'generation.status',
    description: '查询生成任务的实时进度、阶段状态与产物输出',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务 ID' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'generation.cancel',
    description: '取消排队中或正在生成的任务',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '要取消的任务 ID' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'canvas.list',
    description: '列出所有画布（id、标题、节点数与更新时间）',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'canvas.create',
    description: '创建一个新的独立画布（用于新的故事/短视频/创作任务，避免和其他任务混在默认画布）。创建后系统会自动在生成页右侧展开工作流分屏，后续 canvas.add_nodes/connect/run_node 等优先使用返回的 canvasId。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '画布标题，建议用故事/短片名称' },
        id: { type: 'string', description: '可选的画布 ID（仅小写字母数字-_），通常不传由后端生成' },
        kind: { type: 'string', enum: ['short-video'], description: '工作流类型，短视频分阶段创作传 short-video' },
        stage: {
          type: 'string',
          enum: ['concept', 'script', 'asset', 'video', 'assembly'],
          description: '初始创作阶段，剧本阶段传 script',
        },
      },
    },
  },
  {
    name: 'canvas.set_stage',
    description: '切换画布当前所处的短视频创作阶段（concept/script/asset/video/assembly），实时同步右侧分屏的阶段控制条。',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID；不传则自动使用当前会话绑定的画布' },
        stage: {
          type: 'string',
          enum: ['concept', 'script', 'asset', 'video', 'assembly'],
          description: '目标创作阶段',
        },
      },
      required: ['stage'],
    },
  },
  {
    name: 'canvas.get',
    description: '读取指定画布的精简结构（节点、提示词、参数、状态与连线），不包含 base64 图像数据',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
      },
    },
  },
  {
    name: 'canvas.add_nodes',
    description: '在画布上新增 text（剧本/笔记）或 generator（生成器）节点；支持按 stage（script/asset/scene/video）自动分列排布',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        nodes: {
          type: 'array',
          description: '要创建的节点数组，每项支持 kind(text|generator)、title、stage(script|asset|scene|video)、content/tone 或 workflowId/prompt/textInputs/paramValues/ratio',
          items: { type: 'object' },
        },
      },
      required: ['nodes'],
    },
  },
  {
    name: 'canvas.update_nodes',
    description: '修改画布上已有节点的标题、位置、内容、提示词、参数或工作流',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        updates: { type: 'array', description: '更新项数组，每项必须包含 id', items: { type: 'object' } },
      },
      required: ['updates'],
    },
  },
  {
    name: 'canvas.delete_nodes',
    description: '删除画布上的指定节点及其关联连线',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: '要删除的节点 ID 列表' },
      },
      required: ['nodeIds'],
    },
  },
  {
    name: 'canvas.connect',
    description: '将已生成的真实 image/video 节点连接到下游 generator 节点的参考输入槽位。严禁将尚未生成内容的 generator 节点直接连到另一个 generator 节点。',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        links: {
          type: 'array',
          description: '连线列表，每项含 sourceId（image/video 节点）、targetId（generator 节点）、可选 targetInputId（目标输入槽位 id）',
          items: { type: 'object' },
        },
      },
      required: ['links'],
    },
  },
  {
    name: 'canvas.disconnect',
    description: '断开画布上指定的连线',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        edgeIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['edgeIds'],
    },
  },
  {
    name: 'canvas.run_node',
    description: '触发画布上某个 generator 节点提交到统一任务队列执行，完成后会自动在画布上生成真实 image/video 结果节点并建立 output 连线',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        nodeId: { type: 'string', description: '要执行的 generator 节点 ID' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'gateway.status',
    description: '查询本地 comfy-gateway 网关的连接状态、地址与当前暴露模型数量',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'gateway.models.refresh',
    description: '重新从网关拉取模型列表与参数定义（网关后台新增/修改模型后使用）',
    inputSchema: { type: 'object', properties: {} },
  },
];

export function createDirectorMCPServer(
  taskQueue: TaskQueue,
  _isWorkflowEnabled?: (id: string) => boolean,
  isStatusPollingEnabled?: () => boolean,
  sessionAssetResolver?: (sessionId: string | undefined, label: string) => string | undefined,
  extra?: Partial<McpServerOptions>,
): McpServerInstance {
  return createMcpServer({ taskQueue, isStatusPollingEnabled, sessionAssetResolver, ...extra });
}

export function createMcpServer(options: McpServerOptions): McpServerInstance {
  const { taskQueue, onActivity, isStatusPollingEnabled, sessionAssetResolver } = options;
  const statusPollingEnabled = isStatusPollingEnabled ?? (() => true);
  let server: http.Server | null = null;
  let serverUrl: string | undefined;

  const resolveCanvasId = (raw: unknown, sessionId?: string): string => {
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (sessionId) {
      const bound = options.canvas?.getSessionCanvasId?.(sessionId);
      if (bound) return bound;
    }
    return 'default';
  };

  const findModel = async (ref: string): Promise<WorkflowSpec | undefined> => {
    const id = ref.includes('/') ? ref.slice(ref.lastIndexOf('/') + 1) : ref;
    let models = await getWorkflows();
    let spec = models.find(m => m.id === id || m.id === ref);
    if (!spec) {
      models = await refreshWorkflows().catch(() => models);
      spec = models.find(m => m.id === id || m.id === ref);
    }
    return spec;
  };

  async function handleToolCall(name: string, args: Record<string, any> = {}, context?: McpRequestContext): Promise<McpCallToolResult> {
    try {
      onActivity?.(`agent → ${name}${args.workflowId ? ` [${args.workflowId}]` : ''}${args.taskId ? ` [${args.taskId}]` : ''}`);
    } catch {
      // 忽略回调异常
    }

    switch (name) {
      case 'workflow.list': {
        const models = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        return { content: [{ type: 'text', text: JSON.stringify(summarizeModels(models), null, 2) }] };
      }

      case 'workflow.skill': {
        if (typeof args.workflowId !== 'string' || !args.workflowId.trim()) {
          return { content: [{ type: 'text', text: '错误: workflowId 为必填参数' }], isError: true };
        }
        const spec = await findModel(String(args.workflowId));
        if (!spec) {
          return { content: [{ type: 'text', text: `未找到模型: ${args.workflowId}` }], isError: true };
        }
        return { content: [{ type: 'text', text: generatePluginSkill(spec) }] };
      }

      case 'generation.submit': {
        if (!args.workflowId || !args.prompt) {
          return { content: [{ type: 'text', text: '错误: workflowId 与 prompt 为必填参数' }], isError: true };
        }
        const requestedWorkflowId = String(args.workflowId);
        const spec = await findModel(requestedWorkflowId);
        if (!spec) {
          return { content: [{ type: 'text', text: `未找到模型: ${requestedWorkflowId}` }], isError: true };
        }
        let workflowId = spec.id;
        const promptText = String(args.prompt || '');
        const hasImages = Array.isArray(args.images) && args.images.length > 0;
        const hasVideos = Array.isArray(args.videos) && args.videos.length > 0;
        const intent: WorkflowRouteIntent = hasVideos
          ? (hasImages ? 'image_to_video' : 'text_to_video')
          : hasImages
            ? (UPSCALE_INTENT.test(promptText) ? 'image_upscale' : 'image_to_image')
            : 'text_to_image';
        let routed = false;
        let routedReason = '沿用请求的模型';
        if (hasImages && !hasVideos && UPSCALE_INTENT.test(promptText) && spec.inputs.every(i => i.kind !== 'image')) {
          const models = await getWorkflows().catch(() => [] as WorkflowSpec[]);
          const upscale = models.find(m => /seedvr|upscale|超分|放大/i.test(`${m.id} ${m.name}`) && m.inputs.some(i => i.kind === 'image'));
          if (upscale) {
            workflowId = upscale.id;
            routed = true;
            routedReason = '检测到参考图与放大意图，自动路由到支持参考图的放大模型';
          }
        }
        if (!routed && hasImages && spec.inputs.every(i => i.kind !== 'image')) {
          return {
            content: [{ type: 'text', text: `错误: 模型 ${spec.id} 不接受参考图输入，请选择支持参考图的模型` }],
            isError: true,
          };
        }
        const submitSpec = routed ? (await findModel(workflowId)) ?? spec : spec;
        const missingParts: string[] = [];
        const requiredMedia = submitSpec.inputs.filter(i => !i.hidden && i.kind !== 'text' && (i.required || (typeof i.min === 'number' && i.min > 0)));
        const requiredCountOf = (i: { required?: boolean; min?: number }) =>
          Math.max(i.required ? 1 : 0, typeof i.min === 'number' && i.min > 0 ? i.min : 0);
        const requiredImgCount = requiredMedia
          .filter(i => i.kind === 'image')
          .reduce((sum, i) => sum + requiredCountOf(i), 0);
        const requiredVidCount = requiredMedia
          .filter(i => i.kind === 'video')
          .reduce((sum, i) => sum + requiredCountOf(i), 0);
        if ((Array.isArray(args.images) ? args.images.length : 0) < requiredImgCount) {
          missingParts.push(`参考图 ${requiredImgCount} 张（images）`);
        }
        if ((Array.isArray(args.videos) ? args.videos.length : 0) < requiredVidCount) {
          missingParts.push(`参考视频 ${requiredVidCount} 个（videos）`);
        }
        for (const param of submitSpec.params.filter(p => !p.hidden && p.llm !== false && !p.bypass && p.required)) {
          const provided =
            (args.params && typeof args.params === 'object' && args.params[param.id] !== undefined && args.params[param.id] !== null && args.params[param.id] !== '')
            || (args.inputs && typeof args.inputs === 'object' && args.inputs[param.id] !== undefined && args.inputs[param.id] !== null && args.inputs[param.id] !== '');
          if (!provided) {
            const optionsHint = param.options?.length ? `（可选值：${param.options.join(' / ')}）` : '';
            missingParts.push(`${param.id}${optionsHint}`);
          }
        }
        if (missingParts.length > 0) {
          return {
            content: [{ type: 'text', text: `错误: 模型 ${submitSpec.id} 缺少必填项：${missingParts.join('、')}。请先根据 workflow.skill 与用户需求补齐后再调用 generation.submit。` }],
            isError: true,
          };
        }
        const boundSessionId = context?.sessionId || (args.sessionId ? String(args.sessionId) : undefined);
        const resolveAssetLabel = (raw: string): string => {
          const trimmed = raw.trim();
          if (!/^@?(image|video)\d+$/i.test(trimmed)) return raw;
          return sessionAssetResolver?.(boundSessionId, trimmed) ?? raw;
        };
        console.log(
          `[generation.submit] workflowId=${requestedWorkflowId}${routed ? ` -> ${workflowId}` : ''} ` +
            `intent=${intent} images=${hasImages ? args.images.length : 0} videos=${hasVideos ? args.videos.length : 0} ` +
            `prompt=${promptText.slice(0, 300)}`,
        );
        const route: WorkflowRoute = {
          requestedWorkflowId,
          finalWorkflowId: workflowId,
          providerId: 'default',
          intent,
          referenceImageCount: hasImages ? args.images.length : 0,
          referenceVideoCount: hasVideos ? args.videos.length : 0,
          forced: routed,
          reason: routedReason,
        };
        const task = taskQueue.submit({
          workflowId,
          providerId: 'default',
          prompt: promptText,
          images: Array.isArray(args.images) ? args.images.map(v => resolveAssetLabel(String(v))) : undefined,
          videos: Array.isArray(args.videos) ? args.videos.map(v => resolveAssetLabel(String(v))) : undefined,
          params: args.params && typeof args.params === 'object' ? args.params : undefined,
          inputValues: args.inputs && typeof args.inputs === 'object' ? args.inputs : undefined,
          sessionId: boundSessionId,
        });
        console.log(`[generation.submit] 已入队 taskId=${task.id} status=${task.status}`);
        const routedResult = { ...route, taskId: task.id };
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              taskId: task.id,
              status: task.status,
              workflowId: task.workflowId,
              providerId: task.providerId,
              route: routedResult,
              message: routed ? `任务已提交（已自动路由到 ${workflowId}）` : '任务已成功提交至队列',
            }),
          }],
        };
      }

      case 'generation.status': {
        if (!statusPollingEnabled()) {
          return {
            content: [{ type: 'text', text: '状态轮询已关闭：生成进度与产物会通过事件流自动推送，无需查询任务状态' }],
            isError: true,
          };
        }
        if (!args.taskId) return { content: [{ type: 'text', text: '错误: taskId 为必填参数' }], isError: true };
        const task = taskQueue.get(String(args.taskId));
        if (!task) return { content: [{ type: 'text', text: `未找到任务: ${args.taskId}` }], isError: true };
        const safeTask = {
          id: task.id,
          type: task.type,
          status: task.status,
          workflowId: task.workflowId,
          providerId: task.providerId,
          prompt: task.prompt,
          error: task.error,
          stages: task.stages,
          ratio: task.ratio,
          size: task.size,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
          outputCount: task.outputs?.length ?? 0,
        };
        return { content: [{ type: 'text', text: JSON.stringify(safeTask, null, 2) }] };
      }

      case 'generation.cancel': {
        if (!args.taskId) return { content: [{ type: 'text', text: '错误: taskId 为必填参数' }], isError: true };
        const canceled = taskQueue.cancel(String(args.taskId));
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              taskId: args.taskId,
              canceled,
              message: canceled ? '任务已成功取消' : '任务不存在或已在终止状态',
            }),
          }],
        };
      }

      case 'canvas.list': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ canvases: options.canvas.list() }, null, 2) }] };
      }

      case 'canvas.create': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        try {
          const kind = args.kind === 'short-video' ? 'short-video' : undefined;
          const stage = typeof args.stage === 'string' && SHORT_VIDEO_STAGES.includes(args.stage as ShortVideoStage)
            ? (args.stage as ShortVideoStage)
            : undefined;
          const result = await options.canvas.create({
            id: typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined,
            title: typeof args.title === 'string' ? args.title : undefined,
            kind,
            stage,
          }, context?.sessionId);
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                canvasId: result.canvas.id,
                title: result.canvas.title,
                ...(result.canvas.workflow ? { workflow: result.canvas.workflow } : {}),
                nodeCount: result.canvas.nodes.length,
              }, null, 2),
            }],
          };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.set_stage': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const stage = typeof args.stage === 'string' && SHORT_VIDEO_STAGES.includes(args.stage as ShortVideoStage)
          ? (args.stage as ShortVideoStage)
          : undefined;
        if (!stage) {
          return { content: [{ type: 'text', text: '错误: stage 必须是 concept/script/asset/video/assembly 之一' }], isError: true };
        }
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        try {
          const result = await options.canvas.setStage(canvasId, stage, context?.sessionId);
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                canvasId: result.canvas.id,
                workflow: result.canvas.workflow,
              }, null, 2),
            }],
          };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.get': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const doc = options.canvas.get(canvasId);
        if (!doc) return { content: [{ type: 'text', text: `画布不存在: ${canvasId}` }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(summarizeCanvasForLlm(doc), null, 2) }] };
      }

      case 'canvas.add_nodes': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const nodes = Array.isArray(args.nodes) ? (args.nodes as AddCanvasNodeInput[]) : [];
        if (nodes.length === 0) return { content: [{ type: 'text', text: '错误: nodes 必须为非空数组' }], isError: true };
        try {
          const result = await options.canvas.addNodes(canvasId, nodes, context?.sessionId);
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                canvasId: result.canvas.id,
                created: result.created.map(n => ({ id: n.id, kind: n.kind, title: n.title, stage: n.stage, x: n.x, y: n.y })),
              }, null, 2),
            }],
          };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.update_nodes': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const updates = Array.isArray(args.updates) ? (args.updates as UpdateCanvasNodeInput[]) : [];
        if (updates.length === 0) return { content: [{ type: 'text', text: '错误: updates 必须为非空数组' }], isError: true };
        try {
          const result = await options.canvas.updateNodes(canvasId, updates, context?.sessionId);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, updated: result.updated }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.delete_nodes': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const nodeIds = Array.isArray(args.nodeIds) ? args.nodeIds.map(String) : [];
        try {
          const result = await options.canvas.deleteNodes(canvasId, nodeIds, context?.sessionId);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, deleted: result.deleted }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.connect': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const links = Array.isArray(args.links) ? (args.links as ConnectCanvasInput[]) : [];
        if (links.length === 0) return { content: [{ type: 'text', text: '错误: links 必须为非空数组' }], isError: true };
        try {
          const result = await options.canvas.connect(canvasId, links, context?.sessionId);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, connected: result.connected }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.disconnect': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const edgeIds = Array.isArray(args.edgeIds) ? args.edgeIds.map(String) : [];
        try {
          const result = await options.canvas.disconnect(canvasId, edgeIds, context?.sessionId);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, removed: result.removed }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.run_node': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';
        if (!nodeId) return { content: [{ type: 'text', text: '错误: nodeId 为必填参数' }], isError: true };
        try {
          const result = await options.canvas.runNode(canvasId, nodeId, context?.sessionId);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId, nodeId, ...result }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'gateway.status': {
        if (!options.gateway) return { content: [{ type: 'text', text: '网关管理功能未启用' }], isError: true };
        try {
          return { content: [{ type: 'text', text: JSON.stringify(await options.gateway.status(), null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'gateway.models.refresh': {
        if (!options.gateway) return { content: [{ type: 'text', text: '网关管理功能未启用' }], isError: true };
        try {
          return { content: [{ type: 'text', text: JSON.stringify(await options.gateway.refreshModels(), null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      default:
        return { content: [{ type: 'text', text: `未知工具: ${name}` }], isError: true };
    }
  }

  async function handleRpcMessage(reqBody: any, context?: McpRequestContext): Promise<JsonRpcResponse> {
    const id = reqBody?.id ?? null;
    const method = reqBody?.method;
    const params = reqBody?.params || {};

    if (!method || typeof method !== 'string') {
      return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request: missing method' } };
    }

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'minidream-mcp', version: '2.0.0' },
        },
      };
    }

    if (method === 'tools/list') {
      const tools = statusPollingEnabled()
        ? MCP_TOOLS
        : MCP_TOOLS
            .filter(tool => tool.name !== 'generation.status')
            .map(tool =>
              tool.name === 'generation.submit'
                ? { ...tool, description: tool.description + '（提交后任务自动执行，进度与产物会通过事件流自动推送，无需轮询状态）' }
                : tool,
            );
      return { jsonrpc: '2.0', id, result: { tools } };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      if (!toolName || typeof toolName !== 'string') {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: missing tool name' } };
      }
      const callRes = await handleToolCall(toolName, toolArgs, context);
      return { jsonrpc: '2.0', id, result: callRes };
    }

    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  return {
    start(): Promise<{ port: number; url: string }> {
      return new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

          if (req.method === 'OPTIONS') {
            res.writeHead(200);
            res.end();
            return;
          }

          if (req.method === 'GET' && (req.url === '/' || req.url === '/health')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'ok', server: 'minidream-mcp' }));
            return;
          }

          if (req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Method Not Allowed' }));
            return;
          }

          let bodyText = '';
          req.on('data', chunk => (bodyText += chunk));
          req.on('end', async () => {
            try {
              const jsonBody = JSON.parse(bodyText);
              const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
              const sessionId = reqUrl.searchParams.get('sessionId')?.trim() || undefined;
              const rpcResponse = await handleRpcMessage(jsonBody, sessionId ? { sessionId } : undefined);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(rpcResponse));
            } catch (err: any) {
              const errResponse: JsonRpcResponse = {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: `Parse error: ${err?.message || String(err)}` },
              };
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(errResponse));
            }
          });
        });

        server.listen(options.port ?? 0, '127.0.0.1', () => {
          const addr = server?.address() as AddressInfo;
          serverUrl = `http://127.0.0.1:${addr.port}`;
          resolve({ port: addr.port, url: serverUrl });
        });

        server.on('error', reject);
      });
    },

    close(): Promise<void> {
      return new Promise(resolve => {
        if (server) {
          server.close(() => {
            server = null;
            serverUrl = undefined;
            resolve();
          });
        } else {
          resolve();
        }
      });
    },

    getUrl(): string | undefined {
      return serverUrl;
    },

    handleRpcMessage(reqBody: any, context?: McpRequestContext): Promise<JsonRpcResponse> {
      return handleRpcMessage(reqBody, context);
    },
  };
}
