import express from 'express';
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { generateData, mockReply } from './mock.js';
import {
  checkGatewayHealth,
  configureGateway,
  fetchGatewayTaskPreview,
  type GatewayConfig,
} from './gateway.js';
import {
  readSettings,
  updateAgentSettings,
  updateGatewaySettings,
  updateImageGenSettings,
  updateShortcutSettings,
  updateStorageSettings,
  updateUISettings,
  type AgentSettings,
  type ImageGenSettings,
} from './settings.js';
import {
  getWorkflows,
  invalidateModelCache,
  refreshWorkflows,
  type WorkflowSpec,
} from './workflow.js';
import { cancelJob, subscribeJob, getJob, jobSnapshot } from './jobs.js';
import { ActivityRegistry } from './activity.js';
import { DraftStore, inferMimeType } from './drafts.js';
import {
  CanvasStore,
  SHORT_VIDEO_STAGES,
  type CanvasDocument,
  type CanvasWorkflowMeta,
  type ShortVideoStage,
} from './canvas-store.js';
import {
  addCanvasNodes,
  appendTaskOutputsToCanvas,
  canvasNodeHasOutput,
  canvasNodeHasProducedMedia,
  canvasNodeOutputKind,
  connectCanvasNodes,
  createPendingOutputNode,
  deleteCanvasNodes,
  disconnectCanvasEdges,
  ensureGeneratorOutputPlaceholder,
  formatCanvasContextForAgent,
  mergeCanvasRuntimeFields,
  normalizeCanvasMediaTakes,
  removePendingOutputNode,
  resolveCanvasActiveTake,
  setCanvasNodeActiveTake,
  updateCanvasNodes,
  type AnyCanvasEdge,
  type AnyCanvasNode,
} from './canvas-ops.js';
import {
  executeCustomNodePlugin,
  getCustomNodeManifest,
  listCustomNodeManifests,
  localizeServerText,
  sanitizeCustomNodeParams,
  type CustomNodeMediaInput,
} from './canvas-nodes.js';
import {
  auditCanvasGates,
  validateCanvasConnectLinks,
  validateRunCanvasNode,
  validateStageTransition,
  type CanvasGateWarning,
} from './canvas-gates.js';
import { assembleVideoClips, extractVideoFrame, probeVideoClip } from './video-assembly.js';
import { TaskQueue } from './tasks/queue.js';
import type { TaskItem } from './tasks/types.js';
import { createDirectorMCPServer, type McpServerInstance, type WorkflowRoute } from './mcp/server.js';
import { DATA_ROOT, SKILLS_ROOT } from './paths.js';
import {
  PROMPTS_FILE,
  createPromptTemplate,
  deletePromptTemplate,
  readPromptStore,
  updateModelPromptDefaults,
  updateJailbreakPrompts,
  updatePromptTemplate,
  updateSystemPrompt,
} from './prompts.js';
import {
  createGlobalSkill,
  deleteGlobalSkill,
  getGlobalSkill,
  listGlobalSkills,
  saveGlobalSkillFile,
} from './global-skills.js';
import {
  DEFAULT_PLUGIN_RESPONSE_POLICY,
  filterPluginGenerationArgs,
  generatePluginSkill,
  pluginResponseAllows,
  type PluginResponsePolicy,
} from './workflow-skill.js';
import {
  renderResponseBlocks,
  structuredGenerationResponseProtocol,
  type PluginResponseContext,
  type PluginResponseProtocol,
  type RenderedResponseBlock,
  type ResponseTiming,
} from './workflow-response.js';
import { formatFormSummary, normalizeFormSubmission, resolveLoraOverrides } from './workflow-form.js';
import { ErrorLogStore, type ErrorLogSource } from './error-log.js';
import { DEFAULT_AGENT_SYSTEM_PROMPT, resolveAgentSystemPrompt } from './agent/system-prompt.js';
import { listAgentModels, runAgentStream, buildAgentInput, generateConversationTitle, toolCallFingerprint, runCanvasPromptOptimizer, type AgentStreamEvent } from './agent/bridge.js';
import { applyTraceEvent, compactTraceForStorage, type TraceItem } from './agent/trace.js';
import {
  SessionError,
  appendAssistantVersion,
  appendMessage,
  bindSessionCanvas,
  createSession,
  deleteMessage,
  deleteSession,
  deleteSessions,
  forkSession,
  revertSession,
  renameSession,
  readSessions,
  selectSession,
  sessionList,
  sessionMessages,
  setMessageVersion,
  toSessionMeta,
  truncateAfterMessage,
  truncateMessages,
  updateLastMessage,
  type ChatSession,
  type StoredMessage,
} from './sessions.js';
import type { ChatReply } from './data.js';
import { findSessionMediaAsset } from './session-media.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4777);

const app = express();
app.use(express.json({ limit: '50mb' }));

// Static assets (downloaded images)
app.use('/assets', express.static(path.resolve(__dirname, '../assets')));

/* ---------------- 统一任务队列与 MCP Server ---------------- */

const SETTINGS_FILE = path.join(DATA_ROOT, 'settings.json');
const TASKS_FILE = path.join(DATA_ROOT, 'tasks.json');
const SESSIONS_FILE = path.join(DATA_ROOT, 'sessions.json');
const DRAFTS_INDEX_FILE = path.join(DATA_ROOT, 'drafts.json');
const CHAT_MEDIA_DIR = path.join(DATA_ROOT, 'chat-media');
const initialSettings = readSettings(SETTINGS_FILE);

function effectiveGatewayConfig(settings = readSettings(SETTINGS_FILE)): GatewayConfig {
  const envBase = process.env.GATEWAY_BASE_URL?.trim().replace(/\/+$/, '');
  const envKey = process.env.GATEWAY_API_KEY?.trim();
  const baseUrl = (envBase || settings.gateway.baseUrl || 'http://127.0.0.1:8788').replace(/\/+$/, '');
  const apiKey = envKey || settings.gateway.apiKey;
  return { baseUrl, ...(apiKey ? { apiKey } : {}) };
}

function applyGatewayConfig(): GatewayConfig {
  const cfg = effectiveGatewayConfig();
  configureGateway(cfg);
  return cfg;
}

applyGatewayConfig();

export const draftStore = new DraftStore({
  indexFile: DRAFTS_INDEX_FILE,
  outputDir: initialSettings.storage.outputDir,
});
export const errorLogStore = new ErrorLogStore(path.join(DATA_ROOT, 'error-logs.jsonl'));
export const canvasStore = new CanvasStore(path.join(DATA_ROOT, 'canvases'));
export const taskQueue = new TaskQueue({
  dataFile: TASKS_FILE,
  settingsFile: SETTINGS_FILE,
  promptsFile: PROMPTS_FILE,
  sessionsFile: SESSIONS_FILE,
  drafts: draftStore,
  mediaDir: CHAT_MEDIA_DIR,
  errorLog: errorLogStore,
});

export const activityRegistry = new ActivityRegistry(taskQueue);

/* ---------------- 聊天素材文件（参考图/视频落地，供网关与 Agent 引用） ---------------- */

function parseDataUrl(dataUrl: string): { mime: string; data: Buffer } | null {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  return { mime: match[1] ?? 'application/octet-stream', data: Buffer.from(match[2] ?? '', 'base64') };
}

function extensionForMime(mime: string): string {
  const normalized = mime.toLowerCase().split(';', 1)[0];
  if (normalized === 'image/jpeg') return 'jpg';
  if (normalized === 'image/webp') return 'webp';
  if (normalized === 'image/gif') return 'gif';
  if (normalized === 'video/webm') return 'webm';
  if (normalized === 'video/quicktime') return 'mov';
  if (normalized === 'video/mp4') return 'mp4';
  return 'png';
}

function saveChatMedia(kind: 'image' | 'video', dataUrl: string): { filename: string; mime: string; path: string } {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) throw new Error('素材格式无效（需 data URL）');
  const ext = extensionForMime(parsed.mime || (kind === 'video' ? 'video/mp4' : 'image/png'));
  const filename = `chat-${Date.now()}-${randomUUID().slice(0, 6)}.${ext}`;
  mkdirSync(CHAT_MEDIA_DIR, { recursive: true });
  const filePath = path.join(CHAT_MEDIA_DIR, filename);
  writeFileSync(filePath, parsed.data);
  return { filename, mime: parsed.mime, path: filePath };
}

/**
 * 把聊天请求携带的图像/视频素材落地到本地 chat-media 目录。
 * name 是会话素材栏使用的 imageN/videoN，filename 是 Agent 提交任务时使用的文件名。
 */
async function uploadChatMedia(
  kind: 'image' | 'video',
  items: unknown,
): Promise<Array<{ name: string; filename: string; path?: string; slotId?: string; slotLabel?: string }>> {
  if (!Array.isArray(items)) return [];
  const result: Array<{ name: string; filename: string; path?: string; slotId?: string; slotLabel?: string }> = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as { name?: string; dataUrl?: string; slotId?: string; slotLabel?: string } | string | undefined;
    const fallback = `${kind}${i + 1}`;
    if (typeof item === 'string') {
      result.push({ name: item, filename: item });
      continue;
    }
    if (!item) {
      result.push({ name: fallback, filename: fallback });
      continue;
    }
    const name = item.name || fallback;
    const slotMeta = {
      ...(typeof item.slotId === 'string' && item.slotId.trim() ? { slotId: item.slotId.trim() } : {}),
      ...(typeof item.slotLabel === 'string' && item.slotLabel.trim() ? { slotLabel: item.slotLabel.trim() } : {}),
    };
    const dataUrl = item.dataUrl;
    if (typeof dataUrl !== 'string') {
      result.push({ name, filename: name, ...slotMeta });
      continue;
    }
    try {
      const saved = saveChatMedia(kind, dataUrl);
      result.push({ name, filename: saved.filename, path: saved.path, ...slotMeta });
    } catch {
      result.push({ name, filename: name, ...slotMeta });
    }
  }
  return result;
}

function resolveCanvasNodeUrl(node: AnyCanvasNode): string {
  if (typeof node.url === 'string' && node.url) return node.url;
  if (typeof node.result?.url === 'string' && node.result.url) return node.result.url;
  const output = node.outputs && typeof node.outputs === 'object'
    ? (Object.values(node.outputs)[0] as { url?: unknown } | undefined)
    : undefined;
  if (output && typeof output.url === 'string') return output.url;
  return '';
}

function resolveCanvasMediaFilePath(node: AnyCanvasNode): string | undefined {
  const url = resolveCanvasNodeUrl(node);
  const assetId = typeof node.assetId === 'string' && node.assetId.trim()
    ? node.assetId.trim()
    : typeof node.result?.assetId === 'string' && node.result.assetId.trim()
      ? node.result.assetId.trim()
      : '';
  if (assetId) {
    const filePath = draftStore.filePath(assetId);
    if (filePath && existsSync(filePath)) return filePath;
  }
  const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(url);
  if (draftMatch?.[1]) {
    const filePath = draftStore.filePath(draftMatch[1]);
    if (filePath && existsSync(filePath)) return filePath;
  }
  const chatMediaMatch = /^\/api\/chat-media\/([^/?#]+)$/.exec(url);
  if (chatMediaMatch?.[1]) {
    const safeName = decodeURIComponent(chatMediaMatch[1]);
    if (safeName !== path.basename(safeName) || safeName.includes('..')) return undefined;
    const root = path.resolve(CHAT_MEDIA_DIR);
    const candidate = path.resolve(root, safeName);
    if (!candidate.startsWith(`${root}${path.sep}`)) return undefined;
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function resolveCanvasVideoNode(canvasId: string, nodeId: string): {
  doc: CanvasDocument;
  node: AnyCanvasNode;
  filePath: string;
} {
  const doc = canvasStore.get(canvasId);
  if (!doc) throw new Error(`画布不存在: ${canvasId}`);
  const node = (doc.nodes as AnyCanvasNode[]).find(item => item.id === nodeId);
  if (!node) throw new Error(`找不到节点: ${nodeId}`);
  if (node.kind !== 'video' && !(node.kind === 'custom' && canvasNodeOutputKind(node) === 'video')) {
    throw new Error(`节点「${node.title || node.id}」不是视频节点（当前类型: ${node.kind}）`);
  }
  const filePath = resolveCanvasMediaFilePath(node);
  if (!filePath) throw new Error(`找不到视频节点「${node.title || node.id}」对应的本地视频文件`);
  return { doc, node, filePath };
}

async function getCanvasImageView(canvasId: string, nodeId: string) {
  const doc = canvasStore.get(canvasId);
  if (!doc) throw new Error(`画布不存在: ${canvasId}`);
  const node = (doc.nodes as AnyCanvasNode[]).find(n => n.id === nodeId);
  if (!node) throw new Error(`找不到节点: ${nodeId}`);
  const nodeOutputKind = node.kind === 'custom' ? canvasNodeOutputKind(node) : node.kind;
  if (nodeOutputKind !== 'image') {
    throw new Error(`节点「${node.title || node.id}」不是图片节点（当前类型: ${node.kind}）`);
  }

  const url = resolveCanvasNodeUrl(node);
  let data: Buffer;
  let mimeType = 'image/png';
  if (url.startsWith('data:')) {
    const match = /^data:([^;,]+);base64,(.+)$/.exec(url);
    if (!match?.[1] || !match[2]) throw new Error(`图片节点「${node.title || node.id}」的 data URL 无法解析`);
    mimeType = match[1];
    data = Buffer.from(match[2], 'base64');
  } else {
    const filePath = resolveCanvasMediaFilePath(node);
    if (!filePath) throw new Error(`找不到图片节点「${node.title || node.id}」对应的本地图片文件`);
    const ext = path.extname(filePath).toLowerCase();
    mimeType = ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
        ? 'image/webp'
        : ext === '.gif'
          ? 'image/gif'
          : 'image/png';
    data = readFileSync(filePath);
  }

  return {
    info: {
      canvasId: doc.id,
      nodeId: node.id,
      title: node.title,
      selected: node.selected === true,
      ...(node.stage ? { stage: node.stage } : {}),
      ...(node.generation?.workflowId ? { workflowId: node.generation.workflowId } : {}),
      ...(node.naturalWidth && node.naturalHeight
        ? { width: node.naturalWidth, height: node.naturalHeight }
        : node.result?.naturalWidth && node.result?.naturalHeight
          ? { width: node.result.naturalWidth, height: node.result.naturalHeight }
          : {}),
      ...(url && !url.startsWith('data:') ? { url } : {}),
      ...(() => {
        const takes = normalizeCanvasMediaTakes(node);
        const active = resolveCanvasActiveTake(node);
        return takes.length > 0
          ? {
              takeCount: takes.length,
              ...(active ? { activeTakeId: active.id } : {}),
              ...(takes.length > 1
                ? {
                    takes: takes.map(take => ({
                      id: take.id,
                      ...(take.filename ? { filename: take.filename } : {}),
                      ...(active && take.id === active.id ? { active: true } : {}),
                    })),
                  }
                : {}),
            }
          : {};
      })(),
      mimeType,
    },
    image: {
      dataBase64: data.toString('base64'),
      mimeType,
    },
  };
}

interface CustomNodeRunOptions {
  params?: Record<string, unknown>;
  inputs?: Record<string, string>;
  sessionId?: string;
}

async function runCustomCanvasNode(
  canvasId: string,
  nodeId: string,
  options: CustomNodeRunOptions = {},
): Promise<Record<string, unknown>> {
  const doc = canvasStore.get(canvasId);
  if (!doc) throw new Error(`画布不存在: ${canvasId}`);
  const nodes = doc.nodes as AnyCanvasNode[];
  const edges = doc.edges as AnyCanvasEdge[];
  const node = nodes.find(item => item.id === nodeId);
  if (!node || node.kind !== 'custom') throw new Error(`找不到自定义节点: ${nodeId}`);
  const manifest = getCustomNodeManifest(typeof node.pluginId === 'string' ? node.pluginId : undefined);
  if (!manifest) throw new Error(`自定义节点「${node.title || node.id}」类型未知: ${String(node.pluginId ?? '')}`);
  const nodeMap = new Map(nodes.map(item => [item.id, item]));
  const sourceIdsBySlot = new Map<string, string[]>();
  const recordSource = (slotId: string, sourceId: string) => {
    const list = sourceIdsBySlot.get(slotId) ?? [];
    if (!list.includes(sourceId)) list.push(sourceId);
    sourceIdsBySlot.set(slotId, list);
  };
  for (const edge of edges) {
    if (edge.kind !== 'reference' || edge.targetId !== nodeId) continue;
    const slotId = edge.targetInputId || manifest.inputs[0]?.id;
    if (slotId) recordSource(slotId, edge.sourceId);
  }
  for (const [slotId, sourceId] of Object.entries(options.inputs ?? {})) {
    if (typeof sourceId !== 'string' || !sourceId.trim()) continue;
    sourceIdsBySlot.set(slotId, [sourceId.trim()]);
  }

  const inputs: Record<string, CustomNodeMediaInput[]> = {};
  for (const slot of manifest.inputs) {
    const items: CustomNodeMediaInput[] = [];
    for (const sourceId of sourceIdsBySlot.get(slot.id) ?? []) {
      const source = nodeMap.get(sourceId);
      if (!source) continue;
      const sourceKind = canvasNodeOutputKind(source);
      if (!sourceKind) throw new Error(`节点「${source.title || source.id}」不能提供 ${slot.kind} 输入`);
      if (!canvasNodeHasProducedMedia(source)) {
        throw new Error(`上游节点「${source.title || source.id}」尚未产出结果，请先运行它`);
      }
      if (sourceKind !== slot.kind) {
        throw new Error(`槽位「${localizeServerText(slot.label, slot.id)}」仅接受 ${slot.kind} 类型素材，但「${source.title || source.id}」为 ${sourceKind}`);
      }
      const filePath = resolveCanvasMediaFilePath(source);
      items.push({
        node: source,
        kind: sourceKind,
        ...(filePath ? { filePath } : {}),
        ...(resolveCanvasNodeUrl(source) ? { url: resolveCanvasNodeUrl(source) } : {}),
        title: String(source.title || source.id),
      });
      if (!slot.multiple) break;
    }
    if (slot.required && items.length === 0) {
      throw new Error(`节点「${node.title || node.id}」缺少必填输入「${localizeServerText(slot.label, slot.id)}」，请先连接对应素材`);
    }
    inputs[slot.id] = items;
  }

  const params = sanitizeCustomNodeParams(
    manifest,
    options.params ?? (node.params && typeof node.params === 'object' ? node.params : undefined),
    node.params && typeof node.params === 'object' ? node.params : undefined,
  );
  const runningNodes = nodes.map(item =>
    item.id === nodeId ? { ...item, params, status: 'running', error: undefined } : item,
  );
  const runningCanvas = saveAndBroadcastCanvas(doc, runningNodes, edges);
  const runningNode = (runningCanvas.nodes as AnyCanvasNode[]).find(item => item.id === nodeId) ?? { ...node, params };

  try {
    const executed = await executeCustomNodePlugin(manifest, {
      pluginId: manifest.id,
      node: runningNode,
      params,
      inputs,
      extractVideoFrame,
      saveImage: async (input) => {
        const draft = await draftStore.saveFromBuffer({
          kind: 'image',
          sourceName: input.sourceName,
          mime: input.mime,
          data: input.data,
          generation: {
            workflowId: `custom:${manifest.id}`,
            prompt: input.prompt || localizeServerText(manifest.title, manifest.id),
            params: input.params,
            createdAt: Date.now(),
          },
        });
        return { url: `/api/drafts/${draft.id}/file`, assetId: draft.id };
      },
    });
    if (!executed?.result || typeof executed.result.url !== 'string' || !executed.result.url) {
      throw new Error(`自定义节点「${manifest.id}」未返回有效输出`);
    }
    const latest = canvasStore.get(canvasId) ?? runningCanvas;
    const finalParams = executed.params
      ? sanitizeCustomNodeParams(manifest, executed.params, params)
      : params;
    const result = executed.result;
    const naturalWidth = typeof result.naturalWidth === 'number' && result.naturalWidth > 0 ? Math.round(result.naturalWidth) : undefined;
    const naturalHeight = typeof result.naturalHeight === 'number' && result.naturalHeight > 0 ? Math.round(result.naturalHeight) : undefined;
    let width: number | undefined;
    let height: number | undefined;
    if (manifest.output.kind === 'image' && naturalWidth && naturalHeight) {
      const ratio = naturalWidth / Math.max(1, naturalHeight);
      width = ratio >= 1 ? 320 : Math.max(140, Math.round(360 * ratio));
      height = (ratio >= 1 ? Math.max(100, Math.round(width / ratio)) : 360) + 32;
    }
    const nextNodes = (latest.nodes as AnyCanvasNode[]).map(item =>
      item.id === nodeId
        ? {
            ...item,
            params: finalParams,
            result: {
              ...result,
              ...(naturalWidth && naturalHeight ? { naturalWidth, naturalHeight } : {}),
            },
            ...(width && height ? { width, height } : {}),
            status: 'done',
            error: undefined,
          }
        : item,
    );
    const saved = saveAndBroadcastCanvas(latest, nextNodes, latest.edges);
    attachCanvasToSession(options.sessionId, saved);
    return {
      ok: true,
      taskId: '',
      status: 'completed',
      canvasId: saved.id,
      nodeId,
      url: result.url,
      assetId: result.assetId,
      width: naturalWidth,
      height: naturalHeight,
      result: { ...result, ...(naturalWidth && naturalHeight ? { naturalWidth, naturalHeight } : {}) },
      ...(typeof executed.meta?.frame === 'number' ? { frame: executed.meta.frame } : {}),
      canvas: saved,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const latest = canvasStore.get(canvasId) ?? runningCanvas;
    const failedNodes = (latest.nodes as AnyCanvasNode[]).map(item =>
      item.id === nodeId ? { ...item, status: 'idle', error: message } : item,
    );
    const saved = saveAndBroadcastCanvas(latest, failedNodes, latest.edges);
    attachCanvasToSession(options.sessionId, saved);
    throw error;
  }
}

app.get('/api/canvas-node-plugins', (_req, res) => {
  res.json({ plugins: listCustomNodeManifests() });
});

async function getCanvasVideoInfo(canvasId: string, nodeId: string) {
  const { doc, node, filePath } = resolveCanvasVideoNode(canvasId, nodeId);
  const info = await probeVideoClip(filePath);
  return {
    canvasId: doc.id,
    nodeId: node.id,
    title: node.title,
    ...(resolveCanvasNodeUrl(node) && !resolveCanvasNodeUrl(node).startsWith('data:') ? { url: resolveCanvasNodeUrl(node) } : {}),
    ...info,
  };
}

async function getCanvasVideoFrame(
  canvasId: string,
  nodeId: string,
  options: { frame?: number; time?: number; format?: 'jpeg' | 'png'; maxDimension?: number } = {},
) {
  const { doc, node, filePath } = resolveCanvasVideoNode(canvasId, nodeId);
  const extracted = await extractVideoFrame(filePath, options);
  return {
    info: {
      canvasId: doc.id,
      nodeId: node.id,
      title: node.title,
      ...(resolveCanvasNodeUrl(node) && !resolveCanvasNodeUrl(node).startsWith('data:') ? { url: resolveCanvasNodeUrl(node) } : {}),
      ...extracted.info,
    },
    frame: {
      data: extracted.data,
      dataBase64: extracted.data.toString('base64'),
      mimeType: extracted.mimeType,
      width: extracted.width,
      height: extracted.height,
      frame: extracted.frame,
      time: extracted.time,
    },
  };
}

export function validateWorkflowMediaRequirements(
  spec: WorkflowSpec,
  imagesCount: number,
  videosCount: number,
): string[] {
  const mediaInputs = spec.inputs.filter(i => !i.hidden && (i.kind === 'image' || i.kind === 'video'));
  const minCountOf = (i: { required?: boolean; min?: number }) =>
    Math.max(i.required ? 1 : 0, typeof i.min === 'number' && i.min > 0 ? i.min : 0);

  const missing: string[] = [];
  const requiredImages = mediaInputs
    .filter(i => i.kind === 'image')
    .reduce((sum, i) => sum + minCountOf(i), 0);
  const requiredVideos = mediaInputs
    .filter(i => i.kind === 'video')
    .reduce((sum, i) => sum + minCountOf(i), 0);

  if (imagesCount < requiredImages) {
    const labels = mediaInputs
      .filter(i => i.kind === 'image' && minCountOf(i) > 0)
      .map(i => i.label)
      .join('、');
    missing.push(labels ? `参考图（${labels}，需 ${requiredImages} 张，当前 ${imagesCount} 张）` : `参考图 ${requiredImages} 张`);
  }
  if (videosCount < requiredVideos) {
    const labels = mediaInputs
      .filter(i => i.kind === 'video' && minCountOf(i) > 0)
      .map(i => i.label)
      .join('、');
    missing.push(labels ? `参考视频（${labels}，需 ${requiredVideos} 个，当前 ${videosCount} 个）` : `参考视频 ${requiredVideos} 个`);
  }
  return missing;
}

/* ---------------- 画布事件与节点提交 ---------------- */

type CanvasStreamEvent =
  | { type: 'canvas:updated'; canvas: CanvasDocument }
  | { type: 'canvas:renamed'; id: string; title: string; updatedAt: number }
  | { type: 'canvas:deleted'; id: string };

const canvasSubscribers = new Map<string, Set<(event: CanvasStreamEvent) => void>>();

function broadcastCanvas(canvasId: string, event: CanvasStreamEvent): void {
  const sendAll = (subs?: Set<(event: CanvasStreamEvent) => void>) => {
    if (!subs) return;
    for (const send of subs) {
      try {
        send(event);
      } catch {
        /* ignore closed stream */
      }
    }
  };
  sendAll(canvasSubscribers.get(canvasId));
  if (canvasId !== '*') {
    sendAll(canvasSubscribers.get('*'));
  }
}

function ensureCanvasDoc(canvasId: string): CanvasDocument {
  return (
    canvasStore.get(canvasId) ??
    canvasStore.save(canvasId, {
      title: canvasId === 'default' ? '默认画布' : canvasId,
      nodes: [],
      edges: [],
      viewport: { x: 40, y: 48, scale: 0.92 },
    })
  );
}

interface CanvasMediaInputArg {
  kind?: string;
  draftId?: string;
  url?: string;
  dataUrl?: string;
  filename?: string;
}

function matchesMediaSlotId(slotId: string | undefined, inputId: string, inputType?: string): boolean {
  if (!slotId) return false;
  if (slotId === inputId) return true;
  if (inputType !== 'file_list') return false;
  return slotId.startsWith(`${inputId}_`)
    || slotId.startsWith(`${inputId}-`)
    || slotId.startsWith(`${inputId}[`)
    || slotId.startsWith(`${inputId}.`);
}

async function submitCanvasNodeTask(input: {
  workflowId: string;
  prompt?: string;
  textInputs?: Record<string, string>;
  params?: Record<string, unknown>;
  ratio?: string;
  mediaInputs?: Record<string, CanvasMediaInputArg | CanvasMediaInputArg[]>;
}): Promise<TaskItem> {
  const modelId = input.workflowId.trim();
  const specs = await getWorkflows();
  const spec = specs.find(s => s.id === modelId);
  const fileSlots = spec
    ? spec.inputs
        .filter(i => i.kind === 'image' || i.kind === 'video')
        .map(i => ({ id: i.id, kind: i.kind, type: i.type }))
    : [];
  const usedSlots = new Set<string>();
  const files: Record<string, string[]> = {};

  const inputValues: Record<string, unknown> = {};
  if (input.textInputs && typeof input.textInputs === 'object') {
    for (const [key, value] of Object.entries(input.textInputs)) {
      if (typeof value === 'string') inputValues[key] = value;
    }
  }

  const mediaInputs = input.mediaInputs ?? {};
  for (const [slotKey, rawMedia] of Object.entries(mediaInputs)) {
    const list = Array.isArray(rawMedia) ? rawMedia : [rawMedia];
    for (const media of list) {
      if (!media || typeof media !== 'object') continue;
      const kind: 'image' | 'video' = media.kind === 'video' ? 'video' : 'image';
      let value: string | undefined;
      const draftMatch = typeof media.url === 'string' ? /^\/api\/drafts\/([\w-]+)\/file$/.exec(media.url) : null;
      const draftId = (typeof media.draftId === 'string' && media.draftId.trim()) ? media.draftId.trim() : draftMatch?.[1];

      if (draftId) {
        const filePath = draftStore.filePath(draftId);
        if (!filePath || !existsSync(filePath)) {
          throw Object.assign(new Error(`Draft file not found: ${draftId}`), { statusCode: 400 });
        }
        const mime = draftStore.contentType(draftId) ?? (kind === 'video' ? 'video/mp4' : 'image/png');
        value = `data:${mime};base64,${readFileSync(filePath).toString('base64')}`;
      } else if (typeof media.dataUrl === 'string' && media.dataUrl.trim()) {
        const parsed = parseDataUrl(media.dataUrl);
        if (!parsed) throw Object.assign(new Error(`Invalid media dataUrl for input: ${slotKey}`), { statusCode: 400 });
        value = media.dataUrl;
      } else if (typeof media.url === 'string' && /^https?:\/\//i.test(media.url)) {
        value = media.url;
      } else if (typeof media.url === 'string' && /^\/api\/chat-media\//.test(media.url)) {
        const chatMatch = /^\/api\/chat-media\/([^/?#]+)$/.exec(media.url);
        if (chatMatch?.[1]) {
          const safeName = decodeURIComponent(chatMatch[1]);
          const candidate = path.resolve(CHAT_MEDIA_DIR, safeName);
          const mediaRoot = path.resolve(CHAT_MEDIA_DIR);
          if (!candidate.startsWith(`${mediaRoot}${path.sep}`) || !existsSync(candidate)) {
            throw Object.assign(new Error(`Chat media file not found: ${safeName}`), { statusCode: 400 });
          }
          const mime = inferMimeType(safeName) ?? (kind === 'video' ? 'video/mp4' : 'image/png');
          value = `data:${mime};base64,${readFileSync(candidate).toString('base64')}`;
        }
      } else if (typeof media.url === 'string' && media.url.startsWith('data:')) {
        value = media.url;
      }
      if (!value) continue;
      let slotDef = fileSlots.find(slot => matchesMediaSlotId(slotKey, slot.id, slot.type));
      const isListSlot = slotDef?.type === 'file_list';
      let targetSlot = slotDef?.id ?? slotKey;
      if (!slotDef || (!isListSlot && usedSlots.has(targetSlot))) {
        const next = fileSlots.find(slot => slot.kind === kind && !usedSlots.has(slot.id))
          ?? fileSlots.find(slot => slot.kind === kind && slot.type === 'file_list');
        if (!next) continue;
        slotDef = next;
        targetSlot = next.id;
      }
      usedSlots.add(targetSlot);
      if (slotDef?.type === 'file_list') files[targetSlot] = [...(files[targetSlot] ?? []), value];
      else files[targetSlot] = [value];
    }
  }

  const params: Record<string, unknown> = input.params && typeof input.params === 'object'
    ? { ...input.params }
    : {};
  const aliasLora = params.loraOverrides;
  delete params.loraOverrides;
  if (spec?.loras?.some(group => group.rows.length > 0)) {
    params.lora_overrides = resolveLoraOverrides(spec.loras, params.lora_overrides !== undefined ? params.lora_overrides : aliasLora);
  } else if (aliasLora !== undefined && params.lora_overrides === undefined) {
    params.lora_overrides = aliasLora;
  }

  return taskQueue.submit({
    workflowId: modelId,
    providerId: 'default',
    prompt: typeof input.prompt === 'string' ? input.prompt : '',
    params: Object.keys(params).length > 0 ? params : undefined,
    inputValues,
    files,
    ratio: typeof input.ratio === 'string' ? input.ratio : undefined,
  });
}

function resolveCanvasMediaImport(
  input: {
    kind: 'image' | 'video';
    url?: string;
    draftId?: string;
    assetId?: string;
    source?: string;
    asset?: string;
    assetName?: string;
  },
  sessionId?: string,
): { url: string; assetId?: string } {
  const kind = input.kind;
  if (typeof input.draftId === 'string' && input.draftId.trim()) {
    const id = input.draftId.trim();
    const file = draftStore.filePath(id);
    if (!file || !existsSync(file)) throw new Error(`找不到草稿：${id}`);
    return { url: `/api/drafts/${id}/file`, assetId: id };
  }
  const directUrl = typeof input.url === 'string' ? input.url.trim() : '';
  if (directUrl) {
    const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(directUrl);
    if (draftMatch?.[1]) {
      const file = draftStore.filePath(draftMatch[1]);
      if (!file || !existsSync(file)) throw new Error(`找不到草稿文件：${draftMatch[1]}`);
      return { url: directUrl, assetId: input.assetId?.trim() || draftMatch[1] };
    }
    const chatMatch = /^\/api\/chat-media\/([^/?#]+)$/.exec(directUrl);
    if (chatMatch?.[1]) {
      const safeName = decodeURIComponent(chatMatch[1]);
      const candidate = path.resolve(CHAT_MEDIA_DIR, safeName);
      const root = path.resolve(CHAT_MEDIA_DIR);
      if (!candidate.startsWith(`${root}${path.sep}`) || !existsSync(candidate)) {
        throw new Error(`找不到会话媒体文件：${safeName}`);
      }
      return { url: directUrl };
    }
    return { url: directUrl, ...(input.assetId ? { assetId: input.assetId } : {}) };
  }

  const rawRef = (input.source ?? input.asset ?? input.assetName ?? '').trim();
  const ref = rawRef.replace(/^@/, '');
  if (!ref) {
    throw new Error(`新增 ${kind} 节点需要提供 source（如 imageN / 文件名 / 媒体 URL）或 url`);
  }
  if (/^(https?:|data:|blob:)/i.test(ref)) return { url: ref };
  if (/^\/api\/drafts\/[\w-]+\/file$/.test(ref)) {
    return resolveCanvasMediaImport({ kind, url: ref }, sessionId);
  }
  if (/^\/api\/chat-media\//.test(ref)) {
    return resolveCanvasMediaImport({ kind, url: ref }, sessionId);
  }

  if (sessionId) {
    const session = readSessions(SESSIONS_FILE).sessions.find(item => item.id === sessionId);
    if (session) {
      const asset = findSessionMediaAsset(session.messages, ref);
      if (asset) {
        if (asset.kind !== kind) {
          throw new Error(`会话素材 ${asset.name} 的类型是 ${asset.kind}，与节点 kind=${kind} 不一致`);
        }
        const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(asset.url);
        return { url: asset.url, ...(draftMatch?.[1] ? { assetId: draftMatch[1] } : {}) };
      }
    }
  }

  const safeName = path.basename(ref);
  if (safeName && safeName === ref) {
    const candidate = path.resolve(CHAT_MEDIA_DIR, safeName);
    const root = path.resolve(CHAT_MEDIA_DIR);
    if (candidate.startsWith(`${root}${path.sep}`) && existsSync(candidate)) {
      return { url: `/api/chat-media/${encodeURIComponent(safeName)}` };
    }
  }
  const draft = draftStore.list().find(item => item.id === ref || item.filename === ref || item.filename === safeName);
  if (draft) {
    const draftKind = draft.kind === 'video' ? 'video' : 'image';
    if (draftKind !== kind) {
      throw new Error(`草稿 ${draft.filename} 的类型是 ${draftKind}，与节点 kind=${kind} 不一致`);
    }
    return { url: `/api/drafts/${draft.id}/file`, assetId: draft.id };
  }
  throw new Error(`找不到会话素材或本地媒体「${ref}」（可传 source: imageN / 文件名 / /api/chat-media/… / /api/drafts/…）`);
}

function attachCanvasToSession(sessionId: string | undefined, doc: CanvasDocument): void {
  if (!sessionId) return;
  try {
    const current = readSessions(SESSIONS_FILE).sessions.find(s => s.id === sessionId);
    if (!current) return;
    if (current.canvasId !== doc.id) {
      bindSessionCanvas(SESSIONS_FILE, sessionId, doc.id);
    }
    activityRegistry.publishSessionEvent(sessionId, {
      type: 'session:canvas_bound',
      sessionId,
      canvasId: doc.id,
      title: doc.title,
      ...(doc.workflow?.stage ? { stage: doc.workflow.stage } : {}),
    });
  } catch {
    /* ignore session binding failures without blocking canvas mutation */
  }
}

function saveAndBroadcastCanvas(doc: CanvasDocument, nextNodes: unknown[], nextEdges: unknown[]): CanvasDocument {
  const saved = canvasStore.save(doc.id, {
    title: doc.title,
    nodes: nextNodes,
    edges: nextEdges,
    viewport: doc.viewport,
  });
  broadcastCanvas(doc.id, { type: 'canvas:updated', canvas: saved });
  return saved;
}

function canvasGeneratorIdsForTask(nodes: AnyCanvasNode[], edges: AnyCanvasEdge[], taskId: string): string[] {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (node.kind === 'generator' && node.activeTaskId === taskId) ids.add(node.id);
  }
  const pendingTargetIds = new Set(
    nodes
      .filter(node => (node.kind === 'image' || node.kind === 'video') && node.pendingTaskId === taskId)
      .map(node => node.id),
  );
  if (pendingTargetIds.size > 0) {
    for (const edge of edges) {
      if (edge.kind === 'output' && pendingTargetIds.has(edge.targetId)) ids.add(edge.sourceId);
    }
  }
  return [...ids];
}

function taskProgressPercent(task: TaskItem): number {
  const activeStage = task.stages?.find(stage => stage.status === 'active');
  const rawProgress = typeof activeStage?.progress === 'number' && Number.isFinite(activeStage.progress)
    ? activeStage.progress
    : typeof activeStage?.step === 'number' && typeof activeStage?.totalSteps === 'number' && activeStage.totalSteps > 0
      ? (activeStage.step / activeStage.totalSteps) * 100
      : activeStage?.id === 'stage-export' || activeStage?.name === '导出产物'
        ? 99
        : task.status === 'running' ? 5 : 0;
  return Math.max(0, Math.min(99, Math.round(rawProgress)));
}

/** 任务状态变化时同步到所有引用它的画布节点（含后端重启后的恢复场景）。 */
function syncTaskToCanvases(task: TaskItem): void {
  try {
    for (const summary of canvasStore.list()) {
      const doc = canvasStore.get(summary.id);
      if (!doc) continue;
      const nodes = doc.nodes as AnyCanvasNode[];
      const edges = doc.edges as AnyCanvasEdge[];
      const genIds = canvasGeneratorIdsForTask(nodes, edges, task.id);
      if (genIds.length === 0) continue;
      const genIdSet = new Set(genIds);

      if (task.status === 'queued' || task.status === 'running') {
        const progress = taskProgressPercent(task);
        const nextStatus = task.status === 'running' ? 'running' : 'queued';
        let changed = false;
        const nextNodes = nodes.map(node => {
          if (node.kind !== 'generator' || !genIdSet.has(node.id)) return node;
          if (
            node.status === nextStatus
            && Math.abs((Number(node.progress) || 0) - progress) < 1
            && node.activeTaskId === task.id
          ) {
            return node;
          }
          changed = true;
          return { ...node, status: nextStatus, progress, activeTaskId: task.id };
        });
        if (changed) saveAndBroadcastCanvas(doc, nextNodes, edges);
        continue;
      }

      if (task.status === 'completed') {
        let nextNodes = nodes;
        let nextEdges = edges;
        let changed = false;
        for (const genId of genIds) {
          const genNode = nextNodes.find(node => node.id === genId);
          if (!genNode || genNode.kind !== 'generator') continue;
          const hasPendingOutput = nextNodes.some(
            node => (node.kind === 'image' || node.kind === 'video') && node.pendingTaskId === task.id,
          );
          if (genNode.activeTaskId !== task.id && !hasPendingOutput) continue;
          const appended = appendTaskOutputsToCanvas(nextNodes, nextEdges, genId, task);
          nextNodes = appended.nodes;
          nextEdges = appended.edges;
          changed = true;
        }
        if (changed) saveAndBroadcastCanvas(doc, nextNodes, nextEdges);
        continue;
      }

      if (task.status === 'failed' || task.status === 'canceled') {
        const removed = removePendingOutputNode(nodes, edges, task.id);
        let changed = removed.removed.length > 0;
        const nextNodes = removed.nodes.map(node => {
          if (node.kind !== 'generator' || !genIdSet.has(node.id)) return node;
          if (node.activeTaskId !== task.id && node.status !== 'queued' && node.status !== 'running') return node;
          changed = true;
          return {
            ...node,
            status: 'idle',
            progress: 0,
            activeTaskId: undefined,
            ...(task.status === 'failed' ? { error: task.error || '生成失败' } : { error: undefined }),
          };
        });
        if (changed) saveAndBroadcastCanvas(doc, nextNodes, removed.edges);
      }
    }
  } catch (error) {
    console.error('[task-sync] 同步画布任务状态失败:', error);
  }
}

function clearUnknownCanvasTask(taskId: string): void {
  for (const summary of canvasStore.list()) {
    const doc = canvasStore.get(summary.id);
    if (!doc) continue;
    const nodes = doc.nodes as AnyCanvasNode[];
    const edges = doc.edges as AnyCanvasEdge[];
    const genIds = new Set(canvasGeneratorIdsForTask(nodes, edges, taskId));
    if (genIds.size === 0) continue;
    const removed = removePendingOutputNode(nodes, edges, taskId);
    const nextNodes = removed.nodes.map(node => {
      if (node.kind !== 'generator' || !genIds.has(node.id)) return node;
      return {
        ...node,
        status: 'idle',
        progress: 0,
        activeTaskId: undefined,
        error: '任务记录已丢失，请重新生成',
      };
    });
    saveAndBroadcastCanvas(doc, nextNodes, removed.edges);
  }
}

function reconcilePersistedCanvases(): void {
  const taskIds = new Set<string>();
  for (const summary of canvasStore.list()) {
    const doc = canvasStore.get(summary.id);
    if (!doc) continue;
    for (const node of doc.nodes as AnyCanvasNode[]) {
      if (node.kind === 'generator' && (node.status === 'queued' || node.status === 'running') && typeof node.activeTaskId === 'string' && node.activeTaskId) {
        taskIds.add(node.activeTaskId);
      }
      if ((node.kind === 'image' || node.kind === 'video') && typeof node.pendingTaskId === 'string' && node.pendingTaskId) {
        taskIds.add(node.pendingTaskId);
      }
    }
  }
  for (const taskId of taskIds) {
    const task = taskQueue.get(taskId);
    if (task) syncTaskToCanvases(task);
    else clearUnknownCanvasTask(taskId);
  }
}

taskQueue.on('task:change', syncTaskToCanvases);
taskQueue.on('task:progress', syncTaskToCanvases);

async function runCanvasNodeTask(
  canvasId: string,
  nodeId: string,
  sessionId?: string,
): Promise<{ taskId: string; status: string; warnings?: CanvasGateWarning[] }> {
  const doc = canvasStore.get(canvasId);
  if (!doc) throw new Error(`画布不存在: ${canvasId}`);
  const nodes = doc.nodes as AnyCanvasNode[];
  const edges = doc.edges as AnyCanvasEdge[];
  const genNode = nodes.find(n => n.id === nodeId);
  if (!genNode || genNode.kind !== 'generator') {
    throw new Error(`找不到 generator 节点: ${nodeId}`);
  }
  const specs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
  const { warnings } = validateRunCanvasNode(doc, nodeId, specs);
  const workflowId = String(genNode.workflowId || genNode.model || '').trim();
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  const mediaInputs: Record<string, CanvasMediaInputArg | CanvasMediaInputArg[]> = {};
  for (const edge of edges) {
    if (edge.targetId !== nodeId || edge.kind !== 'reference') continue;
    const src = nodeMap.get(edge.sourceId);
    if (!src) continue;
    const outputKind = canvasNodeOutputKind(src);
    if (!outputKind || !canvasNodeHasOutput(src)) continue;
    if (!canvasNodeHasProducedMedia(src)) {
      throw new Error(`上游节点「${src.title || src.id}」尚未产出结果，请先运行它再生成下游节点`);
    }
    const slotId = edge.targetInputId || `ref_${src.id}`;
    const srcUrl = typeof src.url === 'string' && src.url
      ? src.url
      : typeof src.result?.url === 'string'
        ? src.result.url
        : '';
    const srcAssetId = typeof src.assetId === 'string' && src.assetId
      ? src.assetId
      : typeof src.result?.assetId === 'string' && src.result.assetId
        ? src.result.assetId
        : undefined;
    const draftMatch = srcUrl ? /^\/api\/drafts\/([\w-]+)\/file$/.exec(srcUrl) : null;
    const item: CanvasMediaInputArg = {
      kind: outputKind,
      draftId: srcAssetId ?? draftMatch?.[1],
      url: srcUrl && !srcUrl.startsWith('data:') ? srcUrl : undefined,
      dataUrl: srcUrl.startsWith('data:') ? srcUrl : undefined,
      filename: src.title,
    };
    const prev = mediaInputs[slotId];
    if (Array.isArray(prev)) prev.push(item);
    else if (prev) mediaInputs[slotId] = [prev, item];
    else mediaInputs[slotId] = item;
  }

  let task: TaskItem;
  try {
    task = await submitCanvasNodeTask({
      workflowId,
      prompt: typeof genNode.prompt === 'string' ? genNode.prompt : '',
      textInputs: genNode.textInputs && typeof genNode.textInputs === 'object' ? genNode.textInputs : undefined,
      params: genNode.paramValues && typeof genNode.paramValues === 'object' ? genNode.paramValues : undefined,
      ratio: typeof genNode.ratio === 'string' ? genNode.ratio : undefined,
      mediaInputs,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failedNodes = nodes.map(n =>
      n.id === nodeId
        ? { ...n, status: 'idle', progress: 0, activeTaskId: undefined, error: message }
        : n,
    );
    const failedCanvas = saveAndBroadcastCanvas(doc, failedNodes, edges);
    attachCanvasToSession(sessionId, failedCanvas);
    throw error;
  }

  const spec = specs.find(item => item.id === workflowId);
  const outputKind: 'image' | 'video' =
    genNode.mode === 'video' || spec?.kind === 'video' || spec?.outputs?.some(output => output.kind === 'video')
      ? 'video'
      : 'image';
  const pending = createPendingOutputNode(nodes, edges, nodeId, {
    taskId: task.id,
    kind: outputKind,
    prompt: typeof genNode.prompt === 'string' ? genNode.prompt : undefined,
  });
  const runningNodes = pending.nodes.map(n =>
    n.id === nodeId ? { ...n, status: 'queued', progress: 5, activeTaskId: task.id, error: undefined } : n,
  );
  const saved = saveAndBroadcastCanvas(doc, runningNodes, pending.edges);
  attachCanvasToSession(sessionId, saved);

  return {
    taskId: task.id,
    status: task.status,
    ...(task.error ? { error: task.error } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

app.post('/api/canvases/:id/nodes/:nodeId/active-take', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const takeId = typeof body.takeId === 'string' ? body.takeId.trim() : '';
  if (!takeId) {
    res.status(400).json({ error: 'takeId is required' });
    return;
  }
  try {
    const doc = canvasStore.get(req.params.id);
    if (!doc) {
      res.status(404).json({ error: `画布不存在: ${req.params.id}` });
      return;
    }
    const result = setCanvasNodeActiveTake(doc.nodes as AnyCanvasNode[], req.params.nodeId, takeId);
    if (!result.changed) {
      res.status(400).json({ error: `节点 ${req.params.nodeId} 不存在指定的 Take: ${takeId}` });
      return;
    }
    const canvas = saveAndBroadcastCanvas(doc, result.nodes, doc.edges);
    res.json({ ok: true, canvas });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.post('/api/canvases/:id/nodes/:nodeId/run', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() || undefined : undefined;
  try {
    const doc = canvasStore.get(req.params.id);
    if (!doc) throw new Error(`画布不存在: ${req.params.id}`);
    const node = (doc.nodes as AnyCanvasNode[]).find(item => item.id === req.params.nodeId);
    if (node?.kind === 'custom') {
      const params = body.params && typeof body.params === 'object' ? body.params as Record<string, unknown> : undefined;
      const inputs = body.inputs && typeof body.inputs === 'object' ? body.inputs as Record<string, string> : undefined;
      const result = await runCustomCanvasNode(req.params.id, req.params.nodeId, {
        ...(params ? { params } : {}),
        ...(inputs ? { inputs } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      res.json(result);
      return;
    }
    const result = await runCanvasNodeTask(req.params.id, req.params.nodeId, sessionId);
    res.json({ ok: true, canvasId: req.params.id, nodeId: req.params.nodeId, ...result });
  } catch (error) {
    const code = typeof (error as { statusCode?: number }).statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : 400;
    res.status(code).json({ error: (error as Error).message });
  }
});

export const mcpServer: McpServerInstance = createDirectorMCPServer(
  taskQueue,
  () => true,
  () => readSettings(SETTINGS_FILE).agent.pollTaskStatus,
  undefined,
  {
    canvas: {
      list: () => canvasStore.list(),
      getSessionCanvasId: sessionId => {
        if (!sessionId) return undefined;
        return readSessions(SESSIONS_FILE).sessions.find(s => s.id === sessionId)?.canvasId;
      },
      get: id => canvasStore.get(id),
      create: async (input, sessionId) => {
        const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : '新画布';
        const id = typeof input.id === 'string' && input.id.trim()
          ? input.id.trim()
          : `canvas-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
          throw new Error('画布 ID 只能包含字母、数字、- 和 _，且不超过 64 个字符');
        }
        if (canvasStore.get(id)) {
          throw new Error(`画布已存在：${id}`);
        }
        const workflow: CanvasWorkflowMeta | undefined =
          input.kind === 'short-video' || input.stage
            ? { kind: 'short-video', stage: input.stage ?? 'script' }
            : undefined;
        const doc = canvasStore.save(id, {
          title,
          nodes: [],
          edges: [],
          viewport: { x: 40, y: 48, scale: 0.92 },
          ...(workflow ? { workflow } : {}),
        });
        broadcastCanvas('*', { type: 'canvas:updated', canvas: doc });
        attachCanvasToSession(sessionId, doc);
        console.log(`[canvas.create] id=${doc.id} title=${doc.title} stage=${doc.workflow?.stage ?? '-'}`);
        return { canvas: doc };
      },
      setStage: async (id, stage, sessionId) => {
        const existing = ensureCanvasDoc(id);
        const specs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        const { warnings } = validateStageTransition(existing, stage, specs);
        const updated = canvasStore.updateWorkflow(existing.id, { kind: 'short-video', stage });
        if (!updated) throw new Error(`画布不存在: ${id}`);
        broadcastCanvas(updated.id, { type: 'canvas:updated', canvas: updated });
        attachCanvasToSession(sessionId, updated);
        return { canvas: updated, ...(warnings.length ? { warnings } : {}) };
      },
      addNodes: async (id, inputs, sessionId) => {
        const doc = ensureCanvasDoc(id);
        const resolvedInputs = inputs.map(input => {
          if (input.kind !== 'image' && input.kind !== 'video') return input;
          const mediaInput = input as typeof input & { kind: 'image' | 'video' };
          const resolved = resolveCanvasMediaImport(mediaInput, sessionId);
          return { ...input, url: resolved.url, ...(resolved.assetId ? { assetId: resolved.assetId } : {}) };
        });
        const res = addCanvasNodes(doc.nodes as AnyCanvasNode[], resolvedInputs);
        let nextNodes = res.nodes;
        let nextEdges = doc.edges as AnyCanvasEdge[];
        const created = [...res.created];
        for (const node of res.created) {
          if (node.kind !== 'generator') continue;
          const outputKind: 'image' | 'video' = node.mode === 'video' || node.stage === 'video' ? 'video' : 'image';
          const placeholder = ensureGeneratorOutputPlaceholder(nextNodes, nextEdges, node.id, outputKind);
          if (!placeholder.created) continue;
          nextNodes = placeholder.nodes;
          nextEdges = placeholder.edges;
          const placeholderNode = nextNodes.find(n => n.id === placeholder.nodeId);
          if (placeholderNode) created.push(placeholderNode);
        }
        const canvas = saveAndBroadcastCanvas(doc, nextNodes, nextEdges);
        const specs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        const warnings = auditCanvasGates(canvas, specs);
        attachCanvasToSession(sessionId, canvas);
        return { canvas, created, ...(warnings.length ? { warnings } : {}) };
      },
      updateNodes: async (id, updates, sessionId) => {
        const doc = ensureCanvasDoc(id);
        const res = updateCanvasNodes(doc.nodes as AnyCanvasNode[], updates);
        const canvas = saveAndBroadcastCanvas(doc, res.nodes, doc.edges);
        const specs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        const warnings = auditCanvasGates(canvas, specs);
        attachCanvasToSession(sessionId, canvas);
        return { canvas, updated: res.updated, ...(warnings.length ? { warnings } : {}) };
      },
      deleteNodes: async (id, nodeIds, sessionId) => {
        const doc = ensureCanvasDoc(id);
        const res = deleteCanvasNodes(doc.nodes as AnyCanvasNode[], doc.edges as AnyCanvasEdge[], nodeIds);
        const canvas = saveAndBroadcastCanvas(doc, res.nodes, res.edges);
        attachCanvasToSession(sessionId, canvas);
        return { canvas, deleted: res.deleted };
      },
      connect: async (id, links, sessionId) => {
        const doc = ensureCanvasDoc(id);
        const nodes = doc.nodes as AnyCanvasNode[];
        const specs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        const validated = validateCanvasConnectLinks(nodes, doc.edges as AnyCanvasEdge[], links, specs);
        const res = connectCanvasNodes(doc.nodes as AnyCanvasNode[], doc.edges as AnyCanvasEdge[], validated.links);
        const canvas = saveAndBroadcastCanvas(doc, doc.nodes, res.edges);
        attachCanvasToSession(sessionId, canvas);
        return { canvas, connected: res.connected, ...(validated.warnings.length ? { warnings: validated.warnings } : {}) };
      },
      disconnect: async (id, edgeIds, sessionId) => {
        const doc = ensureCanvasDoc(id);
        const res = disconnectCanvasEdges(doc.edges as AnyCanvasEdge[], edgeIds);
        const canvas = saveAndBroadcastCanvas(doc, doc.nodes, res.edges);
        attachCanvasToSession(sessionId, canvas);
        return { canvas, removed: res.removed };
      },
      runNode: async (id, nodeId, sessionId) => {
        const doc = canvasStore.get(id);
        const node = (doc?.nodes as AnyCanvasNode[] | undefined)?.find(item => item.id === nodeId);
        if (node?.kind === 'custom') {
          return (await runCustomCanvasNode(id, nodeId, { sessionId })) as Record<string, unknown> & {
            status: string;
            warnings?: CanvasGateWarning[];
          };
        }
        return (await runCanvasNodeTask(id, nodeId, sessionId)) as unknown as Record<string, unknown> & {
          status: string;
          warnings?: CanvasGateWarning[];
        };
      },
      imageView: async (id, nodeId) => getCanvasImageView(id, nodeId),
      videoInfo: async (id, nodeId) => getCanvasVideoInfo(id, nodeId),
      videoFrame: async (id, nodeId, options) => getCanvasVideoFrame(id, nodeId, options),
    },
    gateway: {
      status: async () => {
        const cfg = applyGatewayConfig();
        const health = await checkGatewayHealth(cfg.baseUrl);
        const models = await getWorkflows().catch(() => [] as WorkflowSpec[]);
        return { ...health, apiKeyConfigured: Boolean(cfg.apiKey), models: models.map(m => ({ id: m.id, name: m.name, kind: m.kind })) };
      },
      refreshModels: async () => {
        applyGatewayConfig();
        const models = await refreshWorkflows();
        return { count: models.length, models: models.map(m => ({ id: m.id, name: m.name, kind: m.kind })) };
      },
    },
    errorLog: errorLogStore,
  },
);

function responseBlockOrder(block: RenderedResponseBlock): number {
  if (typeof block.order === 'number') return block.order;
  return block.type === 'thinking' || block.id === '__thinking__' ? -1 : Number.MAX_SAFE_INTEGER;
}

/** 按回复策略隐藏任务对象中的 prompt，避免从活动面板或产物元数据旁路泄漏。 */
function taskForResponse(task: TaskItem, policy: PluginResponsePolicy): TaskItem {
  if (pluginResponseAllows(policy, 'prompt')) return task;
  return {
    ...task,
    prompt: '',
    outputs: task.outputs?.map(output => output.generation
      ? { ...output, generation: { ...output.generation, prompt: '' } }
      : output),
  };
}

/* ---------------- 会话（JSON 文件持久化，照搬 v1 方案） ---------------- */

/** 会话元信息列表 + 当前会话 id */
app.get('/api/sessions', (_req, res) => {
  res.json(sessionList(SESSIONS_FILE));
});

/** 批量删除会话 */
app.delete('/api/sessions', (req, res) => {
  const ids: string[] = Array.isArray(req.body?.ids)
    ? Array.from(new Set<string>((req.body.ids as unknown[]).filter((id: unknown): id is string => typeof id === 'string' && Boolean(id.trim()))))
    : [];
  if (ids.length === 0) {
    res.status(400).json({ error: 'ids is required' });
    return;
  }
  try {
    ids.forEach(id => activityRegistry.cancelSession(id));
    const f = deleteSessions(SESSIONS_FILE, ids);
    res.json({
      sessions: f.sessions.map(toSessionMeta),
      activeId: f.activeId,
    });
  } catch (e) {
    if (e instanceof SessionError) { res.status(404).json({ error: e.message }); return; }
    throw e;
  }
});

/** 新建会话 */
app.post('/api/sessions', (_req, res) => {
  const f = createSession(SESSIONS_FILE);
  res.json({
    sessions: f.sessions.map(toSessionMeta),
    activeId: f.activeId,
  });
});

/** 重命名会话 */
app.patch('/api/sessions/:id', (req, res) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title : '';
    const f = renameSession(SESSIONS_FILE, req.params.id, title);
    res.json({ ok: true, sessions: f.sessions.map(toSessionMeta), activeId: f.activeId });
  } catch (e) {
    if (e instanceof SessionError) { res.status(404).json({ error: e.message }); return; }
    throw e;
  }
});

/** 绑定或解绑会话的工作流画布 */
app.patch('/api/sessions/:id/canvas', (req, res) => {
  const rawCanvasId = (req.body as { canvasId?: unknown } | undefined)?.canvasId;
  const canvasId = rawCanvasId === null || rawCanvasId === ''
    ? null
    : typeof rawCanvasId === 'string' && rawCanvasId.trim()
      ? rawCanvasId.trim()
      : undefined;
  if (canvasId === undefined) {
    res.status(400).json({ error: 'canvasId must be a non-empty string or null' });
    return;
  }
  if (canvasId !== null) {
    try {
      if (!canvasStore.get(canvasId)) {
        res.status(404).json({ error: `Canvas not found: ${canvasId}` });
        return;
      }
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
      return;
    }
  }
  try {
    const f = bindSessionCanvas(SESSIONS_FILE, req.params.id, canvasId);
    res.json({ ok: true, sessions: f.sessions.map(toSessionMeta), activeId: f.activeId });
  } catch (e) {
    if (e instanceof SessionError) { res.status(404).json({ error: e.message }); return; }
    throw e;
  }
});

/** 删除会话 */
app.delete('/api/sessions/:id', (req, res) => {
  try {
    activityRegistry.cancelSession(req.params.id);
    const f = deleteSession(SESSIONS_FILE, req.params.id);
    res.json({
      sessions: f.sessions.map(toSessionMeta),
      activeId: f.activeId,
    });
  } catch (e) {
    if (e instanceof SessionError) { res.status(404).json({ error: e.message }); return; }
    throw e;
  }
});

/** 切换当前会话 */
app.post('/api/sessions/:id/select', (req, res) => {
  try {
    const f = selectSession(SESSIONS_FILE, req.params.id);
    res.json({ ok: true, activeId: f.activeId });
  } catch (e) {
    if (e instanceof SessionError) { res.status(404).json({ error: e.message }); return; }
    throw e;
  }
});

/** 会话消息（刷新恢复历史） */
app.get('/api/sessions/:id/messages', (req, res) => {
  try {
    res.json(sessionMessages(SESSIONS_FILE, req.params.id));
  } catch (e) {
    if (e instanceof SessionError) { res.status(404).json({ error: e.message }); return; }
    throw e;
  }
});

/** 终止活动会话，并联动取消该会话的未完成生成任务 */
app.post('/api/sessions/:id/cancel', (req, res) => {
  const id = req.params.id;
  const knownSession = sessionList(SESSIONS_FILE).sessions.some(session => session.id === id);
  const hasTask = taskQueue.list().some(task => task.sessionId === id && (task.status === 'queued' || task.status === 'running'));
  if (!knownSession && !activityRegistry.getSession(id) && !hasTask) {
    res.status(404).json({ error: `会话不存在: ${id}` });
    return;
  }
  const canceledTasks = activityRegistry.cancelSession(id);
  res.json({ ok: true, sessionId: id, canceledTaskIds: canceledTasks.map(task => task.id) });
});

/** 运行中会话事件流：刷新后的客户端可回放并继续订阅同一轮 Agent 输出 */
app.get('/api/sessions/:id/events', (req, res) => {
  if (!activityRegistry.getSession(req.params.id)) {
    res.status(404).json({ error: 'session is not running' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const parsedAfter = Number(req.query.after ?? 0);
  const afterSequence = Number.isFinite(parsedAfter) && parsedAfter >= 0 ? parsedAfter : 0;
  let closed = false;
  let unsubscribe: () => void = () => undefined;
  const send = (envelope: { sequence: number; event: Record<string, unknown> }) => {
    if (closed) return;
    res.write(`id: ${envelope.sequence}\nevent: session:event\ndata: ${JSON.stringify(envelope)}\n\n`);
    if (envelope.event.type === 'agent:end') {
      closed = true;
      unsubscribe();
      res.end();
    }
  };
  unsubscribe = activityRegistry.subscribeSession(req.params.id, send, afterSequence);
  if (closed) unsubscribe();
  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15_000);

  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/** 更新会话最后一条消息（SSE 终态落库：done/error/cancelled） */
app.post('/api/sessions/:id/messages/last', (req, res) => {
  try {
    const body = req.body ?? {};
    const msg: StoredMessage = {
      role: body.role === 'user' ? 'user' : 'assistant',
      content: typeof body.content === 'string' ? body.content : '',
      thinking: typeof body.thinking === 'string' ? body.thinking : undefined,
      thinkingDurationMs: typeof body.thinkingDurationMs === 'number' ? body.thinkingDurationMs : undefined,
      status: typeof body.status === 'string' ? body.status : undefined,
      toolCalls: Array.isArray(body.toolCalls) ? body.toolCalls : undefined,
      trace: Array.isArray(body.trace) ? body.trace : undefined,
      tasks: Array.isArray(body.tasks) ? body.tasks : undefined,
      actionCards: Array.isArray(body.actionCards) ? body.actionCards : undefined,
      stages: Array.isArray(body.stages) ? body.stages : undefined,
      routes: Array.isArray(body.routes) ? body.routes : undefined,
      generationPrompts: Array.isArray(body.generationPrompts) ? body.generationPrompts : undefined,
      responseBlocks: Array.isArray(body.responseBlocks) ? body.responseBlocks : undefined,
      responseProtocolActive: body.responseProtocolActive === true ? true : undefined,
      jobId: typeof body.jobId === 'string' ? body.jobId : undefined,
      assets: Array.isArray(body.assets) ? body.assets : undefined,
    };
    updateLastMessage(SESSIONS_FILE, req.params.id, msg);
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof SessionError) { res.status(404).json({ error: e.message }); return; }
    throw e;
  }
});

/** 以指定用户消息为起点创建分支会话 */
app.post('/api/sessions/:id/fork', (req, res) => {
  try {
    const index = Number(req.body?.index);
    const result = forkSession(SESSIONS_FILE, req.params.id, index);
    const meta = result.file.sessions.map(toSessionMeta);
    const branch = result.file.sessions.find(s => s.id === result.sessionId);
    res.json({
      ok: true,
      sessionId: result.sessionId,
      sessions: meta,
      activeId: result.sessionId,
      messages: branch?.messages ?? [],
    });
  } catch (e) {
    if (e instanceof SessionError) {
      res.status(e.code === 'SESSION_NOT_FOUND' ? 404 : 400).json({ error: e.message });
      return;
    }
    throw e;
  }
});

/** 回退到指定用户消息之前：移除该消息及其后续消息 */
app.post('/api/sessions/:id/revert', (req, res) => {
  try {
    const index = Number(req.body?.index);
    const f = revertSession(SESSIONS_FILE, req.params.id, index);
    const session = f.sessions.find(item => item.id === req.params.id);
    res.json({ ok: true, messages: session?.messages ?? [] });
  } catch (e) {
    if (e instanceof SessionError) {
      res.status(e.code === 'SESSION_NOT_FOUND' ? 404 : 400).json({ error: e.message });
      return;
    }
    throw e;
  }
});

/** 切换助手消息的版本（重新生成的多版本切换） */
app.post('/api/sessions/:id/messages/:index/version', (req, res) => {
  try {
    const versionIndex = Number(req.body?.versionIndex);
    const f = setMessageVersion(SESSIONS_FILE, req.params.id, Number(req.params.index), versionIndex);
    const session = f.sessions.find(item => item.id === req.params.id);
    const message = session?.messages[Number(req.params.index)];
    res.json({ ok: true, message });
  } catch (e) {
    if (e instanceof SessionError) {
      res.status(e.code === 'SESSION_NOT_FOUND' ? 404 : 400).json({ error: e.message });
      return;
    }
    throw e;
  }
});

/** 删除一条用户或助手消息；删除后后续 Agent 只使用剩余可见消息重建上下文。 */
app.delete('/api/sessions/:id/messages/:index', (req, res) => {
  try {
    const f = deleteMessage(SESSIONS_FILE, req.params.id, Number(req.params.index));
    const session = f.sessions.find(item => item.id === req.params.id);
    res.json({ ok: true, messages: session?.messages ?? [] });
  } catch (e) {
    if (e instanceof SessionError) {
      res.status(e.code === 'MESSAGE_NOT_FOUND' ? 400 : 404).json({ error: e.message });
      return;
    }
    throw e;
  }
});

/* ---------------- 页面数据 ---------------- */

app.get('/api/generate', (_req, res) => {
  res.json(generateData);
});

/* ---------------- 网关对接 ---------------- */

async function gatewayStatusPayload() {
  const cfg = applyGatewayConfig();
  const health = await checkGatewayHealth(cfg.baseUrl);
  let models: WorkflowSpec[] = [];
  if (health.connected) {
    models = await getWorkflows().catch(() => [] as WorkflowSpec[]);
  }
  return {
    connected: health.connected,
    baseUrl: cfg.baseUrl,
    apiKeyConfigured: Boolean(cfg.apiKey),
    ...(health.error ? { error: health.error } : {}),
    ...(health.backends ? { backends: health.backends } : {}),
    modelCount: models.length,
  };
}

/** 网关连接状态与模型数量 */
app.get('/api/gateway/status', async (_req, res) => {
  res.json(await gatewayStatusPayload());
});

/** 重新拉取网关暴露的模型目录 */
app.post('/api/gateway/models/refresh', async (_req, res) => {
  try {
    applyGatewayConfig();
    invalidateModelCache();
    const models = await refreshWorkflows();
    res.json({ ok: true, count: models.length, models: models.map(m => ({ id: m.id, name: m.name, kind: m.kind })) });
  } catch (e) {
    res.status(502).json({ ok: false, error: (e as Error).message });
  }
});

/** 模型列表（网关 /api/v1/workflows 转换后的前端契约） */
app.get('/api/workflows', async (_req, res) => {
  try {
    applyGatewayConfig();
    const specs = await getWorkflows();
    res.json(
      specs.map(s => ({
        id: s.id,
        providerId: 'default',
        name: s.name,
        description: s.description,
        kind: s.kind,
        inputs: s.inputs,
        params: s.params,
        outputs: s.outputs,
        capabilities: s.capabilities,
        defaults: s.defaults,
        ...(s.loras ? { loras: s.loras } : {}),
      })),
    );
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

/** 聊天参考素材文件访问 */
app.get('/api/chat-media/:name', (req, res) => {
  const name = path.basename(req.params.name);
  if (!name || !/^[\w.-]+$/.test(name)) {
    res.status(400).json({ error: 'invalid name' });
    return;
  }
  const file = path.join(CHAT_MEDIA_DIR, name);
  if (!existsSync(file)) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  res.setHeader('Content-Type', inferMimeType(name) ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(file);
});

/** 活动会话与生成任务快照 */
app.get('/api/activity', (_req, res) => {
  res.json(activityRegistry.snapshot());
});

/** 活动会话与生成任务实时事件流 */
app.get('/api/activity/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (event: unknown) => {
    res.write(`event: activity\ndata: ${JSON.stringify(event)}\n\n`);
  };
  send({ type: 'snapshot', snapshot: activityRegistry.snapshot() });
  const unsubscribe = activityRegistry.subscribe(send);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/** 生成任务实时事件流（SSE） */
app.get('/api/generate/:jobId/events', (req, res) => {
  const job = getJob(taskQueue, req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'job not found' });
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');

  const send = (evt: unknown) => {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  };
  const unsubscribe = subscribeJob(taskQueue, req.params.jobId, send);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/** 任务快照（供重连/轮询） */
app.get('/api/generate/:jobId', (req, res) => {
  const job = getJob(taskQueue, req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'job not found' });
    return;
  }
  res.json(jobSnapshot(job));
});

/** 取消生成 */
app.post('/api/generate/:jobId/cancel', async (req, res) => {
  const ok = await cancelJob(taskQueue, req.params.jobId);
  res.json({ ok });
});

/* ---------------- 设置（JSON 文件持久化，照搬 v1 方案） ---------------- */

/** 当前设置（前端设置弹窗初始化用） */
app.get('/api/settings', (_req, res) => {
  const current = readSettings(SETTINGS_FILE);
  const effective = effectiveGatewayConfig(current);
  res.json({
    gateway: { baseUrl: effective.baseUrl, apiKey: effective.apiKey ?? '' },
    agent: current.agent,
    imageGen: current.imageGen,
    storage: current.storage,
    ui: current.ui,
    shortcuts: current.shortcuts,
  });
});

/* ---------------- 提示词管理 ---------------- */

app.get('/api/prompts', (_req, res) => {
  const store = readPromptStore(PROMPTS_FILE);
  res.json({
    ...store,
    systemPrompt: resolveAgentSystemPrompt(store.systemPrompt),
    systemPromptIsDefault: !store.systemPrompt.trim(),
    jailbreakPrompts: store.jailbreakPrompts,
  });
});

app.put('/api/prompts/system', (req, res) => {
  try {
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const isDefault = content.trim() === DEFAULT_AGENT_SYSTEM_PROMPT.trim();
    const store = updateSystemPrompt(isDefault ? '' : content, PROMPTS_FILE);
    res.json({ ok: true, systemPrompt: resolveAgentSystemPrompt(store.systemPrompt), systemPromptIsDefault: !store.systemPrompt.trim() });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

app.put('/api/prompts/jailbreak', (req, res) => {
  try {
    const prompts = Array.isArray(req.body?.prompts) ? req.body.prompts : [];
    const store = updateJailbreakPrompts(prompts, PROMPTS_FILE);
    res.json({ ok: true, jailbreakPrompts: store.jailbreakPrompts });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

app.post('/api/prompt-templates', (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
    const store = createPromptTemplate({ name, content, description }, PROMPTS_FILE);
    res.json({ ok: true, templates: store.templates });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

app.put('/api/prompt-templates/:id', (req, res) => {
  try {
    const store = updatePromptTemplate(req.params.id, {
      name: typeof req.body?.name === 'string' ? req.body.name : undefined,
      description: typeof req.body?.description === 'string' ? req.body.description : undefined,
      content: typeof req.body?.content === 'string' ? req.body.content : undefined,
    }, PROMPTS_FILE);
    res.json({ ok: true, templates: store.templates });
  } catch (e) {
    const message = (e as Error).message;
    res.status(message.includes('不存在') ? 404 : 400).json({ ok: false, error: message });
  }
});

app.delete('/api/prompt-templates/:id', (req, res) => {
  try {
    const store = deletePromptTemplate(req.params.id, PROMPTS_FILE);
    res.json({ ok: true, templates: store.templates });
  } catch (e) {
    const message = (e as Error).message;
    res.status(message.includes('不存在') ? 404 : 400).json({ ok: false, error: message });
  }
});

app.put('/api/prompts/model-defaults/:id', (req, res) => {
  try {
    const store = updateModelPromptDefaults(req.params.id, {
      positive: typeof req.body?.positive === 'string' ? req.body.positive : undefined,
      negative: typeof req.body?.negative === 'string' ? req.body.negative : undefined,
      style: typeof req.body?.style === 'string' ? req.body.style : undefined,
    }, PROMPTS_FILE);
    res.json({ ok: true, modelDefaults: store.modelDefaults });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

/** Agent 模型列表：设置弹窗按需从当前 Pi 配置读取 */
app.get('/api/agent/models', async (_req, res) => {
  res.json({ models: await listAgentModels() });
});

/** 更新 Agent 默认模型、thinking 强度与虚构对话历史 */
app.post('/api/settings/agent', (req, res) => {
  try {
    const partial: Partial<AgentSettings> = {
      model: typeof req.body?.model === 'string' ? req.body.model : undefined,
      thinking: typeof req.body?.thinking === 'string' ? req.body.thinking as AgentSettings['thinking'] : undefined,
      pollTaskStatus: typeof req.body?.pollTaskStatus === 'boolean' ? req.body.pollTaskStatus : undefined,
      fabricatedEnabled: typeof req.body?.fabricatedEnabled === 'boolean' ? req.body.fabricatedEnabled : undefined,
      fabricatedHistory: Array.isArray(req.body?.fabricatedHistory) ? req.body.fabricatedHistory : undefined,
    };
    const updated = updateAgentSettings(SETTINGS_FILE, partial);
    res.json({ ok: true, agent: updated.agent });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

/** 更新生图默认设置 */
app.post('/api/settings/image-gen', (req, res) => {
  try {
    const partial = req.body as Partial<ImageGenSettings>;
    const updated = updateImageGenSettings(SETTINGS_FILE, partial);
    res.json({ ok: true, imageGen: updated });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

/** 更新产物存储目录：持久化并检查目录可写 */
app.post('/api/settings/storage', (req, res) => {
  const outputDir = typeof req.body?.outputDir === 'string' ? req.body.outputDir : '';
  try {
    const candidate = new DraftStore({ indexFile: DRAFTS_INDEX_FILE, outputDir });
    if (!candidate.isWritable()) throw new Error('产物存储目录不可写');
    const updated = updateStorageSettings(SETTINGS_FILE, { outputDir });
    draftStore.setOutputDir(updated.storage.outputDir);
    res.json({ ok: true, storage: updated.storage });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

app.post('/api/settings/ui', (req, res) => {
  try {
    const scale = typeof req.body?.scale === 'number' ? req.body.scale : Number(req.body?.scale);
    const updated = updateUISettings(SETTINGS_FILE, { scale });
    res.json({ ok: true, ui: updated.ui });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

app.post('/api/settings/shortcuts', (req, res) => {
  try {
    const raw = req.body?.bindings;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('bindings must be an object');
    }
    const updated = updateShortcutSettings(SETTINGS_FILE, raw as Record<string, unknown>);
    res.json({ ok: true, shortcuts: updated.shortcuts });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

/** 当前草稿列表 */
app.get('/api/drafts', (req, res) => {
  // 旧草稿记录没有保存 generation，从已完成任务产物中回填，保证资产页查看器与对话内一致
  const tasks = taskQueue.list();
  const scope = req.query.scope === 'assets' ? 'assets' : 'all';
  const records = draftStore.list().filter(draft => scope === 'all' || draft.inAssets !== false);
  res.json({
    drafts: records.map(({ path: _path, ...draft }) => {
      if (draft.generation) return draft;
      const task = draft.taskId ? tasks.find(item => item.id === draft.taskId) : undefined;
      const output = task?.outputs?.find(item =>
        item.url === `/api/drafts/${draft.id}/file`
        || item.filename === draft.filename
        || item.generation?.taskId === draft.taskId);
      const generation = output?.generation;
      return generation ? { ...draft, generation } : draft;
    }),
  });
});

/** 读取草稿文件 */
app.get('/api/drafts/:id/file', (req, res) => {
  const draft = draftStore.get(req.params.id);
  if (!draft) {
    res.status(404).json({ error: 'draft not found' });
    return;
  }
  // 按当前存储目录解析（迁移后索引里的旧绝对路径可能失效，文件位置以 outputDir + filename 为准）
  const file = draftStore.filePath(draft.id);
  if (!file || !existsSync(file)) {
    res.status(404).json({ error: 'draft not found' });
    return;
  }
  res.setHeader('Content-Type', draftStore.contentType(draft.id) ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(file, { acceptRanges: true });
});

/** 把草稿添加到资产库 */
app.post('/api/drafts/:id/asset', (req, res) => {
  const draft = draftStore.addToAssets(req.params.id);
  if (!draft) {
    res.status(404).json({ error: 'draft not found' });
    return;
  }
  const { path: _path, ...safe } = draft;
  res.json({ ok: true, draft: safe });
});

/** 从资产库移除（保留草稿文件） */
app.delete('/api/drafts/:id/asset', (req, res) => {
  const draft = draftStore.removeFromAssets(req.params.id);
  if (!draft) {
    res.status(404).json({ error: 'draft not found' });
    return;
  }
  const { path: _path, ...safe } = draft;
  res.json({ ok: true, draft: safe });
});

/** 删除草稿 */
app.delete('/api/drafts/:id', (req, res) => {
  if (!draftStore.delete(req.params.id)) {
    res.status(404).json({ error: 'draft not found' });
    return;
  }
  res.json({ ok: true });
});

/** 在系统文件管理器中打开草稿文件所在位置 */
app.post('/api/drafts/:id/open-location', (req, res) => {
  const draft = draftStore.get(req.params.id);
  const file = draft ? draftStore.filePath(draft.id) : undefined;
  if (!file) {
    res.status(404).json({ error: 'draft not found' });
    return;
  }
  try {
    openFileLocation(file);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: (e as Error).message });
  }
});

/** 跨平台调用系统文件管理器定位文件（explorer / open -R / xdg-open） */
function openFileLocation(filePath: string): void {
  const platform = process.platform;
  if (platform === 'win32') {
    spawn('explorer', ['/select,' + filePath], { detached: true, stdio: 'ignore' }).unref();
  } else if (platform === 'darwin') {
    spawn('open', ['-R', filePath], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [path.dirname(filePath)], { detached: true, stdio: 'ignore' }).unref();
  }
}

/** 更新网关地址 / API Key：持久化 + 重新加载模型目录 + 健康检查 */
app.post('/api/settings/gateway', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    updateGatewaySettings(SETTINGS_FILE, {
      ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
      ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
    });
    const cfg = applyGatewayConfig();
    invalidateModelCache();
    const health = await checkGatewayHealth(cfg.baseUrl);
    let modelCount = 0;
    if (health.connected) {
      try {
        modelCount = (await refreshWorkflows()).length;
      } catch (e) {
        res.json({
          ok: true,
          gateway: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey ?? '' },
          connected: false,
          status: { ...health, connected: false, error: (e as Error).message },
          modelCount,
        });
        return;
      }
    }
    res.json({
      ok: true,
      gateway: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey ?? '' },
      connected: health.connected,
      status: health,
      modelCount,
    });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

/** 测试任意网关地址连通性 */
app.post('/api/gateway/test', async (req, res) => {
  try {
    const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim().replace(/\/+$/, '') : '';
    if (!/^https?:\/\//i.test(baseUrl)) throw new Error('网关地址需以 http:// 或 https:// 开头');
    const health = await checkGatewayHealth(baseUrl);
    res.json({ ok: true, health });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message });
  }
});

/* ---------------- MCP HTTP 协议端点 ---------------- */

app.post('/api/mcp', async (req, res) => {
  try {
    const sessionId = typeof req.query.sessionId === 'string' && req.query.sessionId.trim() ? req.query.sessionId.trim() : undefined;
    const jsonRpcRes = await mcpServer.handleRpcMessage(req.body, { sessionId });
    res.json(jsonRpcRes);
  } catch (err: any) {
    res.status(500).json({
      jsonrpc: '2.0',
      id: req.body?.id ?? null,
      error: { code: -32603, message: `Internal server error: ${err?.message || String(err)}` },
    });
  }
});

/* ---------------- 统一任务 API (/api/tasks) ---------------- */

/** 获取所有任务列表 */
app.get('/api/tasks', (_req, res) => {
  res.json({ tasks: taskQueue.listTasks() });
});

/** 获取单个任务详情 */
app.get('/api/tasks/:id', (req, res) => {
  const task = taskQueue.getTask(req.params.id);
  if (!task) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }
  res.json({ task });
});

/** 取消任务 */
app.post('/api/tasks/:id/cancel', (req, res) => {
  const task = taskQueue.cancelTask(req.params.id);
  if (!task) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }
  res.json({ ok: true, task });
});

/** 代理网关任务的最新 latent 预览帧（无预览返回 404，不污染错误日志） */
app.get('/api/tasks/:id/preview', async (req, res) => {
  const task = taskQueue.getTask(req.params.id);
  if (!task) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }
  if (!task.gatewayTaskId || (task.status !== 'queued' && task.status !== 'running')) {
    res.status(404).json({ error: 'Preview not available' });
    return;
  }
  try {
    const preview = await fetchGatewayTaskPreview(task.gatewayTaskId);
    if (!preview) {
      res.status(404).json({ error: 'Preview not available' });
      return;
    }
    res.setHeader('Content-Type', preview.mimeType);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.send(preview.data);
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

/** 单个任务的独立 SSE 事件流 */
app.get('/api/tasks/:id/events', (req, res) => {
  const task = taskQueue.getTask(req.params.id);
  if (!task) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: any) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // 初始推送当前快照
  sendEvent('task:snapshot', task);

  if (task.status === 'completed' || task.status === 'failed' || task.status === 'canceled') {
    res.end();
    return;
  }

  const unsubscribe = taskQueue.subscribeTask(task.id, (event, updatedTask) => {
    if (event === 'updated') {
      sendEvent('task:updated', updatedTask);
    } else if (event === 'completed') {
      sendEvent('task:completed', updatedTask);
      res.end();
    } else if (event === 'failed') {
      sendEvent('task:failed', updatedTask);
      res.end();
    } else if (event === 'canceled') {
      sendEvent('task:canceled', updatedTask);
      res.end();
    }
  });

  req.on('close', () => {
    unsubscribe();
  });
});


/* ---------------- 全局 Skill 管理 API (/api/skills) ---------------- */

app.get('/api/skills', (_req, res) => {
  res.json({ skills: listGlobalSkills(SKILLS_ROOT) });
});

app.get('/api/skills/:id', (req, res) => {
  try {
    const skill = getGlobalSkill(req.params.id, SKILLS_ROOT);
    if (!skill) {
      res.status(404).json({ error: 'Skill not found' });
      return;
    }
    res.json({ skill });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.post('/api/skills', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const id = typeof body.id === 'string' ? body.id : '';
  if (!id.trim()) {
    res.status(400).json({ error: 'Skill id is required' });
    return;
  }
  try {
    const skill = createGlobalSkill(
      {
        id,
        name: typeof body.name === 'string' ? body.name : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        content: typeof body.content === 'string' ? body.content : undefined,
      },
      SKILLS_ROOT,
    );
    res.json({ ok: true, skill });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.put('/api/skills/:id', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const content = typeof body.content === 'string' ? body.content : null;
  if (content === null) {
    res.status(400).json({ error: 'content is required' });
    return;
  }
  const refFile = typeof body.refFile === 'string' && body.refFile.trim() ? body.refFile.trim() : undefined;
  try {
    const skill = saveGlobalSkillFile(req.params.id, content, refFile, SKILLS_ROOT);
    res.json({ ok: true, skill });
  } catch (error) {
    const message = (error as Error).message;
    res.status(message.includes('不存在') ? 404 : 400).json({ error: message });
  }
});

app.delete('/api/skills/:id', (req, res) => {
  try {
    const removed = deleteGlobalSkill(req.params.id, SKILLS_ROOT);
    if (!removed) {
      res.status(404).json({ error: 'Skill not found' });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

/* ---------------- 画布持久化与真实生成 API (/api/canvases, /api/canvas/generate) ---------------- */

function canvasMediaExt(mime: string, kind: 'image' | 'video'): string {
  const normalized = mime.toLowerCase().split(';', 1)[0] ?? '';
  if (normalized === 'video/webm') return 'webm';
  if (normalized === 'video/quicktime') return 'mov';
  if (normalized === 'video/mp4' || kind === 'video') return 'mp4';
  return extensionForMime(normalized);
}

app.get('/api/canvases', (_req, res) => {
  res.json({ canvases: canvasStore.list() });
});

app.get('/api/canvases/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (event: CanvasStreamEvent) => {
    res.write(`event: canvas\ndata: ${JSON.stringify(event)}\n\n`);
  };

  let set = canvasSubscribers.get('*');
  if (!set) {
    set = new Set();
    canvasSubscribers.set('*', set);
  }
  set.add(send);

  req.on('close', () => {
    const current = canvasSubscribers.get('*');
    if (!current) return;
    current.delete(send);
    if (current.size === 0) canvasSubscribers.delete('*');
  });
});

app.get('/api/canvases/:id', (req, res) => {
  try {
    const canvas = canvasStore.get(req.params.id);
    if (!canvas) {
      res.status(404).json({ error: 'Canvas not found' });
      return;
    }
    res.json({ canvas });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

/** 获取画布视频节点元信息（帧数 / 帧率 / 时长 / 分辨率等） */
app.get('/api/canvases/:id/nodes/:nodeId/video-info', async (req, res) => {
  try {
    const info = await getCanvasVideoInfo(req.params.id, req.params.nodeId);
    res.json({ ok: true, ...info });
  } catch (error) {
    const message = (error as Error).message;
    const status = /不存在|找不到/.test(message) ? 404 : 400;
    res.status(status).json({ error: message });
  }
});

/** 抽取画布视频节点任意一帧（?frame=N 或 ?time=秒；默认第 0 帧），返回图片二进制 */
app.get('/api/canvases/:id/nodes/:nodeId/frame', async (req, res) => {
  try {
    const frameRaw = typeof req.query.frame === 'string' && req.query.frame.trim() ? Number(req.query.frame) : undefined;
    const timeRaw = typeof req.query.time === 'string' && req.query.time.trim() ? Number(req.query.time) : undefined;
    if (frameRaw !== undefined && (!Number.isFinite(frameRaw) || !Number.isInteger(frameRaw) || (frameRaw < 0 && frameRaw !== -1))) {
      res.status(400).json({ error: 'frame 必须是 0 及以上的整数，或 -1（表示最后一帧）' });
      return;
    }
    if (timeRaw !== undefined && (!Number.isFinite(timeRaw) || timeRaw < 0)) {
      res.status(400).json({ error: 'time 必须是非负秒数' });
      return;
    }
    const format = req.query.format === 'png' ? 'png' : 'jpeg';
    const maxDimensionRaw = typeof req.query.maxDimension === 'string' && req.query.maxDimension.trim()
      ? Number(req.query.maxDimension)
      : undefined;
    const result = await getCanvasVideoFrame(req.params.id, req.params.nodeId, {
      ...(frameRaw !== undefined ? { frame: frameRaw } : {}),
      ...(frameRaw === undefined && timeRaw !== undefined ? { time: timeRaw } : {}),
      format,
      ...(maxDimensionRaw !== undefined && Number.isFinite(maxDimensionRaw) && maxDimensionRaw > 0
        ? { maxDimension: maxDimensionRaw }
        : {}),
    });
    res.setHeader('Content-Type', result.frame.mimeType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Video-Frame', String(result.frame.frame));
    res.setHeader('X-Video-Time', result.frame.time.toFixed(3));
    res.setHeader('X-Video-Fps', String(result.info.fps));
    res.setHeader('X-Video-Frame-Count', String(result.info.frameCount));
    res.setHeader('X-Video-Duration', String(result.info.duration));
    res.send(result.frame.data);
  } catch (error) {
    const message = (error as Error).message;
    const status = /不存在|找不到/.test(message) ? 404 : 400;
    res.status(status).json({ error: message });
  }
});

app.get('/api/canvases/:id/events', (req, res) => {
  const canvasId = req.params.id;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (event: CanvasStreamEvent) => {
    res.write(`event: canvas\ndata: ${JSON.stringify(event)}\n\n`);
  };

  let set = canvasSubscribers.get(canvasId);
  if (!set) {
    set = new Set();
    canvasSubscribers.set(canvasId, set);
  }
  set.add(send);

  try {
    const existing = canvasStore.get(canvasId);
    if (existing) send({ type: 'canvas:updated', canvas: existing });
  } catch {
    /* ignore invalid id */
  }

  req.on('close', () => {
    const current = canvasSubscribers.get(canvasId);
    if (!current) return;
    current.delete(send);
    if (current.size === 0) canvasSubscribers.delete(canvasId);
  });
});

app.put('/api/canvases/:id', (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  const nodes = body?.nodes;
  const edges = body?.edges;
  const viewport = body?.viewport as { x?: unknown; y?: unknown; scale?: unknown } | undefined;
  if (
    !Array.isArray(nodes) ||
    !Array.isArray(edges) ||
    !viewport ||
    typeof viewport.x !== 'number' ||
    typeof viewport.y !== 'number' ||
    typeof viewport.scale !== 'number'
  ) {
    res.status(400).json({ error: 'Invalid canvas payload: nodes, edges, and viewport are required' });
    return;
  }
  try {
    const existing = canvasStore.get(req.params.id);
    const baseUpdatedAt = typeof body?.baseUpdatedAt === 'number' && Number.isFinite(body.baseUpdatedAt)
      ? body.baseUpdatedAt
      : undefined;
    if (existing && baseUpdatedAt !== undefined && existing.updatedAt > baseUpdatedAt) {
      res.status(409).json({
        error: '画布已被其他操作更新，请重新同步最新内容',
        code: 'CANVAS_CONFLICT',
        canvas: existing,
      });
      return;
    }
    const mergedNodes = existing
      ? mergeCanvasRuntimeFields(existing.nodes as AnyCanvasNode[], nodes as AnyCanvasNode[])
      : nodes;
    const canvas = canvasStore.save(req.params.id, {
      title: typeof body?.title === 'string' ? body.title : undefined,
      nodes: mergedNodes,
      edges,
      viewport: { x: viewport.x, y: viewport.y, scale: viewport.scale },
      ...(body?.workflow !== undefined ? { workflow: body.workflow as CanvasWorkflowMeta | null } : {}),
    });
    broadcastCanvas(canvas.id, { type: 'canvas:updated', canvas });
    res.json({ ok: true, canvas });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.patch('/api/canvases/:id', (req, res) => {
  const title = typeof (req.body as { title?: unknown } | undefined)?.title === 'string'
    ? (req.body as { title: string }).title.trim()
    : '';
  if (!title) {
    res.status(400).json({ error: 'title is required' });
    return;
  }
  try {
    const canvas = canvasStore.rename(req.params.id, title);
    if (!canvas) {
      res.status(404).json({ error: 'Canvas not found' });
      return;
    }
    broadcastCanvas(canvas.id, {
      type: 'canvas:renamed',
      id: canvas.id,
      title: canvas.title,
      updatedAt: canvas.updatedAt,
    });
    res.json({ ok: true, canvas });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.patch('/api/canvases/:id/workflow', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const stage = body.stage === undefined
    ? undefined
    : typeof body.stage === 'string' && SHORT_VIDEO_STAGES.includes(body.stage as ShortVideoStage)
      ? (body.stage as ShortVideoStage)
      : null;
  if (stage === null) {
    res.status(400).json({ error: 'Invalid workflow stage' });
    return;
  }
  const shotOrder = body.shotOrder === undefined
    ? undefined
    : Array.isArray(body.shotOrder)
      ? body.shotOrder.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : null;
  if (shotOrder === null) {
    res.status(400).json({ error: 'shotOrder must be an array of strings' });
    return;
  }
  try {
    const canvas = canvasStore.updateWorkflow(req.params.id, {
      kind: 'short-video',
      ...(stage !== undefined ? { stage } : {}),
      ...(shotOrder !== undefined ? { shotOrder } : {}),
    });
    if (!canvas) {
      res.status(404).json({ error: 'Canvas not found' });
      return;
    }
    broadcastCanvas(canvas.id, { type: 'canvas:updated', canvas });
    res.json({ ok: true, canvas });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.post('/api/canvases/:id/export', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clipNodeIds = Array.isArray(body.clipNodeIds)
    ? body.clipNodeIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : [];
  if (clipNodeIds.length === 0) {
    res.status(400).json({ error: 'clipNodeIds must be a non-empty array' });
    return;
  }

  let doc: CanvasDocument | null;
  try {
    doc = canvasStore.get(req.params.id);
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
    return;
  }
  if (!doc) {
    res.status(404).json({ error: 'Canvas not found' });
    return;
  }

  const nodeMap = new Map((doc.nodes as AnyCanvasNode[]).map(n => [n.id, n]));
  const chatMediaRoot = path.resolve(CHAT_MEDIA_DIR);
  const resolvedPaths: string[] = [];

  for (const clipId of clipNodeIds) {
    const node = nodeMap.get(clipId);
    if (!node || node.kind !== 'video') {
      res.status(400).json({ error: `Invalid video clip node: ${clipId}` });
      return;
    }
    const url = typeof node.url === 'string' ? node.url : '';
    const draftMatch = /^\/api\/drafts\/([\w-]+)\/file$/.exec(url);
    const chatMediaMatch = /^\/api\/chat-media\/([^/?#]+)$/.exec(url);
    let physicalPath: string | undefined;

    if (typeof node.assetId === 'string' && node.assetId.trim()) {
      physicalPath = draftStore.filePath(node.assetId.trim());
    } else if (draftMatch?.[1]) {
      physicalPath = draftStore.filePath(draftMatch[1]);
    } else if (chatMediaMatch?.[1]) {
      const safeName = decodeURIComponent(chatMediaMatch[1]);
      if (safeName !== path.basename(safeName) || safeName.includes('..')) {
        res.status(400).json({ error: `Unsafe media filename for node: ${clipId}` });
        return;
      }
      const candidate = path.resolve(chatMediaRoot, safeName);
      if (!candidate.startsWith(`${chatMediaRoot}${path.sep}`)) {
        res.status(400).json({ error: `Media path escapes allowed directory: ${clipId}` });
        return;
      }
      physicalPath = candidate;
    }

    if (!physicalPath || !existsSync(physicalPath)) {
      res.status(400).json({ error: `Video file not found for node: ${clipId}` });
      return;
    }
    resolvedPaths.push(physicalPath);
  }

  const rawTitle = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : doc.title;
  const safeTitle = rawTitle.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'final-cut';
  const tempDir = path.join(os.tmpdir(), `minidream-export-${randomUUID()}`);
  const outFile = path.join(tempDir, `${safeTitle}.mp4`);

  try {
    mkdirSync(tempDir, { recursive: true });
    await assembleVideoClips(resolvedPaths, outFile);
    const data = readFileSync(outFile);
    const draft = await draftStore.saveFromBuffer({
      kind: 'video',
      sourceName: `${safeTitle}.mp4`,
      mime: 'video/mp4',
      data,
      generation: {
        workflowId: 'video-assembly',
        prompt: `Final cut (${clipNodeIds.length} clips)`,
        createdAt: Date.now(),
      },
    });
    const finalCut = {
      draftId: draft.id,
      url: `/api/drafts/${draft.id}/file`,
      clipNodeIds,
      createdAt: draft.createdAt,
    };
    const updatedCanvas = canvasStore.updateWorkflow(doc.id, {
      kind: 'short-video',
      stage: 'assembly',
      shotOrder: clipNodeIds,
      finalCut,
    });
    if (updatedCanvas) {
      broadcastCanvas(updatedCanvas.id, { type: 'canvas:updated', canvas: updatedCanvas });
    }
    res.json({
      ok: true,
      draft,
      url: finalCut.url,
      finalCut,
      canvas: updatedCanvas ?? doc,
    });
  } catch (error) {
    const errMsg = (error as Error).message;
    errorLogStore.record({
      source: 'video_export',
      code: 'VIDEO_EXPORT_FAILED',
      message: errMsg,
      details: { canvasId: req.params.id, clipNodeIds },
    });
    res.status(500).json({ error: errMsg });
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup error */
    }
  }
});

app.delete('/api/canvases/:id', (req, res) => {
  try {
    const removed = canvasStore.remove(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'Canvas not found' });
      return;
    }
    broadcastCanvas(req.params.id, { type: 'canvas:deleted', id: req.params.id });
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.post('/api/canvas/optimize-prompt', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!rawPrompt) {
    res.status(400).json({ error: 'prompt is required' });
    return;
  }

  const rawWorkflowId = typeof body.workflowId === 'string' ? body.workflowId.trim() : '';
  const modelId = rawWorkflowId.includes('/') ? rawWorkflowId.slice(rawWorkflowId.lastIndexOf('/') + 1) : rawWorkflowId;
  const inputId = typeof body.inputId === 'string' && body.inputId.trim() ? body.inputId.trim() : undefined;
  const fieldLabel = typeof body.fieldLabel === 'string' && body.fieldLabel.trim() ? body.fieldLabel.trim() : undefined;
  const references = Array.isArray(body.references)
    ? body.references
        .filter((item): item is { title: string; kind: 'image' | 'video'; slotLabel?: string } =>
          Boolean(item && typeof item === 'object' && typeof (item as { title?: unknown }).title === 'string'),
        )
        .map(item => ({
          title: item.title,
          kind: item.kind === 'video' ? ('video' as const) : ('image' as const),
          slotLabel: typeof item.slotLabel === 'string' ? item.slotLabel : undefined,
        }))
    : undefined;

  let skillPath: string | undefined;
  let skillContent: string | undefined;
  let workflowName: string | undefined;
  let workflowDescription: string | undefined;

  if (modelId) {
    try {
      const specs = await getWorkflows();
      const matched = specs.find(spec => spec.id === modelId);
      if (matched) {
        workflowName = matched.name;
        workflowDescription = matched.description;
        skillContent = generatePluginSkill(matched);
      }
    } catch {
      /* 网关离线：仅用用户输入优化 */
    }
  }

  const extraSkills: Array<{ name: string; dir: string }> = [];
  const wfKey = `${modelId} ${workflowName ?? ''}`.toLowerCase();
  const isH3RefWorkflow = /h3|minimax/.test(wfKey) && /r2v|ref|i2v|reference/.test(wfKey);
  if (isH3RefWorkflow) {
    const moodyDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.pi/skills/moody-h3-prompt-writing');
    if (existsSync(moodyDir)) {
      extraSkills.push({ name: 'moody-h3-prompt-writing', dir: moodyDir });
    }
  }

  console.log(`[canvas:optimize-prompt] model=${modelId || '-'} inputId=${inputId ?? '-'} skillChars=${skillContent?.length ?? 0} extraSkills=${extraSkills.map(s => s.name).join(',') || '-'}`);
  const agentModel = readSettings(SETTINGS_FILE).agent?.model;
  try {
    const optimized = await runCanvasPromptOptimizer({
      prompt: rawPrompt,
      inputId,
      fieldLabel,
      workflowName,
      workflowDescription,
      skillPath,
      skillContent,
      extraSkills,
      references,
      extraSystemPrompt: readPromptStore(PROMPTS_FILE).jailbreakPrompts.map(item => item.content).join('\n\n'),
      model: agentModel,
    });
    res.json({ ok: true, prompt: optimized });
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.post('/api/canvas/generate', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const workflowId = typeof body.workflowId === 'string' ? body.workflowId.trim() : '';
  if (!workflowId) {
    res.status(400).json({ error: 'workflowId is required' });
    return;
  }

  try {
    const task = await submitCanvasNodeTask({
      workflowId,
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      textInputs: body.textInputs && typeof body.textInputs === 'object' && !Array.isArray(body.textInputs)
        ? (body.textInputs as Record<string, string>)
        : undefined,
      params: body.params && typeof body.params === 'object' && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : undefined,
      ratio: typeof body.ratio === 'string' ? body.ratio : undefined,
      mediaInputs: body.mediaInputs && typeof body.mediaInputs === 'object' && !Array.isArray(body.mediaInputs)
        ? (body.mediaInputs as Record<string, CanvasMediaInputArg | CanvasMediaInputArg[]>)
        : undefined,
    });
    res.json({ ok: true, task });
  } catch (error) {
    const code = typeof (error as { statusCode?: number }).statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : 502;
    res.status(code).json({ error: (error as Error).message });
  }
});

/* ---------------- 生成对话 ---------------- */

interface UploadPayload {
  name?: string;
  dataUrl?: string;
}

/** 生成回复：thinking 日志 + 任务卡（实时进度走 SSE） */
async function generateReply(
  message: string,
  opts: {
    workflowId?: string;
    params?: Record<string, unknown>;
    images?: UploadPayload[];
    videos?: UploadPayload[];
    sessionId?: string;
    ratio?: string;
    size?: number;
  },
): Promise<ChatReply> {
  const title = message.slice(0, 12) + (message.length > 12 ? '…' : '');
  const workflows = await getWorkflows().catch(() => [] as WorkflowSpec[]);
  if (!workflows.length) {
    return {
      title,
      stages: [{ type: 'error', logs: ['没有可用的模型：请先启动 comfy-gateway 并确认已暴露模型'] }],
    };
  }

  let spec: WorkflowSpec | null = workflows.find(w => w.id === opts.workflowId) ?? null;
  if (!spec) {
    spec =
      workflows.find(w => !w.inputs.some(i => i.kind !== 'text')) ??
      workflows.find(w => w.outputs.some(o => o.kind === 'image')) ??
      workflows[0] ??
      null;
  }
  if (!spec) {
    return {
      title,
      stages: [{ type: 'error', logs: ['没有可用的模型：请先启动 comfy-gateway 并确认已暴露模型'] }],
    };
  }

  const health = await checkGatewayHealth().catch(e => ({ connected: false, baseUrl: '', error: (e as Error).message }));
  if (!health.connected) {
    return {
      title,
      stages: [
        {
          type: 'error',
          logs: [
            `无法连接 comfy-gateway（${health.baseUrl}）。`,
            '请先启动 comfy-gateway（默认 http://127.0.0.1:8788），或在设置中修改网关地址 / 配置环境变量 GATEWAY_BASE_URL。',
            health.error ? `详情：${health.error}` : '',
          ].filter(Boolean),
        },
      ],
    };
  }

  const logs: string[] = [`已加载模型「${spec.name}」`];
  if (spec.inputs.some(i => i.kind !== 'text')) {
    logs.push(
      `模型输入：${spec.inputs
        .filter(i => i.kind !== 'text')
        .map(i => `${i.label}（${i.kind === 'image' ? '图像' : '视频'}）`)
        .join('、') || '无'}`,
    );
  }
  if (spec.outputs.length) {
    const kindLabel: Record<string, string> = {
      image: '图片', video: '视频', audio: '音频', text: '文本', number: '数值', boolean: '布尔值',
    };
    logs.push(
      `模型输出：${spec.outputs.map(o => `${o.label}（${kindLabel[o.kind] ?? o.kind}）`).join('、')}`,
    );
  }

  const requiredImages = spec.inputs.filter(i => i.kind === 'image' && (i.required || !String(i.defaultValue ?? '').trim()));
  const requiredVideos = spec.inputs.filter(i => i.kind === 'video' && (i.required || !String(i.defaultValue ?? '').trim()));
  if (requiredImages.length && (opts.images?.length ?? 0) < requiredImages.length) {
    return {
      title,
      stages: [
        {
          type: 'error',
          logs: [
            `这个模型需要 ${requiredImages.length} 张参考图${requiredImages.length > 1 ? '（按顺序对应）' : ''}，请先上传后再发送。`,
          ],
        },
      ],
    };
  }
  if (requiredVideos.length && (opts.videos?.length ?? 0) < requiredVideos.length) {
    return {
      title,
      stages: [{ type: 'error', logs: ['这个模型需要输入视频，请先上传视频再发送。'] }],
    };
  }

  try {
    logs.push('任务已加入项目生成队列，等待统一调度…');
    const task = taskQueue.submit({
      workflowId: spec.id,
      providerId: 'default',
      prompt: message,
      params: opts.params,
      sessionId: opts.sessionId,
      ratio: opts.ratio,
      size: opts.size,
      imageUploads: opts.images?.filter((item): item is UploadPayload & { dataUrl: string } => typeof item.dataUrl === 'string'),
      videoUploads: opts.videos?.filter((item): item is UploadPayload & { dataUrl: string } => typeof item.dataUrl === 'string'),
    });

    return {
      title,
      reply: `已提交生成任务（模型：${spec.name}），完成后可直接查看结果。`,
      jobId: task.id,
    };
  } catch (e) {
    return {
      title,
      stages: [{ type: 'error', logs: [`生成失败：${(e as Error).message}`] }],
    };
  }
}

/** 立即上传输入框粘贴/拖入的图片，供会话引用。 */
app.post('/api/assets/image', async (req, res) => {
  const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
  const parsed = parseDataUrl(dataUrl);
  if (!parsed || !parsed.mime.toLowerCase().startsWith('image/')) {
    res.status(400).json({ error: 'image dataUrl is required' });
    return;
  }
  try {
    const saved = saveChatMedia('image', dataUrl);
    res.json({
      kind: 'image',
      name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : undefined,
      filename: saved.filename,
      subfolder: '',
      type: 'input',
      url: `/api/chat-media/${encodeURIComponent(saved.filename)}`,
    });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

/** 立即上传输入框槽位选择的视频，供会话与工作流引用。 */
app.post('/api/assets/video', async (req, res) => {
  const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
  const parsed = parseDataUrl(dataUrl);
  if (!parsed || !parsed.mime.toLowerCase().startsWith('video/')) {
    res.status(400).json({ error: 'video dataUrl is required' });
    return;
  }
  try {
    const saved = saveChatMedia('video', dataUrl);
    res.json({
      kind: 'video',
      name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : undefined,
      filename: saved.filename,
      subfolder: '',
      type: 'input',
      url: `/api/chat-media/${encodeURIComponent(saved.filename)}`,
    });
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
  }
});

app.get('/api/logs/errors', (req, res) => {
  const limitRaw = Number(req.query.limit ?? 50);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
  const source = typeof req.query.source === 'string' && req.query.source.trim()
    ? (req.query.source.trim() as ErrorLogSource)
    : undefined;
  const workflowId = typeof req.query.workflowId === 'string' && req.query.workflowId.trim()
    ? req.query.workflowId.trim()
    : undefined;
  const taskId = typeof req.query.taskId === 'string' && req.query.taskId.trim()
    ? req.query.taskId.trim()
    : undefined;
  res.json({ errors: errorLogStore.list({ limit, source, workflowId, taskId }) });
});

app.delete('/api/logs/errors', (_req, res) => {
  errorLogStore.clear();
  res.json({ ok: true });
});

app.post('/api/chat', async (req, res) => {
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  if (!message.trim()) {
    res.status(400).json({ error: 'message is required' });
    return;
  }
  const explicitWorkflowId = typeof req.body?.workflowId === 'string' && req.body.workflowId.trim()
    ? req.body.workflowId.trim()
    : undefined;
  if (explicitWorkflowId) {
    const preflightSpecs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
    const targetSpec = preflightSpecs.find(s => s.id === explicitWorkflowId);
    if (targetSpec) {
      const imgCount = Array.isArray(req.body?.images) ? req.body.images.length : 0;
      const vidCount = Array.isArray(req.body?.videos) ? req.body.videos.length : 0;
      const missingMedia = validateWorkflowMediaRequirements(targetSpec, imgCount, vidCount);
      if (missingMedia.length > 0) {
        const messageText = `模型「${targetSpec.name}」缺少必填媒体输入：${missingMedia.join('；')}`;
        errorLogStore.record({
          source: 'chat_preflight',
          code: 'MISSING_REQUIRED_MEDIA',
          workflowId: targetSpec.id,
          message: messageText,
          details: { imgCount, vidCount, missingMedia },
        });
        res.status(400).json({ error: messageText });
        return;
      }
    }
  }
  const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
  const replaceMessageIndex = typeof req.body?.replaceMessageIndex === 'number' && Number.isInteger(req.body.replaceMessageIndex)
    ? req.body.replaceMessageIndex
    : undefined;
  const regenerateIndex = typeof req.body?.regenerateIndex === 'number' && Number.isInteger(req.body.regenerateIndex)
    ? req.body.regenerateIndex
    : undefined;
  if (regenerateIndex !== undefined) {
    if (!sessionId) {
      res.status(400).json({ error: '重新生成需要有效的 sessionId' });
      return;
    }
    try {
      const session = readSessions(SESSIONS_FILE).sessions.find(item => item.id === sessionId);
      if (!session) throw new SessionError('SESSION_NOT_FOUND', `会话不存在: ${sessionId}`);
      const target = session.messages[regenerateIndex];
      if (!target) throw new SessionError('MESSAGE_NOT_FOUND', `消息不存在: ${regenerateIndex}`);
      if (target.role !== 'assistant') throw new SessionError('MESSAGE_NOT_EDITABLE', '只能重新生成助手消息');
      // 重新生成即进入新分支：旧分支后续消息（包括后续错误）全部丢弃
      truncateAfterMessage(SESSIONS_FILE, sessionId, regenerateIndex);
    } catch (e) {
      if (e instanceof SessionError) {
        res.status(e.code === 'SESSION_NOT_FOUND' ? 404 : 400).json({ error: e.message });
        return;
      }
      throw e;
    }
  }
  if (replaceMessageIndex !== undefined) {
    if (!sessionId) {
      res.status(400).json({ error: '编辑历史消息需要有效的 sessionId' });
      return;
    }
    try {
      // 原子地删除被编辑消息及其全部后续内容；下面 appendMessage 会把新文本写成当前轮 user 消息。
      truncateMessages(SESSIONS_FILE, sessionId, replaceMessageIndex);
    } catch (e) {
      if (e instanceof SessionError) {
        res.status(e.code === 'SESSION_NOT_FOUND' ? 404 : 400).json({ error: e.message });
        return;
      }
      throw e;
    }
  }

  const isStream = req.headers.accept === 'text/event-stream' || req.query.stream === 'true' || req.body?.stream === true;

  // v1 时序：先建立 SSE，让浏览器立即进入流式读取，再做同步会话落盘。
  if (isStream) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
  }

  // 1. 用户消息落库（重新生成时不新增用户/助手消息条目）
  let sid: string;
  let sessionAfterAppend: ChatSession | undefined;
  if (regenerateIndex !== undefined) {
    sid = sessionId!;
    sessionAfterAppend = readSessions(SESSIONS_FILE).sessions.find(item => item.id === sid);
  } else {
    const append = appendMessage(SESSIONS_FILE, sessionId, {
      role: 'user',
      content: message.trim(),
      assets: Array.isArray(req.body?.assets) ? req.body.assets : undefined,
    });
    sid = append.sessionId;
    sessionAfterAppend = append.file.sessions.find(item => item.id === sid);
    // 会话首条消息时，后台用 LLM 生成对话标题（不阻塞主流程；失败保留截断标题）
    const initialTitle = sessionAfterAppend?.title ?? '';
    const isFirstMessage = (sessionAfterAppend?.messages.length ?? 0) === 1;
    if (isFirstMessage) {
      void autoTitleSession(sid, message.trim(), initialTitle);
    }
  }

  // 虚构对话历史：开关开启且有配置时**每个请求**都注入（参考 custom-first-control-prompt 的
  // “every request re-injects it”设计——种子消息只在请求路径上，不写入会话日志，
  // 因此必须每次请求都重新前置注入，否则后续轮次模型从 session 恢复的历史中
  // 看不到种子，准则/参考对话会“遗忘”；每次注入字节级一致，保持前缀缓存复用）。
  // 消息被删除/重新生成后，切换到无持久化 Pi 会话，并把可见历史按请求注入，
  // 从根上避免旧版本内容继续留在 Agent 的隐式上下文中。
  const agentCfg = readSettings(SETTINGS_FILE).agent;
  const fabricatedHistory = agentCfg.fabricatedEnabled ? agentCfg.fabricatedHistory : [];
  const contextVersion = regenerateIndex !== undefined ? 1 : (sessionAfterAppend?.contextVersion ?? 0);
  const contextHistory = regenerateIndex !== undefined
    ? (sessionAfterAppend?.messages ?? []).slice(0, regenerateIndex)
        .filter(item => typeof item.content === 'string' && item.content.trim())
        .map(item => ({ role: item.role, content: item.content }))
    : contextVersion > 0
      ? (sessionAfterAppend?.messages ?? []).slice(0, -1)
          .filter(item => typeof item.content === 'string' && item.content.trim())
          .map(item => ({ role: item.role, content: item.content }))
      : undefined;

  if (isStream) {

    let fullThinking = '';
    let fullText = '';
    const fullToolCalls: Array<Record<string, unknown>> = [];
    let responsePolicy: PluginResponsePolicy = { ...DEFAULT_PLUGIN_RESPONSE_POLICY };
    let responsePolicyActive = false;
    let responseProtocol: PluginResponseProtocol | null = null;
    let responseSpec: WorkflowSpec | undefined;
    let responseArgs: Record<string, unknown> | undefined;
    let responseRoute: WorkflowRoute | undefined;
    let pendingGeneration: { tool: NonNullable<AgentStreamEvent['tool']>; record: Record<string, unknown> } | null = null;
    const seenToolCalls = new Set<string>();
    let sessionTrace: TraceItem[] = [];
    const fullRoutes: WorkflowRoute[] = [];
    const generationPrompts: string[] = [];
    const responseBlocks = new Map<string, RenderedResponseBlock>();
    const sessionTasks = new Map<string, TaskItem>();
    const taskUnsubscribes: Array<() => void> = [];
    const agentController = new AbortController();
    let agentDone = false;
    let agentError: string | undefined;
    let activeTaskCount = 0;
    let responseEnded = false;
    let responseConnected = true;
    let runFinalized = false;
    let unsubscribeResponse: () => void = () => undefined;
    const workflowSpecs = await getWorkflows().catch(() => [] as WorkflowSpec[]);
    activityRegistry.startSession(sid, message.trim(), agentController);

    const publishEvent = (type: string, data: Record<string, unknown> = {}) => {
      activityRegistry.publishSessionEvent(sid, { type, ...data });
    };
    const sendEvent = (type: string, data: Record<string, unknown> = {}) => {
      publishEvent(type, data);
    };
    const emitThinkingBlock = () => {
      if (!fullThinking || !responseProtocol || !responseProtocol.thinking.enabled) return;
      const block: RenderedResponseBlock = {
        id: '__thinking__',
        order: -1,
        type: 'thinking',
        content: fullThinking,
        container: responseProtocol.thinking.container,
        format: responseProtocol.thinking.format,
        defaultOpen: responseProtocol.thinking.defaultOpen,
        language: responseProtocol.thinking.language,
        timing: 'always',
      };
      responseBlocks.set(block.id, block);
      sendEvent('agent:response_block', { block });
    };
    const contextFor = (
      spec: WorkflowSpec,
      args: Record<string, unknown>,
      route?: WorkflowRoute,
      task?: TaskItem,
      status?: string,
    ): PluginResponseContext => {
      const normalized = normalizeFormSubmission(spec, {
        formValues: args.formValues && typeof args.formValues === 'object' ? args.formValues as Record<string, unknown> : undefined,
        files: args.files && typeof args.files === 'object' ? args.files as Record<string, unknown> : undefined,
        prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
        params: args.params && typeof args.params === 'object' ? args.params as Record<string, unknown> : undefined,
        inputs: args.inputs && typeof args.inputs === 'object' ? args.inputs as Record<string, unknown> : undefined,
        images: Array.isArray(args.images) ? args.images as unknown[] : undefined,
        videos: Array.isArray(args.videos) ? args.videos as unknown[] : undefined,
        lora_overrides: args.lora_overrides !== undefined ? args.lora_overrides : args.loraOverrides,
      });
      const manifestDefaults = Object.fromEntries(
        spec.params.filter(item => !item.hidden && item.llm !== false).map(item => [item.id, item.default]),
      );
      const effectiveParams = task?.generationParams && typeof task.generationParams === 'object'
        ? { ...manifestDefaults, ...normalized.formValues, ...task.generationParams }
        : { ...manifestDefaults, ...normalized.formValues };
      const input: Record<string, unknown> = {};
      for (const item of spec.inputs) {
        if (item.hidden || item.kind !== 'text') continue;
        const val = effectiveParams[item.id];
        if (val !== undefined) input[item.id] = val;
      }
      const param: Record<string, unknown> = {};
      for (const item of spec.params) {
        if (item.hidden || item.llm === false) continue;
        const value = effectiveParams[item.id] !== undefined ? effectiveParams[item.id] : effectiveParams[item.field];
        if (value !== undefined) param[item.id] = value;
      }
      const negativeKey = spec.inputs.find(item => !item.hidden && item.kind === 'text' && /negative/i.test(`${item.id} ${item.label}`))?.id
        ?? spec.params.find(item => !item.hidden && item.llm !== false && /负面|反面|negative/i.test(`${item.label} ${item.description ?? ''}`))?.id;
      const statusText = status === 'completed'
        ? `已完成（产出 ${task?.outputs?.length ?? 0} 项${task?.outputs?.length ? `：${task.outputs.map(o => o.kind).join(', ')}` : ''}）`
        : status === 'failed'
          ? `失败：${task?.error || '未知错误'}`
          : status === 'canceled'
            ? '已取消'
            : status === 'submitted'
              ? '已提交至队列'
              : status;
      return {
        plugin: { name: spec.name, description: spec.description },
        input,
        param,
        generation: {
          prompt: normalized.prompt || (typeof args.prompt === 'string' ? args.prompt : undefined),
          negativePrompt: negativeKey ? effectiveParams[negativeKey] : undefined,
          formSummary: formatFormSummary(spec, effectiveParams, normalized.files),
          error: task?.error,
          workflowName: spec.name,
          intent: route?.intent,
        },
        route: {
          requestedWorkflow: route?.requestedWorkflowId,
          finalWorkflow: route?.finalWorkflowId ?? spec.id,
          reason: route?.reason,
        },
        result: {
          count: task?.outputs?.length,
          types: task?.outputs?.map(output => output.kind).join(', '),
          status: statusText,
        },
        assistant: { reply: fullText },
      };
    };
    const emitResponseBlocks = (timing: ResponseTiming, context: PluginResponseContext) => {
      if (!responseProtocol) return;
      for (const block of renderResponseBlocks(responseProtocol, context, timing)) {
        responseBlocks.set(block.id, block);
        sendEvent('agent:response_block', { block });
      }
    };
    const presentGenerationCall = (route?: WorkflowRoute, requestedWorkflowId?: string) => {
      const generation = pendingGeneration;
      if (!generation) return;
      const finalWorkflowId = route?.finalWorkflowId || requestedWorkflowId;
      const selectedSpec = finalWorkflowId ? workflowSpecs.find(spec => spec.id === finalWorkflowId) : undefined;
      responsePolicy = { ...DEFAULT_PLUGIN_RESPONSE_POLICY };
      responsePolicyActive = true;
      responseProtocol = selectedSpec ? structuredGenerationResponseProtocol() : null;
      responseSpec = selectedSpec;
      responseArgs = generation.tool.args;
      responseRoute = route;
      activityRegistry.setSessionResponsePolicy(sid, responsePolicy);
      sendEvent('agent:response_policy', { policy: responsePolicy });
      if (responseProtocol) {
        sendEvent('agent:response_protocol', { active: true });
      }
      emitThinkingBlock();
      const args = filterPluginGenerationArgs(generation.tool.args, responsePolicy);
      generation.record.args = args;
      sessionTrace = applyTraceEvent(sessionTrace, {
        type: 'tool:call',
        callId: generation.tool.id,
        name: generation.tool.name,
        args,
      });
      sendEvent('tool:call', {
        callId: generation.tool.id,
        name: generation.tool.name,
        args,
      });
      const rawFormPrompt = generation.tool.args.formValues && typeof generation.tool.args.formValues === 'object'
        ? (generation.tool.args.formValues as Record<string, unknown>).prompt
        : undefined;
      const prompt = typeof generation.tool.args.prompt === 'string' && generation.tool.args.prompt.trim()
        ? generation.tool.args.prompt.trim()
        : typeof rawFormPrompt === 'string'
          ? rawFormPrompt.trim()
          : '';
      if (prompt && pluginResponseAllows(responsePolicy, 'prompt')) {
        if (!generationPrompts.includes(prompt)) generationPrompts.push(prompt);
        sendEvent('agent:prompt', { prompt });
      }
      if (route && pluginResponseAllows(responsePolicy, 'route') && !fullRoutes.some(item => item.taskId === route.taskId)) {
        fullRoutes.push(route);
        sendEvent('agent:route', { route });
      }
      if (responseProtocol && selectedSpec) {
        emitResponseBlocks('submit', contextFor(selectedSpec, generation.tool.args, route, undefined, 'submitted'));
      }
      pendingGeneration = null;
    };
    unsubscribeResponse = activityRegistry.subscribeSession(sid, ({ event }) => {
      if (!responseConnected || responseEnded) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    });
    publishEvent('agent:started', { sessionId: sid });

    const cleanupAndEnd = () => {
      if (runFinalized || !agentDone || (!agentController.signal.aborted && activeTaskCount > 0)) return;
      runFinalized = true;
      const canceled = agentController.signal.aborted;
      sessionTrace = applyTraceEvent(sessionTrace, { type: 'agent:end', canceled });
      const failedTaskErrors = [...sessionTasks.values()]
        .filter(task => task.status === 'failed')
        .map(task => `${task.workflowId} 生成失败：${task.error || '未知错误'}`);
      const stages = agentError
        ? [{ type: 'error' as const, logs: [agentError] }]
        : canceled ? [{ type: 'error', logs: ['对话已终止'] }]
          : failedTaskErrors.length > 0 ? [{ type: 'error' as const, logs: failedTaskErrors }]
            : undefined;
      const finalAssistant: StoredMessage = {
        role: 'assistant',
        content: fullText || (canceled ? '对话已终止。' : ''),
        thinking: fullThinking || undefined,
        toolCalls: fullToolCalls.length ? fullToolCalls : undefined,
        trace: sessionTrace.length ? compactTraceForStorage(sessionTrace) : undefined,
        tasks: sessionTasks.size ? [...sessionTasks.values()] : undefined,
        routes: fullRoutes.length ? fullRoutes : undefined,
        generationPrompts: generationPrompts.length ? generationPrompts : undefined,
        responseBlocks: responseBlocks.size
          ? [...responseBlocks.values()].sort((a, b) => responseBlockOrder(a) - responseBlockOrder(b))
          : undefined,
        responseProtocolActive: responseProtocol ? true : undefined,
        responsePolicy: responsePolicyActive ? responsePolicy : undefined,
        stages,
      };
      if (regenerateIndex !== undefined) {
        appendAssistantVersion(SESSIONS_FILE, sid, regenerateIndex, finalAssistant);
      } else {
        appendMessage(SESSIONS_FILE, sid, finalAssistant);
      }
      publishEvent('agent:end', { sessionId: sid, canceled });
      activityRegistry.finishSession(sid, canceled ? 'canceled' : 'completed');
      taskUnsubscribes.forEach(unsub => unsub());
      unsubscribeResponse();
      if (responseConnected && !responseEnded && !res.writableEnded) {
        responseEnded = true;
        res.end();
      }
    };

    res.on('close', () => {
      responseConnected = false;
      unsubscribeResponse();
    });

    const mcpUrl = `${mcpServer.getUrl() || `http://127.0.0.1:${PORT}/api/mcp`}?sessionId=${encodeURIComponent(sid)}`;
    const reqRatio = typeof req.body?.ratio === 'string' ? req.body.ratio.trim() : undefined;
    const reqSize =
      typeof req.body?.size === 'number' && Number.isFinite(req.body.size) && req.body.size > 0
        ? req.body.size
        : undefined;
    // 将用户 @ 提及的会话素材落地到本地 chat-media，把素材名与可引用文件名暴露给 Agent。
    const chatImages = await uploadChatMedia('image', req.body?.images);
    const chatVideos = await uploadChatMedia('video', req.body?.videos);
    const reqCanvasId = typeof req.body?.canvasId === 'string' && req.body.canvasId.trim()
      ? req.body.canvasId.trim()
      : undefined;
    const boundCanvasId = reqCanvasId ?? sessionAfterAppend?.canvasId;
    let canvasContext: string | undefined;
    let boundDoc: CanvasDocument | undefined;
    if (boundCanvasId) {
      try {
        boundDoc = canvasStore.get(boundCanvasId) ?? undefined;
        if (boundDoc) canvasContext = formatCanvasContextForAgent(boundDoc);
      } catch {
        /* ignore invalid canvas id */
      }
    }
    const reqWorkflowId = typeof req.body?.workflowId === 'string' && req.body.workflowId.trim()
      ? req.body.workflowId.trim()
      : undefined;
    const selectedSpec = reqWorkflowId ? workflowSpecs.find(s => s.id === reqWorkflowId) : undefined;
    const slotMappingLines = [...chatImages, ...chatVideos]
      .filter(item => item.slotId)
      .map(item => `- 槽位 ${item.slotId}${item.slotLabel ? `（${item.slotLabel}）` : ''}: ${item.filename}`);
    const modelContext = reqWorkflowId
      ? [
          '【用户指定生成模型】',
          selectedSpec
            ? `用户已在输入框中显式选择模型：workflowId = "${selectedSpec.id}"（名称：${selectedSpec.name}${selectedSpec.kind ? `，类型：${selectedSpec.kind}` : ''}）。`
            : `用户已在输入框中显式选择模型：workflowId = "${reqWorkflowId}"。`,
          ...(slotMappingLines.length > 0 ? ['用户已按槽位上传参考媒体：', ...slotMappingLines] : []),
          '本次直接生成（generation.submit）或创建对应类型画布生成节点（canvas.add_nodes）时，必须优先使用该 workflowId，并先调用 workflow.skill 获取完整参数与提示词规则；除非用户请求的模态与该模型完全不兼容（例如用纯生图模型生成视频），否则不得擅自替换为其他模型。',
        ].join('\n')
      : undefined;
    const imageAttachments: Array<{ path: string; label: string }> = [];
    const seenAttachmentPaths = new Set<string>();
    const addImageAttachment = (filePath: string | undefined, label: string) => {
      if (!filePath || imageAttachments.length >= 10) return;
      const resolved = path.resolve(filePath);
      if (seenAttachmentPaths.has(resolved) || !existsSync(resolved)) return;
      seenAttachmentPaths.add(resolved);
      imageAttachments.push({ path: resolved, label });
    };
    for (const item of chatImages) {
      addImageAttachment(item.path, `用户上传参考图 [${item.name}]`);
    }
    if (boundDoc) {
      const imageNodes = (boundDoc.nodes as AnyCanvasNode[]).filter(node => node.kind === 'image');
      const orderedNodes = [
        ...imageNodes.filter(node => node.selected === true),
        ...imageNodes.filter(node => node.selected !== true),
      ];
      for (const node of orderedNodes) {
        addImageAttachment(resolveCanvasMediaFilePath(node), `画布图片节点「${node.title || node.id}」`);
      }
    }
    const attachmentContext = imageAttachments.length > 0
      ? [
          '【已附带的视觉图片】',
          '以下图片已作为真实图像附件随本消息一并传入（按顺序对应），你可以直接查看画面内容、比较差异并基于实际画面回答；不要声称自己没有视觉能力或只能读取画布状态：',
          ...imageAttachments.map((item, index) => `${index + 1}. ${item.label}`),
        ].join('\n')
      : undefined;
    const agentContext = [modelContext, canvasContext, attachmentContext].filter(Boolean).join('\n\n') || undefined;
    const agentInput = buildAgentInput({
      message: message.trim(),
      images: chatImages.length > 0 ? chatImages : undefined,
      videos: chatVideos.length > 0 ? chatVideos : undefined,
      context: agentContext,
    });
    const promptStore = readPromptStore(PROMPTS_FILE);
    const agentSystemPrompt = resolveAgentSystemPrompt(
      promptStore.systemPrompt,
      promptStore.jailbreakPrompts.map(item => item.content),
    );

    try {
      await runAgentStream(agentInput, {
        // 删除过消息的会话不再复用旧 Pi session；否则旧消息虽从 JSON 删除，仍会被 Pi 恢复。
        sessionId: contextVersion > 0 ? undefined : sid,
        contextHistory,
        rebuildContext: contextVersion > 0,
        signal: agentController.signal,
        mcpServerUrl: mcpUrl,
        imageFiles: imageAttachments.length > 0 ? imageAttachments.map(item => item.path) : undefined,
        seedHistory: fabricatedHistory.length > 0 ? fabricatedHistory : undefined,
        systemPrompt: agentSystemPrompt,
        model: typeof req.body?.agentModel === 'string' && req.body.agentModel.trim()
          ? req.body.agentModel.trim()
          : readSettings(SETTINGS_FILE).agent.model || undefined,
        thinking: typeof req.body?.thinking === 'string' && req.body.thinking.trim()
          ? req.body.thinking
          : readSettings(SETTINGS_FILE).agent.thinking,
        onEvent: (evt: AgentStreamEvent) => {
          if (evt.type === 'status') {
            sendEvent('agent:status', { status: evt.status });
          } else if (evt.type === 'thinking') {
            const delta = evt.delta || '';
            if (delta) {
              fullThinking += delta;
              if (responseProtocol) {
                if (responseProtocol.thinking.enabled) {
                  sessionTrace = applyTraceEvent(sessionTrace, { type: 'agent:thinking', delta });
                  emitThinkingBlock();
                  sendEvent('agent:thinking', { delta });
                }
              } else if (pluginResponseAllows(responsePolicy, 'thinking')) {
                sessionTrace = applyTraceEvent(sessionTrace, { type: 'agent:thinking', delta });
                sendEvent('agent:thinking', { delta });
              }
            }
          } else if (evt.type === 'text') {
            const delta = evt.delta || '';
            fullText += delta;
            if (delta) {
              sessionTrace = applyTraceEvent(sessionTrace, { type: 'agent:text', delta });
            }
            sendEvent('agent:text', { delta: evt.delta });
          } else if (evt.type === 'tool_call') {
            const tool = evt.tool;
            if (!tool) return;
            const callFingerprint = toolCallFingerprint(tool);
            if (seenToolCalls.has(callFingerprint)) return;
            seenToolCalls.add(callFingerprint);
            const record: Record<string, unknown> = {
              callId: tool.id,
              name: tool.name,
              args: { ...tool.args },
            };
            fullToolCalls.push(record);
            const isGenerationSubmit = tool.name === 'generation.submit' || tool.name.endsWith('.generation.submit');
            if (isGenerationSubmit) {
              pendingGeneration = { tool, record };
              responsePolicy = { ...DEFAULT_PLUGIN_RESPONSE_POLICY };
              responsePolicyActive = true;
              activityRegistry.setSessionResponsePolicy(sid, responsePolicy);
            } else {
              sessionTrace = applyTraceEvent(sessionTrace, {
                type: 'tool:call',
                callId: tool.id,
                name: tool.name,
                args: tool.args,
              });
              sendEvent('tool:call', {
                callId: tool.id,
                name: tool.name,
                args: tool.args,
              });
            }
          } else if (evt.type === 'tool_result') {
            const toolCall = fullToolCalls.find(call => call.callId === evt.result?.id);
            if (toolCall) toolCall.result = evt.result?.content;
            // 如果提交了任务，自动订阅 TaskQueue 并转发进度
            let taskId: string | undefined;
            let resolvedRoute: WorkflowRoute | undefined;
            const resObj = evt.result?.content as any;
            if (resObj && typeof resObj === 'object') {
              taskId = resObj.taskId;
              // 处理 MCP 标准 CallToolResult 格式: { content: [{ type: 'text', text: '{...}' }] }
              const route = resObj.route as WorkflowRoute | undefined;
              if (route && typeof route.finalWorkflowId === 'string') resolvedRoute = route;
              if (!taskId && Array.isArray(resObj.content)) {
                for (const c of resObj.content) {
                  if (c?.type === 'text' && typeof c.text === 'string') {
                    try {
                      const parsed = JSON.parse(c.text);
                      if (parsed?.route && typeof parsed.route.finalWorkflowId === 'string') {
                        resolvedRoute = parsed.route as WorkflowRoute;
                      }
                      if (parsed?.taskId) {
                        taskId = parsed.taskId;
                        break;
                      }
                    } catch {
                      // ignore json parse error
                    }
                  }
                }
              }
            } else if (typeof resObj === 'string') {
              try {
                const parsed = JSON.parse(resObj);
                if (parsed?.route && typeof parsed.route.finalWorkflowId === 'string') {
                  resolvedRoute = parsed.route as WorkflowRoute;
                }
                if (parsed?.taskId) taskId = parsed.taskId;
              } catch {
                // ignore
              }
            }

            const generationRequestedId = pendingGeneration?.tool.args.workflowId;
            presentGenerationCall(resolvedRoute, typeof generationRequestedId === 'string' ? generationRequestedId : undefined);
            sessionTrace = applyTraceEvent(sessionTrace, {
              type: 'tool:result',
              callId: evt.result?.id,
              name: evt.result?.name,
              result: evt.result?.content,
            });
            sendEvent('tool:result', {
              callId: evt.result?.id,
              name: evt.result?.name,
              result: evt.result?.content,
            });

            if (taskId && typeof taskId === 'string') {
              const task = taskQueue.getTask(taskId);
              if (task) {
                taskQueue.bindSession(task.id, sid);
                // 注入本次对话的生成比例/尺寸偏好，执行时换算为分辨率
                if (reqRatio !== undefined || reqSize !== undefined) {
                  taskQueue.setGenPrefs(task.id, reqRatio, reqSize);
                }
                activityRegistry.attachTask(sid, task.id);
                const responseTask = taskForResponse(task, responsePolicy);
                sessionTasks.set(task.id, responseTask);
                activeTaskCount++;
                sendEvent('task:queued', { taskId: task.id, position: 1, task: responseTask });

                const unsub = taskQueue.subscribeTask(task.id, (tEvt, updatedTask) => {
                  if (tEvt === 'updated') {
                    const activeStage =
                      updatedTask.stages.find((s) => s.status === 'active') ||
                      updatedTask.stages[updatedTask.stages.length - 1];
                    const responseTask = taskForResponse(updatedTask, responsePolicy);
                    sessionTasks.set(updatedTask.id, responseTask);
                    sendEvent('task:progress', {
                      taskId: updatedTask.id,
                      stage: activeStage?.name || 'Processing',
                      step: activeStage?.step ?? 0,
                      total: activeStage?.totalSteps ?? 0,
                      percent: activeStage?.progress ?? 0,
                      task: responseTask,
                    });
                  } else if (tEvt === 'completed') {
                    const responseTask = taskForResponse(updatedTask, responsePolicy);
                    sessionTasks.set(updatedTask.id, responseTask);
                    activeTaskCount--;
                    if (responseProtocol && responseSpec && responseArgs) {
                      emitResponseBlocks('complete', contextFor(responseSpec, responseArgs, responseRoute, updatedTask, 'completed'));
                    }
                    if (updatedTask.outputs) {
                      for (const out of updatedTask.outputs) {
                        sendEvent('task:artifact', {
                          taskId: updatedTask.id,
                          kind: out.kind,
                          url: out.url,
                          filename: out.filename,
                          label: out.label,
                          text: out.text,
                          value: out.value,
                        });
                      }
                    }
                    sendEvent('task:completed', { taskId: updatedTask.id, task: responseTask });
                    cleanupAndEnd();
                  } else if (tEvt === 'failed' || tEvt === 'canceled') {
                    const responseTask = taskForResponse(updatedTask, responsePolicy);
                    sessionTasks.set(updatedTask.id, responseTask);
                    activeTaskCount--;
                    if (responseProtocol && responseSpec && responseArgs) {
                      emitResponseBlocks('complete', contextFor(responseSpec, responseArgs, responseRoute, updatedTask, tEvt === 'failed' ? 'failed' : 'canceled'));
                    }
                    sendEvent(tEvt === 'failed' ? 'task:failed' : 'task:canceled', {
                      taskId: updatedTask.id,
                      error: updatedTask.error,
                      task: responseTask,
                    });
                    cleanupAndEnd();
                  }
                });
                taskUnsubscribes.push(unsub);
              }
            }

          } else if (evt.type === 'error') {
            const message = evt.error || 'Agent 流错误';
            agentError = message;
            sendEvent('agent:error', { error: message });
            errorLogStore.record({
              source: 'agent',
              code: 'AGENT_STREAM_ERROR',
              sessionId: sid,
              message,
              details: { phase: 'runAgentStream' },
            });
          }
        },
      });
    } catch (err: any) {
      if (!agentController.signal.aborted) {
        const message = err?.message || String(err);
        agentError = message;
        sendEvent('agent:error', { error: message });
        errorLogStore.record({
          source: 'agent',
          code: 'AGENT_STREAM_EXCEPTION',
          sessionId: sid,
          message,
        });
      }
    } finally {
      const pending = pendingGeneration as { tool: NonNullable<AgentStreamEvent['tool']> } | null;
      const pendingWorkflowId = pending?.tool.args.workflowId;
      presentGenerationCall(undefined, typeof pendingWorkflowId === 'string' ? pendingWorkflowId : undefined);
      emitThinkingBlock();
      agentDone = true;
      // Agent 正文回复已结束。生成任务可能仍在进行，SSE 流保持打开以推送任务进度；
      // 前端据此停止对话气泡内的打字光标（agent:end 要等所有任务完成才发出，太晚）。
      if (responseProtocol && responseSpec && responseArgs) {
        emitResponseBlocks('always', contextFor(responseSpec, responseArgs, responseRoute, undefined, 'submitted'));
      }
      sessionTrace = applyTraceEvent(sessionTrace, { type: 'agent:reply_done' });
      sendEvent('agent:reply_done', { sessionId: sid });
      cleanupAndEnd();
    }
    return;
  }

  // 2. 非流式 fallback（调用现有 generateReply）
  const reply = await generateReply(message.trim(), {
    workflowId: typeof req.body?.workflowId === 'string' ? req.body.workflowId : undefined,
    params: req.body?.params && typeof req.body.params === 'object' ? req.body.params : undefined,
    images: Array.isArray(req.body?.images) ? req.body.images : undefined,
    videos: Array.isArray(req.body?.videos) ? req.body.videos : undefined,
    sessionId: sid,
    ratio: typeof req.body?.ratio === 'string' ? req.body.ratio.trim() : undefined,
    size:
      typeof req.body?.size === 'number' && Number.isFinite(req.body.size) && req.body.size > 0
        ? req.body.size
        : undefined,
  });

  // 3. 助手消息落库（首条消息时自动命名已在上面触发）
  if (regenerateIndex !== undefined) {
    appendAssistantVersion(SESSIONS_FILE, sid, regenerateIndex, {
      role: 'assistant',
      content: reply.reply ?? '',
      stages: reply.stages,
      jobId: reply.jobId,
    });
  } else {
    appendMessage(SESSIONS_FILE, sid, {
      role: 'assistant',
      content: reply.reply ?? '',
      stages: reply.stages,
      jobId: reply.jobId,
    });
  }

  res.json({ ...reply, sessionId: sid });
});

/**
 * 用 LLM 为会话生成标题并落库（fire-and-forget）。
 * - 仅在会话标题仍是首条消息的截断值时重命名，避免覆盖用户手动修改；
 * - 成功后通过活动事件实时推送给前端侧边栏。
 */
async function autoTitleSession(sid: string, firstMessage: string, initialTitle: string): Promise<void> {
  const agent = readSettings(SETTINGS_FILE).agent;
  const title = await generateConversationTitle(firstMessage, {
    model: agent.model || undefined,
    thinking: agent.thinking === 'off' ? 'off' : 'minimal',
    timeoutMs: 12_000,
  }).catch(() => null);
  if (!title) return;
  const current = sessionList(SESSIONS_FILE).sessions.find(s => s.id === sid);
  if (!current || current.title !== initialTitle) return; // 用户可能已手动重命名
  renameSession(SESSIONS_FILE, sid, title);
  // 双通道通知：聊天 SSE（会话仍在流中时实时更新）+ 全局活动流（流结束后也能收到）
  activityRegistry.publishSessionEvent(sid, { type: 'session:renamed', sessionId: sid, title });
  activityRegistry.notifySessionRenamed(sid, title);
}

// 兼容旧 mock（保留，前端不再使用）
app.post('/api/chat/mock', (req, res) => {
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  res.json(mockReply(message));
});

app.get('/api/health', (_req, res) => {
  const cfg = effectiveGatewayConfig();
  res.json({ ok: true, name: 'minidream', version: '2.0.0', gateway: cfg.baseUrl });
});

// 启动后主动恢复上次遗留的网关任务，并同步可能停在生成中的画布节点。
try {
  taskQueue.recoverPersistedTasks();
  reconcilePersistedCanvases();
} catch (error) {
  console.error('[task-recovery] 启动恢复任务失败:', error);
}

app.listen(PORT, () => {
  console.log(`[server] Minidream v2 API listening on http://127.0.0.1:${PORT}`);
  const cfg = effectiveGatewayConfig();
  console.log(`[server] comfy-gateway: ${cfg.baseUrl}（${cfg.apiKey ? '已配置 API Key' : '未配置 API Key'}）`);
  refreshWorkflows()
    .then(models => console.log(`[server] 已加载 ${models.length} 个模型：${models.map(m => m.id).join(', ')}`))
    .catch(error => console.warn(`[server] 加载模型列表失败：${(error as Error).message}`));
});
