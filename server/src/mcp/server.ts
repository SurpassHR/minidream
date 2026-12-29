import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TaskQueue } from '../tasks/queue.js';
import { buildSpecsCached, type WorkflowSpec } from '../workflow.js';
import { summarizeWorkflowsForLlm } from '../workflow-plugin-api.js';
import { PLUGIN_SKILLS_DIR, generatePluginSkill, readPluginSkill } from '../workflow-skill.js';
import { parseModelRef } from '../providers.js';
import { summarizeCanvasForLlm, type AddCanvasNodeInput, type ConnectCanvasInput, type UpdateCanvasNodeInput } from '../canvas-ops.js';
import type { CanvasDocument, CanvasSummary } from '../canvas-store.js';
import type { JsonRpcRequest, JsonRpcResponse, McpCallToolResult, McpToolDescriptor } from './types.js';

export interface OnboardingMcpBridge {
  listProviders(): Array<{ id: string; name: string; baseUrl: string; enabled: boolean }>;
  testProvider(args: { providerId?: string; baseUrl?: string }): Promise<{ ok: boolean; baseUrl: string; health: unknown }>;
  createProvider(args: { name?: string; baseUrl: string }): Promise<{ provider: unknown; health: unknown }>;
  updateProvider(args: { id: string; name?: string; baseUrl?: string; enabled?: boolean }): Promise<{ provider: unknown }>;
  deleteProvider(args: { id: string }): Promise<{ ok: boolean }>;
  importModel(args: {
    providerId?: string;
    id?: string;
    name?: string;
    filePath?: string;
    workflowJson?: Record<string, any> | string;
  }): Promise<{ providerId: string; model: unknown }>;
  analyzeModel(args: { providerId?: string; modelId: string }): Promise<unknown>;
  configureModel(args: {
    providerId?: string;
    modelId: string;
    name?: string;
    description?: string;
    inputs?: any[];
    params?: any[];
    outputs?: any[];
  }): Promise<{ providerId: string; model: unknown }>;
  updateModelSkill(args: { providerId?: string; modelId: string; content: string }): Promise<{ ok: boolean; providerId: string; modelId: string }>;
  deleteModel(args: { providerId?: string; modelId: string }): Promise<{ ok: boolean }>;
}

export interface CanvasMcpBridge {
  list(): CanvasSummary[];
  get(id: string): CanvasDocument | null;
  addNodes(id: string, nodes: AddCanvasNodeInput[]): Promise<{ canvas: CanvasDocument; created: Array<Record<string, any>> }>;
  updateNodes(id: string, updates: UpdateCanvasNodeInput[]): Promise<{ canvas: CanvasDocument; updated: string[] }>;
  deleteNodes(id: string, nodeIds: string[]): Promise<{ canvas: CanvasDocument; deleted: string[] }>;
  connect(id: string, links: ConnectCanvasInput[]): Promise<{ canvas: CanvasDocument; connected: Array<Record<string, any>> }>;
  disconnect(id: string, edgeIds: string[]): Promise<{ canvas: CanvasDocument; removed: string[] }>;
  runNode(id: string, nodeId: string): Promise<{ taskId: string; status: string }>;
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
  /** 插件（工作流）启用判定：返回 false 的插件不会出现在 workflow.list，也无法提交 */
  isWorkflowEnabled?: (id: string) => boolean;
  /** Agent 是否可轮询生成状态：返回 false 时从工具列表移除 generation.status（进度改由 SSE 推送） */
  isStatusPollingEnabled?: () => boolean;
  /** 插件 Skill 文件目录；用于读取自定义 Skill，默认仓库默认提供商 Skill 目录 */
  skillsDir?: string;
  /** 按提供商解析 Skill 目录（多提供商场景覆盖 skillsDir） */
  skillsDirFor?: (providerId: string) => string;
  /** 聚合所有提供商的模型；未配置时仅返回默认提供商 */
  listModels?: () => Promise<Array<{ providerId: string; spec: WorkflowSpec }>>;
  /**
   * 把 workflowId（裸 modelId 或 provider/model）解析为明确提供商与模型。
   * 裸 id 在多个提供商存在同名模型时应抛错要求指明提供商。
   */
  resolveModel?: (ref: string) => Promise<{ providerId: string; spec: WorkflowSpec } | null>;
  /**
   * 会话素材标签解析：把 LLM 误传的 `@imageN`/`imageN`/`@videoN`/`videoN` 标签
   * 解析为已上传到 ComfyUI 的真实文件名；返回 undefined 时保留原值。
   */
  sessionAssetResolver?: (sessionId: string | undefined, label: string) => string | undefined;
  /** 画布编排桥接：配置后暴露 canvas.* MCP 工具 */
  canvas?: CanvasMcpBridge;
  /** 提供商与模型接入桥接：配置后暴露 provider.* 与 model.* MCP 工具 */
  onboarding?: OnboardingMcpBridge;
}

export interface McpServerInstance {
  start(): Promise<{ port: number; url: string }>;
  close(): Promise<void>;
  getUrl(): string | undefined;
  handleRpcMessage(reqBody: any): Promise<JsonRpcResponse>;
}

/** 图像放大/超分意图关键词（配合参考图自动路由到 SeedVR2 放大工作流） */
const UPSCALE_INTENT = /放大|超分|upscale|enlarge|提升分辨率|分辨率提升|高清化|变清晰|提高清晰|画质增强|画质提升|增强画质|锐化/i;

const MCP_TOOLS: McpToolDescriptor[] = [
  {
    name: 'workflow.list',
    description: '获取系统支持的工作流列表（紧凑摘要：id、名称、用途描述、输入输出类型与可调参数名及各自用途说明 description）。选择工作流前先调用本工具了解各工作流用途；向用户介绍工作流时用简洁的自然语言总结，不要把工具返回的原始 JSON 贴给用户。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'workflow.skill',
    description: '获取某个工作流插件的详细使用说明（Skill）：可控制的 widget 参数（含默认值/范围/选项/applyTo 联动）、输入素材要求与使用规则。选定 workflowId 后如需了解该插件的完整可调参数，调用本工具；不要把这些原始内容转贴给用户。',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: {
          type: 'string',
          description: '工作流插件 ID（来自 workflow.list）',
        },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'generation.submit',
    description: '创建并提交生成任务入队（支持图像生成、图像放大与视频生成）',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: {
          type: 'string',
          description: '工作流模板 ID（如 image_krea2_turbo_t2i、image_seedvr2_upscale 或 video-minimax-h3-t2v，详见 workflow.list）',
        },
        prompt: {
          type: 'string',
          description: '生图或视频的主提示词（已由导演扩写增强）',
        },
        images: {
          type: 'array',
          items: { type: 'string' },
          description: '参考图片文件名/本地路径/URL 列表，也可直接传用户指令中的 @imageN 标签（后端自动解析为对应文件）。用户提供的参考图已由系统上传到 ComfyUI input 目录（见对话【参考图片】段中的文件名），图生图/图生视频时必须按序传入',
        },
        videos: {
          type: 'array',
          items: { type: 'string' },
          description: '可选的输入视频本地路径或 URL 列表，也可直接传 @videoN 标签（后端自动解析为对应文件）',
        },
        params: {
          type: 'object',
          description: '可选的参数覆盖项，键为 workflow.list 返回的参数 id。除数值参数（steps/cfg/seed 等）外，文本类参数（如负面提示词、风格 tag）也通过这里传入，键如 text-551，值为字符串。',
        },
        inputs: {
          type: 'object',
          description: '可选的用户定义输入接口值，键为 workflow.skill/workflow.list 中的输入 id；用于 STRING、INT、FLOAT、BOOLEAN 等通用输入。主提示词仍必须使用 prompt。',
        },
        sessionId: {
          type: 'string',
          description: '关联的对话会话 ID，用于向当前对话展示实际工作流路由',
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
        taskId: {
          type: 'string',
          description: '任务 ID',
        },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'generation.cancel',
    description: '取消排队中或正在生成的任务，释放显存与系统资源',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: '要取消的任务 ID',
        },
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
    description: '在画布上新增 text（剧本/笔记）或 generator（文生图/场景/视频生成器）节点；支持按 stage（script/asset/scene/video）自动分列排布',
    inputSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string', description: '画布 ID，缺省为 default' },
        nodes: {
          type: 'array',
          description: '要创建的节点数组，每项支持 kind(text|generator)、title、stage(script|asset|scene|video)、content/tone 或 providerId/workflowId/prompt/textInputs/paramValues/ratio',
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
        updates: {
          type: 'array',
          description: '更新项数组，每项必须包含 id',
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
        nodeIds: {
          type: 'array',
          items: { type: 'string' },
          description: '要删除的节点 ID 列表',
        },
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
        edgeIds: {
          type: 'array',
          items: { type: 'string' },
        },
      },
      required: ['edgeIds'],
    },
  },
  {
    name: 'canvas.run_node',
    description: '触发画布上某个 generator 节点提交到统一任务队列执行（跨模型自动释放显存），完成后会自动在画布上生成真实 image/video 结果节点并建立 output 连线',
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
    name: 'provider.list',
    description: '列出已配置的 ComfyUI 提供商（id、名称、baseUrl、启用状态）',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'provider.test',
    description: '测试某个 ComfyUI 提供商地址或已有提供商 ID 的连通性与版本信息',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: { type: 'string', description: '已有提供商 ID（与 baseUrl 二选一）' },
        baseUrl: { type: 'string', description: '要测试的 ComfyUI 服务地址，如 http://127.0.0.1:8188' },
      },
    },
  },
  {
    name: 'provider.create',
    description: '新增 ComfyUI 提供商（建议先调用 provider.test 确认连通）',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '提供商显示名称' },
        baseUrl: { type: 'string', description: 'ComfyUI 服务地址' },
      },
      required: ['baseUrl'],
    },
  },
  {
    name: 'provider.update',
    description: '更新已有 ComfyUI 提供商的名称、地址或启用状态',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '提供商 ID' },
        name: { type: 'string' },
        baseUrl: { type: 'string' },
        enabled: { type: 'boolean' },
      },
      required: ['id'],
    },
  },
  {
    name: 'provider.delete',
    description: '删除指定 ComfyUI 提供商（执行前必须先向用户二次确认）',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '提供商 ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'model.import',
    description: '将 ComfyUI 工作流 JSON（内联或本地文件路径）导入到指定提供商并生成初始映射候选',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: { type: 'string', description: '目标提供商 ID，缺省 default' },
        id: { type: 'string', description: '可选模型 ID（slug）' },
        name: { type: 'string', description: '可选模型显示名称' },
        filePath: { type: 'string', description: '本地工作流 JSON 文件绝对路径' },
        workflowJson: { description: '内联 ComfyUI 工作流 JSON 对象或字符串' },
      },
    },
  },
  {
    name: 'model.analyze',
    description: '分析某个已导入工作流/模型的结构，返回自动识别的输入、可控制参数与输出候选清单',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: { type: 'string', description: '提供商 ID，缺省 default' },
        modelId: { type: 'string', description: '模型 ID' },
      },
      required: ['modelId'],
    },
  },
  {
    name: 'model.configure',
    description: '保存模型的正式输入/参数/输出映射（必须先展示分析结果并经用户确认后再调用）',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: { type: 'string', description: '提供商 ID，缺省 default' },
        modelId: { type: 'string', description: '模型 ID' },
        name: { type: 'string' },
        description: { type: 'string' },
        inputs: { type: 'array', items: { type: 'object' } },
        params: { type: 'array', items: { type: 'object' } },
        outputs: { type: 'array', items: { type: 'object' } },
      },
      required: ['modelId'],
    },
  },
  {
    name: 'model.update_skill',
    description: '按 provider-model-onboarding 规范写入或更新某个模型的 SKILL.md 使用说明',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: { type: 'string', description: '提供商 ID，缺省 default' },
        modelId: { type: 'string', description: '模型 ID' },
        content: { type: 'string', description: '完整 SKILL.md 内容' },
      },
      required: ['modelId', 'content'],
    },
  },
  {
    name: 'model.delete',
    description: '删除指定提供商下的模型映射与导入工作流（执行前必须先向用户二次确认）',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: { type: 'string', description: '提供商 ID，缺省 default' },
        modelId: { type: 'string', description: '模型 ID' },
      },
      required: ['modelId'],
    },
  },
];

export function createDirectorMCPServer(
  taskQueue: TaskQueue,
  isWorkflowEnabled?: (id: string) => boolean,
  isStatusPollingEnabled?: () => boolean,
  sessionAssetResolver?: (sessionId: string | undefined, label: string) => string | undefined,
  extra?: Partial<McpServerOptions>,
): McpServerInstance {
  return createMcpServer({ taskQueue, isWorkflowEnabled, isStatusPollingEnabled, sessionAssetResolver, ...extra });
}

export function createMcpServer(options: McpServerOptions): McpServerInstance {
  const { taskQueue, onActivity, isWorkflowEnabled, isStatusPollingEnabled } = options;
  const skillsDir = options.skillsDir ?? PLUGIN_SKILLS_DIR;
  const skillsDirOf = (providerId: string): string => options.skillsDirFor?.(providerId) ?? skillsDir;
  const workflowEnabled = isWorkflowEnabled ?? (() => true);
  const resolveModel = async (ref: string): Promise<{ providerId: string; spec: WorkflowSpec } | null> => {
    if (options.resolveModel) return options.resolveModel(ref);
    const parsed = parseModelRef(ref);
    if (parsed.providerId && parsed.providerId !== 'default') return null;
    const spec = (await buildSpecsCached()).find(s => s.id === parsed.modelId);
    return spec ? { providerId: 'default', spec } : null;
  };
  const statusPollingEnabled = isStatusPollingEnabled ?? (() => true);
  let server: http.Server | null = null;
  let serverUrl: string | undefined;

  async function handleToolCall(name: string, args: Record<string, any> = {}): Promise<McpCallToolResult> {
    try {
      onActivity?.(`agent → ${name}${args.workflowId ? ` [${args.workflowId}]` : ''}${args.taskId ? ` [${args.taskId}]` : ''}`);
    } catch {
      // 忽略回调异常
    }

    switch (name) {
      case 'workflow.list': {
        const models = options.listModels
          ? (await options.listModels()).filter(model => workflowEnabled(model.spec.id))
          : (await buildSpecsCached()).filter(s => workflowEnabled(s.id)).map(spec => ({ providerId: 'default', spec }));
        const summary = models.flatMap(model => summarizeWorkflowsForLlm([model.spec], model.providerId));
        return {
          content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
        };
      }

      case 'workflow.skill': {
        if (typeof args.workflowId !== 'string' || !args.workflowId.trim()) {
          return {
            content: [{ type: 'text', text: '错误: workflowId 为必填参数' }],
            isError: true,
          };
        }
        // 已有落盘 Skill 时直接按 provider/model 读取，避免为读取技能触发整份模型清单探测
        const quickRef = parseModelRef(String(args.workflowId));
        const quickProvider = quickRef.providerId ?? 'default';
        const quickSkill = readPluginSkill(quickRef.modelId, skillsDirOf(quickProvider));
        if (quickSkill) {
          if (!workflowEnabled(quickRef.modelId)) {
            return {
              content: [{ type: 'text', text: `插件「${quickRef.modelId}」未启用，无法获取其 Skill` }],
              isError: true,
            };
          }
          return { content: [{ type: 'text', text: quickSkill }] };
        }
        let resolved: { providerId: string; spec: WorkflowSpec } | null = null;
        try {
          resolved = await resolveModel(args.workflowId);
        } catch (error) {
          return {
            content: [{ type: 'text', text: (error as Error).message }],
            isError: true,
          };
        }
        if (!resolved) {
          return {
            content: [{ type: 'text', text: `未找到工作流: ${args.workflowId}` }],
            isError: true,
          };
        }
        const { providerId, spec } = resolved;
        if (!workflowEnabled(spec.id)) {
          return {
            content: [{ type: 'text', text: `插件「${spec.id}」未启用，无法获取其 Skill` }],
            isError: true,
          };
        }
        return {
          content: [{ type: 'text', text: readPluginSkill(spec.id, skillsDirOf(providerId)) ?? generatePluginSkill(spec) }],
        };
      }

      case 'generation.submit': {
        if (!args.workflowId || !args.prompt) {
          return {
            content: [{ type: 'text', text: '错误: workflowId 与 prompt 为必填参数' }],
            isError: true,
          };
        }
        const requestedWorkflowId = String(args.workflowId);
        let resolvedModel: { providerId: string; spec: WorkflowSpec } | null = null;
        try {
          resolvedModel = await resolveModel(requestedWorkflowId);
        } catch (error) {
          return {
            content: [{ type: 'text', text: `错误: ${(error as Error).message}` }],
            isError: true,
          };
        }
        if (!resolvedModel) {
          return {
            content: [{ type: 'text', text: `未找到工作流: ${requestedWorkflowId}` }],
            isError: true,
          };
        }
        let providerId = resolvedModel.providerId;
        let workflowId = resolvedModel.spec.id;
        const promptText = String(args.prompt || '');
        const hasImages = Array.isArray(args.images) && args.images.length > 0;
        const hasVideos = Array.isArray(args.videos) && args.videos.length > 0;
        const intent: WorkflowRouteIntent = hasVideos
          ? (hasImages ? 'image_to_video' : 'text_to_video')
          : hasImages
            ? (UPSCALE_INTENT.test(promptText) ? 'image_upscale' : 'image_to_image')
            : 'text_to_image';
        // 用户提供参考图且意图为图像放大/超分时，确定性路由到 SeedVR2 放大工作流，
        // 避免 Agent 误用文生图工作流（其无图像输入，参考图会被丢弃）。
        const routed =
          hasImages &&
          !hasVideos &&
          UPSCALE_INTENT.test(promptText) &&
          workflowId !== 'image_seedvr2_upscale';
        if (routed) {
          const upscale = await resolveModel('image_seedvr2_upscale').catch(() => null);
          if (upscale) {
            providerId = upscale.providerId;
            workflowId = upscale.spec.id;
          }
        }
        console.log(
          `[generation.submit] provider=${providerId} workflowId=${requestedWorkflowId}${routed ? ` -> ${workflowId}` : ''} ` +
            `intent=${intent} images=${hasImages ? args.images.length : 0} videos=${hasVideos ? args.videos.length : 0} ` +
            `prompt=${promptText.slice(0, 300)}`,
        );
        const route: WorkflowRoute = {
          requestedWorkflowId,
          finalWorkflowId: workflowId,
          providerId,
          intent,
          referenceImageCount: hasImages ? args.images.length : 0,
          referenceVideoCount: hasVideos ? args.videos.length : 0,
          forced: routed,
          reason: routed
            ? '检测到参考图与图像放大意图，后端强制使用 SeedVR2 图像放大工作流'
            : workflowId === requestedWorkflowId
              ? '沿用 Agent 请求的工作流'
              : '后端路由到兼容输入的工作流',
        };
        if (!workflowEnabled(workflowId)) {
          return {
            content: [{ type: 'text', text: `错误: 插件「${workflowId}」未启用，无法提交生成任务` }],
            isError: true,
          };
        }
        // 兜底解析素材标签：Agent 可能把用户指令中的 @imageN/@videoN 标签原样传入，
        // 而不是【参考图片】/【参考视频】段展示的真实文件名，导致 ComfyUI 校验失败。
        const resolveAssetLabel = (raw: string): string => {
          const trimmed = raw.trim();
          if (!/^@?(image|video)\d+$/i.test(trimmed)) return raw;
          return options.sessionAssetResolver?.(
            args.sessionId ? String(args.sessionId) : undefined,
            trimmed,
          ) ?? raw;
        };
        const task = taskQueue.submit({
          workflowId,
          providerId,
          prompt: String(args.prompt),
          images: Array.isArray(args.images) ? args.images.map(v => resolveAssetLabel(String(v))) : undefined,
          videos: Array.isArray(args.videos) ? args.videos.map(v => resolveAssetLabel(String(v))) : undefined,
          params: args.params && typeof args.params === 'object' ? args.params : undefined,
          inputValues: args.inputs && typeof args.inputs === 'object' ? args.inputs : undefined,
          sessionId: args.sessionId ? String(args.sessionId) : undefined,
        });
        console.log(`[generation.submit] 已入队 taskId=${task.id} status=${task.status}`);

        const routedResult = { ...route, taskId: task.id };

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                taskId: task.id,
                status: task.status,
                workflowId: task.workflowId,
                providerId: task.providerId,
                route: routedResult,
                message: routed
                  ? '任务已提交（检测到图像放大意图，已自动路由到 SeedVR2 图像放大工作流）'
                  : '任务已成功提交至队列',
              }),
            },
          ],
        };
      }

      case 'generation.status': {
        if (!statusPollingEnabled()) {
          return {
            content: [{ type: 'text', text: '状态轮询已关闭：生成进度与产物会通过事件流自动推送，无需查询任务状态' }],
            isError: true,
          };
        }
        if (!args.taskId) {
          return {
            content: [{ type: 'text', text: '错误: taskId 为必填参数' }],
            isError: true,
          };
        }
        const task = taskQueue.get(String(args.taskId));
        if (!task) {
          return {
            content: [{ type: 'text', text: `未找到任务: ${args.taskId}` }],
            isError: true,
          };
        }
        // 脱敏返回：产物会自动展示在界面上，不向 Agent 暴露内部文件名/路径/URL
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
        return {
          content: [{ type: 'text', text: JSON.stringify(safeTask, null, 2) }],
        };
      }

      case 'generation.cancel': {
        if (!args.taskId) {
          return {
            content: [{ type: 'text', text: '错误: taskId 为必填参数' }],
            isError: true,
          };
        }
        const canceled = taskQueue.cancel(String(args.taskId));
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                taskId: args.taskId,
                canceled,
                message: canceled ? '任务已成功取消' : '任务不存在或已在终止状态',
              }),
            },
          ],
        };
      }

      case 'canvas.list': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ canvases: options.canvas.list() }, null, 2) }] };
      }

      case 'canvas.get': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : 'default';
        const doc = options.canvas.get(canvasId);
        if (!doc) return { content: [{ type: 'text', text: `画布不存在: ${canvasId}` }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(summarizeCanvasForLlm(doc), null, 2) }] };
      }

      case 'canvas.add_nodes': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : 'default';
        const nodes = Array.isArray(args.nodes) ? (args.nodes as AddCanvasNodeInput[]) : [];
        if (nodes.length === 0) return { content: [{ type: 'text', text: '错误: nodes 必须为非空数组' }], isError: true };
        try {
          const result = await options.canvas.addNodes(canvasId, nodes);
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                canvasId: result.canvas.id,
                created: result.created.map(n => ({ id: n.id, kind: n.kind, title: n.title, x: n.x, y: n.y })),
              }, null, 2),
            }],
          };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.update_nodes': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : 'default';
        const updates = Array.isArray(args.updates) ? (args.updates as UpdateCanvasNodeInput[]) : [];
        if (updates.length === 0) return { content: [{ type: 'text', text: '错误: updates 必须为非空数组' }], isError: true };
        try {
          const result = await options.canvas.updateNodes(canvasId, updates);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, updated: result.updated }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.delete_nodes': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : 'default';
        const nodeIds = Array.isArray(args.nodeIds) ? args.nodeIds.map(String) : [];
        try {
          const result = await options.canvas.deleteNodes(canvasId, nodeIds);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, deleted: result.deleted }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.connect': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : 'default';
        const links = Array.isArray(args.links) ? (args.links as ConnectCanvasInput[]) : [];
        if (links.length === 0) return { content: [{ type: 'text', text: '错误: links 必须为非空数组' }], isError: true };
        try {
          const result = await options.canvas.connect(canvasId, links);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, connected: result.connected }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.disconnect': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : 'default';
        const edgeIds = Array.isArray(args.edgeIds) ? args.edgeIds.map(String) : [];
        try {
          const result = await options.canvas.disconnect(canvasId, edgeIds);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: result.canvas.id, removed: result.removed }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'canvas.run_node': {
        if (!options.canvas) return { content: [{ type: 'text', text: '画布功能未启用' }], isError: true };
        const canvasId = typeof args.canvasId === 'string' && args.canvasId.trim() ? args.canvasId.trim() : 'default';
        const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';
        if (!nodeId) return { content: [{ type: 'text', text: '错误: nodeId 为必填参数' }], isError: true };
        try {
          const result = await options.canvas.runNode(canvasId, nodeId);
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId, nodeId, ...result }, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'provider.list': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '提供商接入功能未启用' }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ providers: options.onboarding.listProviders() }, null, 2) }] };
      }

      case 'provider.test': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '提供商接入功能未启用' }], isError: true };
        try {
          const result = await options.onboarding.testProvider({
            providerId: typeof args.providerId === 'string' ? args.providerId : undefined,
            baseUrl: typeof args.baseUrl === 'string' ? args.baseUrl : undefined,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'provider.create': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '提供商接入功能未启用' }], isError: true };
        if (typeof args.baseUrl !== 'string' || !args.baseUrl.trim()) {
          return { content: [{ type: 'text', text: '错误: baseUrl 为必填参数' }], isError: true };
        }
        try {
          const result = await options.onboarding.createProvider({
            name: typeof args.name === 'string' ? args.name : undefined,
            baseUrl: args.baseUrl,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'provider.update': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '提供商接入功能未启用' }], isError: true };
        if (typeof args.id !== 'string' || !args.id.trim()) {
          return { content: [{ type: 'text', text: '错误: id 为必填参数' }], isError: true };
        }
        try {
          const result = await options.onboarding.updateProvider({
            id: args.id,
            name: typeof args.name === 'string' ? args.name : undefined,
            baseUrl: typeof args.baseUrl === 'string' ? args.baseUrl : undefined,
            enabled: typeof args.enabled === 'boolean' ? args.enabled : undefined,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'provider.delete': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '提供商接入功能未启用' }], isError: true };
        if (typeof args.id !== 'string' || !args.id.trim()) {
          return { content: [{ type: 'text', text: '错误: id 为必填参数' }], isError: true };
        }
        try {
          const result = await options.onboarding.deleteProvider({ id: args.id });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'model.import': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '模型接入功能未启用' }], isError: true };
        try {
          const result = await options.onboarding.importModel({
            providerId: typeof args.providerId === 'string' ? args.providerId : undefined,
            id: typeof args.id === 'string' ? args.id : undefined,
            name: typeof args.name === 'string' ? args.name : undefined,
            filePath: typeof args.filePath === 'string' ? args.filePath : undefined,
            workflowJson: args.workflowJson,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'model.analyze': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '模型接入功能未启用' }], isError: true };
        if (typeof args.modelId !== 'string' || !args.modelId.trim()) {
          return { content: [{ type: 'text', text: '错误: modelId 为必填参数' }], isError: true };
        }
        try {
          const result = await options.onboarding.analyzeModel({
            providerId: typeof args.providerId === 'string' ? args.providerId : undefined,
            modelId: args.modelId,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'model.configure': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '模型接入功能未启用' }], isError: true };
        if (typeof args.modelId !== 'string' || !args.modelId.trim()) {
          return { content: [{ type: 'text', text: '错误: modelId 为必填参数' }], isError: true };
        }
        try {
          const result = await options.onboarding.configureModel({
            providerId: typeof args.providerId === 'string' ? args.providerId : undefined,
            modelId: args.modelId,
            name: typeof args.name === 'string' ? args.name : undefined,
            description: typeof args.description === 'string' ? args.description : undefined,
            inputs: Array.isArray(args.inputs) ? args.inputs : undefined,
            params: Array.isArray(args.params) ? args.params : undefined,
            outputs: Array.isArray(args.outputs) ? args.outputs : undefined,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'model.update_skill': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '模型接入功能未启用' }], isError: true };
        if (typeof args.modelId !== 'string' || !args.modelId.trim() || typeof args.content !== 'string' || !args.content.trim()) {
          return { content: [{ type: 'text', text: '错误: modelId 与 content 为必填参数' }], isError: true };
        }
        try {
          const result = await options.onboarding.updateModelSkill({
            providerId: typeof args.providerId === 'string' ? args.providerId : undefined,
            modelId: args.modelId,
            content: args.content,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      case 'model.delete': {
        if (!options.onboarding) return { content: [{ type: 'text', text: '模型接入功能未启用' }], isError: true };
        if (typeof args.modelId !== 'string' || !args.modelId.trim()) {
          return { content: [{ type: 'text', text: '错误: modelId 为必填参数' }], isError: true };
        }
        try {
          const result = await options.onboarding.deleteModel({
            providerId: typeof args.providerId === 'string' ? args.providerId : undefined,
            modelId: args.modelId,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `错误: ${(err as Error).message}` }], isError: true };
        }
      }

      default:
        return {
          content: [{ type: 'text', text: `未知工具: ${name}` }],
          isError: true,
        };
    }
  }

  async function handleRpcMessage(reqBody: any): Promise<JsonRpcResponse> {
    const id = reqBody?.id ?? null;
    const method = reqBody?.method;
    const params = reqBody?.params || {};

    if (!method || typeof method !== 'string') {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request: missing method' },
      };
    }

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: {
              listChanged: false,
            },
          },
          serverInfo: {
            name: 'minidream-mcp',
            version: '1.0.0',
          },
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
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools,
        },
      };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      if (!toolName || typeof toolName !== 'string') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: missing tool name' },
        };
      }

      const callRes = await handleToolCall(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: callRes,
      };
    }

    if (method === 'ping') {
      return {
        jsonrpc: '2.0',
        id,
        result: {},
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return {
    start(): Promise<{ port: number; url: string }> {
      return new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
          // 允许跨域与基础 options 请求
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
              const rpcResponse = await handleRpcMessage(jsonBody);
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

    handleRpcMessage(reqBody: any): Promise<JsonRpcResponse> {
      return handleRpcMessage(reqBody);
    },
  };
}
