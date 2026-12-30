import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TaskQueue } from '../tasks/queue.js';
import { getWorkflows, refreshWorkflows, type WorkflowSpec } from '../workflow.js';
import { generatePluginSkill } from '../workflow-skill.js';
import { assertValidRefFile, getGlobalSkill, listGlobalSkills } from '../global-skills.js';
import {
  buildWorkflowInputForm,
  normalizeFormSubmission,
  validateWorkflowForm,
} from '../workflow-form.js';
import type { ErrorLogStore } from '../error-log.js';
import type { VideoClipInfo } from '../video-assembly.js';
import { summarizeCanvasForLlm, type AddCanvasNodeInput, type ConnectCanvasInput, type UpdateCanvasNodeInput } from '../canvas-ops.js';
import type { CanvasDocument, CanvasSummary, ShortVideoStage } from '../canvas-store.js';
import { SHORT_VIDEO_STAGES } from '../canvas-store.js';
import { auditCanvasGates, type CanvasGateWarning } from '../canvas-gates.js';
import type { JsonRpcResponse, McpCallToolResult, McpToolDescriptor } from './types.js';

export interface CanvasVideoInfo extends VideoClipInfo {
  canvasId: string;
  nodeId: string;
  title: string;
  url?: string;
}

export interface CanvasVideoFrameOptions {
  frame?: number;
  time?: number;
  format?: 'jpeg' | 'png';
  maxDimension?: number;
}

export interface CanvasVideoFrameResult {
  info: CanvasVideoInfo;
  frame: {
    data?: Buffer;
    dataBase64: string;
    mimeType: string;
    width: number;
    height: number;
    frame: number;
    time: number;
  };
}

export interface CanvasImageViewResult {
  info: Record<string, unknown>;
  image: {
    dataBase64: string;
    mimeType: string;
  };
}

export interface CanvasMcpBridge {
  list(): CanvasSummary[];
  getSessionCanvasId?: (sessionId: string) => string | undefined;
  create(
    input: { id?: string; title?: string; kind?: 'short-video'; stage?: ShortVideoStage },
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument }>;
  get(id: string): CanvasDocument | null;
  setStage(id: string, stage: ShortVideoStage, sessionId?: string): Promise<{ canvas: CanvasDocument; warnings?: CanvasGateWarning[] }>;
  addNodes(
    id: string,
    nodes: AddCanvasNodeInput[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; created: Array<Record<string, any>>; warnings?: CanvasGateWarning[] }>;
  updateNodes(
    id: string,
    updates: UpdateCanvasNodeInput[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; updated: string[]; warnings?: CanvasGateWarning[] }>;
  deleteNodes(
    id: string,
    nodeIds: string[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; deleted: string[] }>;
  connect(
    id: string,
    links: ConnectCanvasInput[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; connected: Array<Record<string, any>>; warnings?: CanvasGateWarning[] }>;
  disconnect(
    id: string,
    edgeIds: string[],
    sessionId?: string,
  ): Promise<{ canvas: CanvasDocument; removed: string[] }>;
  runNode(id: string, nodeId: string, sessionId?: string): Promise<Record<string, unknown> & { status: string; warnings?: CanvasGateWarning[] }>;
  imageView?(id: string, nodeId: string): Promise<CanvasImageViewResult>;
  videoInfo?(id: string, nodeId: string): Promise<CanvasVideoInfo>;
  videoFrame?(id: string, nodeId: string, options?: CanvasVideoFrameOptions): Promise<CanvasVideoFrameResult>;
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
  errorLog?: ErrorLogStore;
  skillsRoot?: string;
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
    requiredInputs: spec.inputs.filter(i => !i.hidden && !i.primary && i.required).map(i => i.id),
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
    ...(spec.loras?.length ? {
      loraGroups: spec.loras
        .filter(group => group.rows.length > 0)
        .map(group => ({
          node: group.node,
          ...(group.title ? { title: group.title } : {}),
          rows: group.rows.map(row => ({
            row: row.key,
            name: row.name,
            strength: row.strength,
            enabled: row.on,
          })),
        })),
    } : {}),
  }));
}

const MCP_TOOLS: McpToolDescriptor[] = [
  {
    name: 'skill.list',
    description: '列出系统全部全局创作/流程 Skill（如 short-video-script、moody-h3-prompt-writing 及用户自定义 Skill）的 id、名称、简介与可用参考文档列表。区分于仅描述单个模型契约的 workflow.skill。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'skill.read',
    description: '读取指定全局创作/流程 Skill 的完整 SKILL.md 正文（或传入 refFile 读取其 references/*.md 参考文档）。涉及短视频剧本、空镜/白底资产规划、H3 六段式提示词规范或自定义 Skill 时必须调用本工具获取完整规则。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '全局 Skill ID（来自 skill.list 或系统提示列表，如 short-video-script、moody-h3-prompt-writing）' },
        refFile: { type: 'string', description: '可选：references/ 目录下的参考文档文件名（如 full-reference-guide.md）' },
      },
      required: ['id'],
    },
  },
  {
    name: 'workflow.list',
    description: '获取系统支持的模型（网关工作流）列表：id、名称、用途描述、输入输出类型、可调参数及 LoRA 加载器（loraGroups）与用途说明。选择模型前先调用本工具；向用户介绍时用简洁自然语言总结，不要把原始 JSON 贴给用户。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workflow.form',
    description: '从网关实时获取指定模型的结构化输入表单（包含全部文本/媒体/参数字段、必填项、类型、枚举选项、范围、LoRA 加载器 loraGroups 与 submissionTemplate）。LoRA 通过 formValues.lora_overrides 覆盖；执行 generation.submit 或创建画布生成节点前必须先调用本工具，并严格按表单填写 formValues。',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: '模型 ID（来自 workflow.list）' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'workflow.skill',
    description: '仅获取单个网关模型的详细使用说明（输入槽位、参数与模型专属提示词契约），不包含分镜/资产方法论；全局创作规范请调用 skill.read。填报字段以 workflow.form 返回的结构化表单为准；不要原样转贴给用户。',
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
    description: '按 workflow.form 返回的结构化输入表单提交生成任务入队（支持图片生成、图片参考编辑与视频生成）。优先传入 formValues 与 files，兼容 prompt/images/videos/params。',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: '模型 ID（来自 workflow.list）' },
        formValues: {
          type: 'object',
          description: '按 workflow.form 的 submissionTemplate.formValues 逐项填写的结构化表单值（含全部必填文本如 prompt/negative 与必填参数）。',
        },
        files: {
          type: 'object',
          description: '按 workflow.form 的 submissionTemplate.files 填写的媒体槽位映射，键为槽位 id，值为文件名或文件名数组。',
        },
        prompt: { type: 'string', description: '主提示词（兼容字段；若已在 formValues.prompt 填写可省略）' },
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
          description: '可选的参数覆盖项（兼容字段，建议统一写入 formValues）。',
        },
        inputs: {
          type: 'object',
          description: '可选的输入值覆盖项（兼容字段，建议统一写入 formValues）。',
        },
        lora_overrides: {
          type: 'array',
          description: '可选的 LoRA 行覆盖数组（字段同 formValues.lora_overrides：node、row?、name?、strength?、enabled?），用于调节模型暴露的 LoRA；不传保持网关预设。',
          items: {
            type: 'object',
            properties: {
              node: { type: 'string' },
              row: { type: 'string' },
              name: { type: 'string' },
              strength: { type: 'number' },
              enabled: { type: 'boolean' },
            },
            required: ['node'],
          },
        },
        sessionId: {
          type: 'string',
          description: '当前对话的会话 ID（通常由服务端自动注入，仅为兼容手动调用保留；使用 @imageN/@videoN 时由后端据此解析会话素材）。',
        },
      },
      required: ['workflowId'],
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
    description: '在画布上新增 text（剧本/笔记）、generator（生成器）、custom（插件自定义节点，如 video-frame 抽帧）或 image/video（媒体）节点；支持按 stage（script/asset/scene/video）自动分列排布。image/video 节点可通过 source/assetName 直接引用会话素材（如 image6 / video1）、会话素材文件名、/api/chat-media/…、/api/drafts/…，也可通过 url 或 draftId 指定；服务端会解析为真实画布媒体节点，可继续用 canvas.connect 连到 generator 槽位。custom 节点从 custom_nodes/<目录>/manifest.json 自动发现，通过 pluginId 指定插件、params 传字段值。generator 节点的 LoRA 覆盖写入 paramValues.lora_overrides（也可直接在节点对象上传 lora_overrides，服务端会归一化到 paramValues）。新增 generator 时会自动预创建一个空 url 的 image/video 输出节点（并在 created 中返回），可立即用它的 id 通过 canvas.connect 连到下游节点；后续运行只复用该同一输出节点，多次生成结果作为 takes 追加，可通过 canvas.update_nodes 的 activeTakeId 切换当前输出，因此可在生成前先搭好完整连线',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        nodes: {
          type: 'array',
          description: '要创建的节点数组，每项支持 kind(text|generator|custom|image|video)、title、stage(script|asset|scene|video)、content/tone、source/assetName/url/draftId/selected(image/video 导入)、pluginId/params(custom 插件字段，如 video-frame 的 params.frame：0 起，-1 为最后一帧) 或 workflowId/prompt/textInputs/paramValues/paramValues.lora_overrides(或顶层 lora_overrides)/ratio',
          items: { type: 'object' },
        },
      },
      required: ['nodes'],
    },
  },
  {
    name: 'canvas.update_nodes',
    description: '修改画布上已有节点的标题、位置、内容、提示词、参数、LoRA 覆盖、工作流，或 image/video 输出节点的当前 Take（activeTakeId，将该 Take 设为下游使用的输出）与 selected 采用标记（同一 ASSET-x 仅应保留唯一 selected: true）。每个 generator 只有一个输出媒体节点，其多次生成结果保存在 takes 数组中；切换 activeTakeId 后节点 url/assetId 会同步为当前采用产物。更新 generator 的 LoRA 时把 lora_overrides 写入 paramValues.lora_overrides，也可在更新项顶层直接传 lora_overrides（服务端会归一化落库）',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        updates: {
          type: 'array',
          description: '更新项数组，每项必须包含 id；image/video 输出节点支持 activeTakeId(string) 切换当前 Take（从节点 takes 中取 id）、selected(boolean) 设置采用版本',
          items: { type: 'object' },
        },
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
          description: '连线列表，每项含 sourceId（image/video 节点）、targetId（generator 节点）、targetInputId（目标输入槽位 id，必须使用 workflow.form 中该槽位的真实 id；file_list 多图槽位所有连线都填同一个槽位 id，如 images，不要自造 images_1/images_2，连接顺序即传入顺序）',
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
    description: '触发画布上某个 generator 或 custom 节点执行：generator 提交到统一任务队列并在完成后生成真实 image/video 结果节点；custom 节点按插件清单执行（如 video-frame 从已连接的 video 输入按 params.frame 抽帧，产出 image 并原地显示、可继续作为图像参考连接到生成器）',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        nodeId: { type: 'string', description: '要执行的 generator 或 custom 节点 ID' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'canvas.image_view',
    description: '查看画布中某个已生成 image 节点的实际画面（返回元信息与图片内容，用于资产→视频前的视觉复核与 A/B 选片）。nodeId 来自 canvas.get 中 kind=image 的节点',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为当前会话绑定画布' },
        nodeId: { type: 'string', description: '图片节点 ID（来自 canvas.get 中 kind=image 的节点）' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'canvas.video_info',
    description: '获取画布中视频节点的元信息：帧数（frameCount）、帧率（fps）、时长（duration 秒）、分辨率（width/height）、是否有音轨（hasAudio）与节点标题。nodeId 来自 canvas.get 中 kind=video 的节点',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为当前会话绑定画布' },
        nodeId: { type: 'string', description: '视频节点 ID（来自 canvas.get 中 kind=video 的节点）' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'canvas.video_frame',
    description: '从画布视频节点的任意一帧抽帧并作为图片返回（可直接用于视觉检查画面/动作/连续性）。支持按帧索引 frame（0 起，-1 表示最后一帧）或时间 time（秒）指定，不传默认第 0 帧。结果同时包含视频元信息与抽帧元信息',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为当前会话绑定画布' },
        nodeId: { type: 'string', description: '视频节点 ID' },
        frame: { type: 'integer', description: '目标帧索引，从 0 开始，-1 表示最后一帧；与 time 二选一，frame 优先' },
        time: { type: 'number', description: '目标时间点（秒）；与 frame 二选一' },
        format: { type: 'string', enum: ['jpeg', 'png'], description: '输出图片格式，默认 jpeg' },
        maxDimension: { type: 'integer', description: '输出图片最大边长，默认 960' },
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
      const targetTag = args.workflowId ? ` [${args.workflowId}]` : args.id ? ` [${args.id}${args.refFile ? `/${args.refFile}` : ''}]` : args.taskId ? ` [${args.taskId}]` : '';
      onActivity?.(`agent → ${name}${targetTag}`);
    } catch {
      // 忽略回调异常
    }

    switch (name) {
      case 'skill.list': {
        const skills = listGlobalSkills(options.skillsRoot).map(skill => ({
          id: skill.id,
          name: skill.name,
          description: skill.description,
          builtin: skill.builtin,
          references: skill.references,
        }));
        return { content: [{ type: 'text', text: JSON.stringify(skills, null, 2) }] };
      }

      case 'skill.read': {
        if (typeof args.id !== 'string' || !args.id.trim()) {
          return { content: [{ type: 'text', text: '错误: id 为必填参数' }], isError: true };
        }
        try {
          const detail = getGlobalSkill(args.id, options.skillsRoot);
          if (!detail) {
            return { content: [{ type: 'text', text: `未找到全局 Skill: ${args.id}` }], isError: true };
          }
          if (args.refFile !== undefined && args.refFile !== null && String(args.refFile).trim()) {
            const safeRef = assertValidRefFile(String(args.refFile));
            const found = detail.referenceFiles.find(file => file.name === safeRef);
            if (!found) {
              return {
                content: [{
                  type: 'text',
                  text: `未找到参考文档: ${detail.id}/references/${safeRef}（可用：${detail.references.join(', ') || '无'}）`,
                }],
                isError: true,
              };
            }
            return { content: [{ type: 'text', text: found.content }] };
          }
          const refNote = detail.references.length > 0
            ? `\n\n> 可用参考文档（通过 \`skill.read({ id: "${detail.id}", refFile })\` 读取）：${detail.references.join(', ')}\n`
            : '';
          return { content: [{ type: 'text', text: `${detail.content}${refNote}` }] };
        } catch (err) {
          return {
            content: [{ type: 'text', text: `读取全局 Skill 失败: ${err instanceof Error ? err.message : String(err)}` }],
            isError: true,
          };
        }
      }

      case 'workflow.list': {
        const models = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        return { content: [{ type: 'text', text: JSON.stringify(summarizeModels(models), null, 2) }] };
      }

      case 'workflow.form': {
        if (typeof args.workflowId !== 'string' || !args.workflowId.trim()) {
          return { content: [{ type: 'text', text: '错误: workflowId 为必填参数' }], isError: true };
        }
        const spec = await findModel(String(args.workflowId));
        if (!spec) {
          return { content: [{ type: 'text', text: `未找到模型: ${args.workflowId}` }], isError: true };
        }
        return { content: [{ type: 'text', text: JSON.stringify(buildWorkflowInputForm(spec), null, 2) }] };
      }

      case 'workflow.skill': {
        if (typeof args.workflowId !== 'string' || !args.workflowId.trim()) {
          return { content: [{ type: 'text', text: '错误: workflowId 为必填参数' }], isError: true };
        }
        const spec = await findModel(String(args.workflowId));
        if (!spec) {
          return { content: [{ type: 'text', text: `未找到模型: ${args.workflowId}` }], isError: true };
        }
        const skillText = `${generatePluginSkill(spec)}\n> 提示：提交任务前必须调用 \`workflow.form\` 获取结构化输入表单并按 \`submissionTemplate.formValues\` 填写。\n`;
        return { content: [{ type: 'text', text: skillText }] };
      }

      case 'generation.submit': {
        if (!args.workflowId) {
          return { content: [{ type: 'text', text: '错误: workflowId 为必填参数' }], isError: true };
        }
        const requestedWorkflowId = String(args.workflowId);
        const spec = await findModel(requestedWorkflowId);
        if (!spec) {
          return { content: [{ type: 'text', text: `未找到模型: ${requestedWorkflowId}` }], isError: true };
        }
        const boundSessionId = context?.sessionId || (args.sessionId ? String(args.sessionId) : undefined);
        const initialNormalized = normalizeFormSubmission(spec, {
          formValues: args.formValues && typeof args.formValues === 'object' ? args.formValues : undefined,
          files: args.files && typeof args.files === 'object' ? args.files : undefined,
          prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
          params: args.params && typeof args.params === 'object' ? args.params : undefined,
          inputs: args.inputs && typeof args.inputs === 'object' ? args.inputs : undefined,
          images: Array.isArray(args.images) ? args.images : undefined,
          videos: Array.isArray(args.videos) ? args.videos : undefined,
          lora_overrides: args.lora_overrides !== undefined ? args.lora_overrides : args.loraOverrides,
        });
        let workflowId = spec.id;
        const promptText = initialNormalized.prompt;
        const hasImages = initialNormalized.images.length > 0;
        const hasVideos = initialNormalized.videos.length > 0;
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
        const submitSpec = routed ? (await findModel(workflowId)) ?? spec : spec;
        const normalized = routed
          ? normalizeFormSubmission(submitSpec, {
              formValues: args.formValues && typeof args.formValues === 'object' ? args.formValues : undefined,
              files: args.files && typeof args.files === 'object' ? args.files : undefined,
              prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
              params: args.params && typeof args.params === 'object' ? args.params : undefined,
              inputs: args.inputs && typeof args.inputs === 'object' ? args.inputs : undefined,
              images: Array.isArray(args.images) ? args.images : undefined,
              videos: Array.isArray(args.videos) ? args.videos : undefined,
              lora_overrides: args.lora_overrides !== undefined ? args.lora_overrides : args.loraOverrides,
            })
          : initialNormalized;

        const validation = validateWorkflowForm(submitSpec, normalized);
        if (!validation.ok) {
          const summaryMsg = validation.errors.map(e => e.message).join('；');
          options.errorLog?.record({
            source: 'mcp_form_validation',
            code: 'FORM_VALIDATION_FAILED',
            workflowId: submitSpec.id,
            sessionId: boundSessionId,
            message: `模型 ${submitSpec.id} 表单校验失败：${summaryMsg}`,
            details: {
              errors: validation.errors,
              submittedFormValues: normalized.formValues,
              submittedFileSlots: Object.keys(normalized.files),
            },
          });
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: false,
                code: 'FORM_VALIDATION_FAILED',
                workflowId: submitSpec.id,
                errors: validation.errors,
                requiredFieldIds: validation.form.requiredFieldIds,
                hint: '请先调用 workflow.form 获取结构化输入表单，按 fields 补齐全部必填项与合法取值后重试 generation.submit。',
              }, null, 2),
            }],
            isError: true,
          };
        }

        const resolveAssetLabel = (raw: string): string => {
          const trimmed = raw.trim();
          if (!/^@?(image|video)\d+$/i.test(trimmed)) return raw;
          return sessionAssetResolver?.(boundSessionId, trimmed) ?? raw;
        };
        const resolvedImages = validation.data.images.map(resolveAssetLabel);
        const resolvedVideos = validation.data.videos.map(resolveAssetLabel);
        console.log(
          `[generation.submit] workflowId=${requestedWorkflowId}${routed ? ` -> ${workflowId}` : ''} ` +
            `intent=${intent} images=${resolvedImages.length} videos=${resolvedVideos.length} ` +
            `prompt=${validation.data.prompt.slice(0, 300)}`,
        );
        const route: WorkflowRoute = {
          requestedWorkflowId,
          finalWorkflowId: workflowId,
          providerId: 'default',
          intent,
          referenceImageCount: resolvedImages.length,
          referenceVideoCount: resolvedVideos.length,
          forced: routed,
          reason: routedReason,
        };
        const task = taskQueue.submit({
          workflowId,
          providerId: 'default',
          prompt: validation.data.prompt,
          images: resolvedImages.length > 0 ? resolvedImages : undefined,
          videos: resolvedVideos.length > 0 ? resolvedVideos : undefined,
          params: Object.keys(validation.data.params).length > 0 ? validation.data.params : undefined,
          inputValues: Object.keys(validation.data.inputValues).length > 0 ? validation.data.inputValues : undefined,
          sessionId: boundSessionId,
        });
        console.log(`[generation.submit] 已入队 taskId=${task.id} status=${task.status}`);
        const routedResult = { ...route, taskId: task.id };
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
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
                ...(result.warnings?.length ? { warnings: result.warnings } : {}),
              }, null, 2),
            }],
          };
        } catch (err) {
          options.errorLog?.record({
            source: 'mcp_tool',
            code: 'CANVAS_GATE_BLOCKED',
            sessionId: context?.sessionId,
            message: `canvas.set_stage 被拦截: ${(err as Error).message}`,
            details: { canvasId, stage },
          });
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.get': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const doc = options.canvas.get(canvasId);
        if (!doc) return { content: [{ type: 'text', text: `画布不存在: ${canvasId}` }], isError: true };
        const specs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        const warnings = auditCanvasGates(doc, specs);
        const summary = summarizeCanvasForLlm(doc);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ...summary,
              ...(warnings.length ? { warnings } : {}),
            }, null, 2),
          }],
        };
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
                ...(result.warnings?.length ? { warnings: result.warnings } : {}),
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
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                canvasId: result.canvas.id,
                updated: result.updated,
                ...(result.warnings?.length ? { warnings: result.warnings } : {}),
              }, null, 2),
            }],
          };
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
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                canvasId: result.canvas.id,
                connected: result.connected,
                ...(result.warnings?.length ? { warnings: result.warnings } : {}),
              }, null, 2),
            }],
          };
        } catch (err) {
          options.errorLog?.record({
            source: 'mcp_tool',
            code: 'CANVAS_GATE_BLOCKED',
            sessionId: context?.sessionId,
            message: `canvas.connect 被拦截: ${(err as Error).message}`,
            details: { canvasId, links },
          });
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
          options.errorLog?.record({
            source: 'mcp_tool',
            code: 'CANVAS_GATE_BLOCKED',
            sessionId: context?.sessionId,
            message: `canvas.run_node 被拦截: ${(err as Error).message}`,
            details: { canvasId, nodeId },
          });
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.image_view': {
        if (!options.canvas?.imageView) return { content: [{ type: 'text', text: '画布图片查看能力未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';
        if (!nodeId) return { content: [{ type: 'text', text: '错误: nodeId 为必填参数' }], isError: true };
        try {
          const result = await options.canvas.imageView(canvasId, nodeId);
          return {
            content: [
              { type: 'text', text: JSON.stringify({ ok: true, ...result.info }, null, 2) },
              { type: 'image', data: result.image.dataBase64, mimeType: result.image.mimeType },
            ],
          };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.video_info': {
        if (!options.canvas?.videoInfo) return { content: [{ type: 'text', text: '画布视频信息能力未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';
        if (!nodeId) return { content: [{ type: 'text', text: '错误: nodeId 为必填参数' }], isError: true };
        try {
          const info = await options.canvas.videoInfo(canvasId, nodeId);
          return { content: [{ type: 'text', text: JSON.stringify(info, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.video_frame': {
        if (!options.canvas?.videoFrame) return { content: [{ type: 'text', text: '画布视频抽帧能力未启用' }], isError: true };
        const canvasId = resolveCanvasId(args.canvasId, context?.sessionId);
        const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';
        if (!nodeId) return { content: [{ type: 'text', text: '错误: nodeId 为必填参数' }], isError: true };
        if (args.frame !== undefined && (typeof args.frame !== 'number' || !Number.isInteger(args.frame))) {
          return { content: [{ type: 'text', text: '错误: frame 必须是非负整数或 -1' }], isError: true };
        }
        if (args.frame !== undefined && args.frame < 0 && args.frame !== -1) {
          return { content: [{ type: 'text', text: '错误: frame 必须是非负整数或 -1（最后一帧）' }], isError: true };
        }
        if (args.time !== undefined && (typeof args.time !== 'number' || !Number.isFinite(args.time) || args.time < 0)) {
          return { content: [{ type: 'text', text: '错误: time 必须是非负秒数' }], isError: true };
        }
        const format = args.format === 'png' ? 'png' : 'jpeg';
        const maxDimension = typeof args.maxDimension === 'number' && Number.isFinite(args.maxDimension) && args.maxDimension > 0
          ? Math.round(args.maxDimension)
          : undefined;
        try {
          const result = await options.canvas.videoFrame(canvasId, nodeId, {
            ...(args.frame !== undefined ? { frame: args.frame as number } : {}),
            ...(args.frame === undefined && args.time !== undefined ? { time: args.time as number } : {}),
            format,
            ...(maxDimension !== undefined ? { maxDimension } : {}),
          });
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: true,
                  ...result.info,
                  extractedFrame: {
                    frame: result.frame.frame,
                    time: result.frame.time,
                    width: result.frame.width,
                    height: result.frame.height,
                    mimeType: result.frame.mimeType,
                  },
                }, null, 2),
              },
              {
                type: 'image',
                data: result.frame.dataBase64,
                mimeType: result.frame.mimeType,
              },
            ],
          };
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
      if (callRes.isError && toolName !== 'generation.submit') {
        options.errorLog?.record({
          source: 'mcp_tool',
          code: 'MCP_TOOL_ERROR',
          workflowId: typeof toolArgs?.workflowId === 'string' ? toolArgs.workflowId : undefined,
          sessionId: context?.sessionId,
          message: `${toolName}: ${callRes.content?.[0]?.text ?? '工具调用失败'}`,
          details: { toolName, args: toolArgs },
        });
      }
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
