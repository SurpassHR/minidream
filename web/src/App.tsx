import Button from './components/Button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from './i18n';
import {
  bindSessionCanvas,
  fetchGenerateData,
  sendChatStream,
  fetchWorkflows,
  fetchComfyStatus,
  cancelJob,
  cancelTask,
  fetchActivity,
  openActivityEvents,
  openSessionEvents,
  cancelSession,
  openJobEvents,
  createSession,
  deleteCanvas as apiDeleteCanvas,
  deleteSession as apiDeleteSession,
  deleteSessions as apiDeleteSessions,
  fetchCanvases,
  fetchAppSettings,
  forkSession,
  openAllCanvasEvents,
  renameCanvas as apiRenameCanvas,
  revertSession,
  saveCanvas,
  fetchSessions,
  fetchSessionMessages,
  renameSession as apiRenameSession,
  selectSession as apiSelectSession,
  setMessageVersion,
  updateCanvasWorkflow,
  updateLastMessage,
  type CanvasSummary,
  type ChatMessage,
  type ChatStage,
  type ComfyStatus,
  type GenerateData,
  type JobEvent,
  type ShortVideoStage,
  type WorkflowSpec,
  type ActionCardData,
  type TaskItem,
  type ToolCallData,
  type ActivitySnapshot,
  type ActivityStreamEvent,
  type StreamChatEvent,
  type ResponseBlock,
} from './api';
import AppSidebar, { type Conversation } from './components/AppSidebar';
import BrandMark from './components/BrandMark';
import { IconAppWindow, IconPanelLeft, IconPanelRight, IconSparkles } from './components/Icons';
import SettingsModal from './components/SettingsModal';
import Composer, { type ComposerHandle, type ComposerSubmitOpts } from './components/Composer';
import ChatView from './components/ChatView';
import DraftsView from './components/DraftsView';
import AssetsView from './components/AssetsView';
import CanvasWorkspace from './components/canvas/CanvasWorkspace';
import GenerateSplitPanel, { type GenerateSplitTab } from './components/GenerateSplitPanel';
import {
  extractSessionAssets,
  findMentionedSessionAssets,
  insertAssetMention,
  nextSessionAssetName,
  type SessionAsset,
} from './sessionAssets';
import { applyTraceEvent } from './agentTrace';
import { applyUiScale, getUiScaleFactor } from './uiScale';
import { applyShortcutBindings, matchesShortcut } from './shortcuts';
import './App.css';

const SPLIT_RATIO_KEY = 'minidream.splitRatio';
const LEGACY_WORKFLOW_RATIO_KEY = 'minidream.workflowRatio';
const LEGACY_ASSETS_RATIO_KEY = 'minidream.assetsRatio';
const NAV_STORAGE_KEY = 'minidream.activeNav';
const NAV_IDS = new Set(['inspiration', 'generate', 'drafts', 'assets', 'canvas']);
const DEFAULT_CANVAS_ID = 'default';
const ACTIVE_CANVAS_STORAGE_KEY = 'minidream.activeCanvasId';
const OPEN_CANVAS_TABS_KEY = 'minidream.openCanvasTabs';
const VALID_CANVAS_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SIDEBAR_WIDTH_KEY = 'minidream.sidebarWidth';
const DEFAULT_SIDEBAR_WIDTH = 256;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 520;

function clampSidebarWidth(value: number): number {
  const scale = getUiScaleFactor() || 1;
  const layoutWidth = (typeof window !== 'undefined' ? window.innerWidth : 1440) / scale;
  const maxForViewport = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.floor(layoutWidth * 0.45)));
  const rounded = Math.round(Number.isFinite(value) ? value : DEFAULT_SIDEBAR_WIDTH);
  return Math.min(maxForViewport, Math.max(MIN_SIDEBAR_WIDTH, rounded));
}

function readStoredSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null) return DEFAULT_SIDEBAR_WIDTH;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? clampSidebarWidth(value) : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

function readStoredCanvasId(): string {
  try {
    const saved = localStorage.getItem(ACTIVE_CANVAS_STORAGE_KEY);
    if (saved && VALID_CANVAS_ID_RE.test(saved)) return saved;
  } catch {
    /* ignore unavailable storage */
  }
  return DEFAULT_CANVAS_ID;
}

function readStoredOpenCanvasTabs(activeId: string): string[] {
  try {
    const raw = localStorage.getItem(OPEN_CANVAS_TABS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const seen = new Set<string>();
        const list: string[] = [];
        for (const item of parsed) {
          if (typeof item === 'string' && VALID_CANVAS_ID_RE.test(item) && !seen.has(item)) {
            seen.add(item);
            list.push(item);
          }
        }
        if (!seen.has(activeId)) list.push(activeId);
        if (list.length > 0) return list;
      }
    }
  } catch {
    /* ignore unavailable storage */
  }
  return [activeId];
}

function upsertCanvasSummary(list: CanvasSummary[], summary: CanvasSummary): CanvasSummary[] {
  const next = list.filter(item => item.id !== summary.id);
  next.push(summary);
  return next.sort((a, b) => b.updatedAt - a.updatedAt);
}
const DEFAULT_SPLIT_RATIO = 0.5;
const MIN_ASSETS_RATIO = 0.28;
const MAX_ASSETS_RATIO = 0.75;

function readStoredRatio(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const saved = Number(raw);
    if (Number.isFinite(saved) && saved >= MIN_ASSETS_RATIO && saved <= MAX_ASSETS_RATIO) return saved;
  } catch {
    /* ignore unavailable storage */
  }
  return fallback;
}

function readSplitRatio(): number {
  // 统一分栏宽度；首次升级时兼容旧的按标签分别保存的比例
  const unified = localStorage.getItem(SPLIT_RATIO_KEY);
  if (unified !== null) return readStoredRatio(SPLIT_RATIO_KEY, DEFAULT_SPLIT_RATIO);
  return readStoredRatio(
    LEGACY_WORKFLOW_RATIO_KEY,
    readStoredRatio(LEGACY_ASSETS_RATIO_KEY, DEFAULT_SPLIT_RATIO),
  );
}

function clampAssetsRatio(ratio: number, areaWidth: number): number {
  if (!areaWidth) return Math.min(MAX_ASSETS_RATIO, Math.max(MIN_ASSETS_RATIO, ratio));
  const min = Math.max(MIN_ASSETS_RATIO, 280 / areaWidth);
  const max = Math.min(MAX_ASSETS_RATIO, Math.max(min, 1 - 360 / areaWidth));
  return Math.min(max, Math.max(min, ratio));
}

function mergeActivityEvent(snapshot: ActivitySnapshot, event: ActivityStreamEvent): ActivitySnapshot {
  if (event.type === 'snapshot') return event.snapshot;
  if (
    event.type === 'session:started' ||
    event.type === 'session:updated' ||
    event.type === 'session:canceled' ||
    event.type === 'session:finished'
  ) {
    const sessions = snapshot.sessions.filter(item => item.sessionId !== event.session.sessionId);
    return {
      ...snapshot,
      sessions: [...sessions, event.session],
    };
  }
  if (event.type !== 'task:updated') return snapshot;
  const task = event.task;
  const tasks = snapshot.tasks.filter(item => item.id !== task.id);
  tasks.push(task);
  tasks.sort((a, b) => b.updatedAt - a.updatedAt);
  return { ...snapshot, tasks: tasks.slice(0, 50) };
}

/** 把 SSE 事件合并进消息 stages */
function mergeJobEvent(msg: ChatMessage, evt: JobEvent): ChatMessage {
  const stages = msg.stages ? [...msg.stages] : [];
  const taskIndex = () => stages.findIndex(s => s.type === 'task');
  const cloneTask = () => {
    const i = taskIndex();
    if (i < 0) {
      const t: ChatStage = { type: 'task', progress: { completed: 0, total: 1 } };
      stages.push(t);
      return { t, i: stages.length - 1 };
    }
    return { t: { ...stages[i]! }, i };
  };

  switch (evt.type) {
    case 'progress': {
      const { t, i } = cloneTask();
      t.progress = { completed: evt.completed, total: evt.total };
      stages[i] = t;
      break;
    }
    case 'queue': {
      const { t, i } = cloneTask();
      t.queued = evt.pending > 0;
      t.queueLabel = evt.pending > 0 ? i18n.t('app.queuedCount', { count: evt.pending }) : undefined;
      stages[i] = t;
      break;
    }
    case 'done': {
      const count = evt.outputs?.length ?? 0;
      const done: ChatStage = {
        type: 'done',
        logs: [count > 0 ? i18n.t('app.doneLog', { count }) : i18n.t('app.doneDone')],
        outputs: evt.outputs ?? [],
        suggestion: i18n.t('app.doneSuggestion'),
      };
      return { ...msg, stages: [...stages.filter(s => s.type !== 'task'), done] };
    }
    case 'cancelled': {
      const { t, i } = cloneTask();
      t.cancelled = true;
      stages[i] = t;
      break;
    }
    case 'error': {
      return { ...msg, stages: [...stages, { type: 'error', logs: [evt.message] }] };
    }
    default:
      break;
  }
  return { ...msg, stages };
}

function snapshotAssistantMessage(message: ChatMessage): ChatMessage {
  const { versions: _versions, versionIndex: _versionIndex, ...snapshot } = message;
  return snapshot;
}

function newAssistantMessage(): ChatMessage {
  return {
    role: 'assistant',
    content: '',
    thinking: '',
    toolCalls: [],
    trace: [],
    tasks: [],
    actionCards: [],
    routes: [],
    generationPrompts: [],
    responseBlocks: [],
    responseProtocolActive: false,
    responsePolicy: undefined,
    stages: [],
  };
}

function responseBlockOrder(block: ResponseBlock): number {
  if (typeof block.order === 'number') return block.order;
  return block.type === 'thinking' || block.id === '__thinking__' ? -1 : Number.MAX_SAFE_INTEGER;
}

function mergeStreamEvent(
  messages: ChatMessage[],
  event: StreamChatEvent,
  addEmptyResponseError = false,
): ChatMessage[] {
  let lastIdx = messages.length - 1;
  let next = messages;
  if (lastIdx < 0 || messages[lastIdx]?.role !== 'assistant') {
    next = [...messages, newAssistantMessage()];
    lastIdx = next.length - 1;
  }

  const target = next[lastIdx];
  if (!target || target.role !== 'assistant') return next;
  const current: ChatMessage = {
    role: 'assistant',
    content: target.content || '',
    thinking: target.thinking,
    thinkingDurationMs: target.thinkingDurationMs,
    toolCalls: target.toolCalls ? [...target.toolCalls] : [],
    trace: target.trace ? [...target.trace] : [],
    tasks: target.tasks ? [...target.tasks] : [],
    actionCards: target.actionCards ? [...target.actionCards] : [],
    routes: target.routes ? [...target.routes] : [],
    generationPrompts: target.generationPrompts ? [...target.generationPrompts] : [],
    responseBlocks: target.responseBlocks ? [...target.responseBlocks] : [],
    responseProtocolActive: target.responseProtocolActive,
    responsePolicy: target.responsePolicy,
    stages: target.stages ? [...target.stages] : [],
    jobId: target.jobId,
    taskId: target.taskId,
    versions: target.versions,
    versionIndex: target.versionIndex,
  };

  if (event.type === 'agent:thinking') {
    current.status = undefined;
    current.thinking = (current.thinking || '') + event.delta;
    current.trace = applyTraceEvent(current.trace || [], event);
  } else if (event.type === 'agent:response_policy') {
    current.status = undefined;
    current.responsePolicy = event.policy;
  } else if (event.type === 'agent:response_protocol') {
    current.status = undefined;
    current.responseProtocolActive = event.active;
  } else if (event.type === 'agent:text') {
    current.status = undefined;
    current.content = (current.content || '') + event.delta;
    current.trace = applyTraceEvent(current.trace || [], event);
  } else if (event.type === 'agent:prompt') {
    current.status = undefined;
    current.generationPrompts = [...(current.generationPrompts || []), event.prompt];
  } else if (event.type === 'agent:response_block') {
    current.status = undefined;
    const blocks = [...(current.responseBlocks || [])];
    const index = blocks.findIndex(block => block.id === event.block.id);
    if (index >= 0) blocks[index] = event.block;
    else blocks.push(event.block);
    blocks.sort((a, b) => responseBlockOrder(a) - responseBlockOrder(b));
    current.responseBlocks = blocks;
  } else if (event.type === 'agent:route') {
    current.status = undefined;
    const routes = [...(current.routes || [])];
    if (!routes.some(route => route.taskId && event.route.taskId ? route.taskId === event.route.taskId : route.finalWorkflowId === event.route.finalWorkflowId && route.requestedWorkflowId === event.route.requestedWorkflowId)) {
      routes.push(event.route);
    }
    current.routes = routes;
  } else if (event.type === 'agent:action_card') {
    current.status = undefined;
    current.actionCards = [...(current.actionCards || []), event.card];
  } else if (event.type === 'tool:call') {
    current.status = undefined;
    current.toolCalls = [...(current.toolCalls || []), {
      callId: event.callId,
      name: event.name,
      args: event.args,
    }];
    current.trace = applyTraceEvent(current.trace || [], event);
    const isGenerationSubmit = event.name === 'generation.submit' || event.name.endsWith('.generation.submit');
    const prompt = typeof event.args?.prompt === 'string' ? event.args.prompt.trim() : '';
    if (isGenerationSubmit && prompt && !(current.generationPrompts || []).some(item => item === prompt)) {
      current.generationPrompts = [...(current.generationPrompts || []), prompt];
    }
  } else if (event.type === 'tool:result') {
    current.status = undefined;
    current.toolCalls = (current.toolCalls || []).map(tool =>
      tool.callId === event.callId ? { ...tool, result: event.result } : tool,
    );
    current.trace = applyTraceEvent(current.trace || [], event);
  } else if (event.type === 'agent:reply_done') {
    current.trace = applyTraceEvent(current.trace || [], event);
  } else if (
    event.type === 'task:queued' ||
    event.type === 'task:progress' ||
    event.type === 'task:completed' ||
    event.type === 'task:failed' ||
    event.type === 'task:canceled'
  ) {
    current.status = undefined;
    if (event.task) {
      const tasks = [...(current.tasks || [])];
      const taskIndex = tasks.findIndex(task => task.id === event.task!.id);
      if (taskIndex >= 0) tasks[taskIndex] = event.task;
      else tasks.push(event.task);
      current.tasks = tasks;
    }
  } else if (event.type === 'task:artifact') {
    current.status = undefined;
    current.tasks = (current.tasks || []).map(task => {
      if (task.id !== event.taskId) return task;
      const outputs = [...(task.outputs || [])];
      if (!outputs.some(output => output.url === event.url)) {
        outputs.push({ kind: event.kind, url: event.url, filename: event.filename || 'output', label: event.label, text: event.text, value: event.value });
      }
      return { ...task, outputs };
    });
  } else if (event.type === 'agent:error') {
    current.status = undefined;
    current.stages = [...(current.stages || []), { type: 'error', logs: [event.error] }];
  } else if (event.type === 'agent:end') {
    current.trace = applyTraceEvent(current.trace || [], event);
    if (!event.canceled && addEmptyResponseError && !current.content && !current.thinking) {
      current.stages = [
        ...(current.stages || []),
        { type: 'error', logs: [i18n.t('app.streamEndNoOutput')] },
      ];
    }
  }

  return next.map((message, index) => index === lastIdx ? current : message);
}

export default function App() {
  const { t } = useTranslation();
  const [data, setData] = useState<GenerateData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState(() => {
    try {
      const saved = localStorage.getItem(NAV_STORAGE_KEY);
      return saved && NAV_IDS.has(saved) ? saved : 'generate';
    } catch {
      return 'generate';
    }
  });
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [messageActionPending, setMessageActionPending] = useState(false);
  /** Agent 正文回复是否已结束：回复完成后即使生成任务仍在进行，也不再显示打字光标 */
  const [agentReplyDone, setAgentReplyDone] = useState(false);
  const [activity, setActivity] = useState<ActivitySnapshot>({ sessions: [], tasks: [] });
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConv, setActiveConv] = useState<string | null>(null);
  const [loadedConv, setLoadedConv] = useState<string | null>(null);
  const [canvasList, setCanvasList] = useState<CanvasSummary[]>([]);
  const [activeCanvasId, setActiveCanvasId] = useState<string>(readStoredCanvasId);
  const [openCanvasTabIds, setOpenCanvasTabIds] = useState<string[]>(() =>
    readStoredOpenCanvasTabs(readStoredCanvasId()),
  );
  const [defaultCanvasTitle, setDefaultCanvasTitle] = useState<string>('');
  const [workflows, setWorkflows] = useState<WorkflowSpec[]>([]);
  const [comfyStatus, setComfyStatus] = useState<ComfyStatus | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 900);
  const [sidebarWidth, setSidebarWidth] = useState(readStoredSidebarWidth);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const sidebarResizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      /* ignore unavailable storage */
    }
  }, [sidebarWidth]);

  useEffect(() => {
    const onResize = () => setSidebarWidth(width => clampSidebarWidth(width));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => () => {
    sidebarResizeCleanupRef.current?.();
  }, []);

  const handleSidebarResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (window.matchMedia('(max-width: 900px)').matches) return;
    event.preventDefault();
    event.stopPropagation();
    sidebarResizeCleanupRef.current?.();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const pointerId = event.pointerId;
    const resizerEl = event.currentTarget;
    try {
      resizerEl.setPointerCapture(pointerId);
    } catch {
      /* ignore unsupported capture */
    }
    setSidebarResizing(true);
    document.body.classList.add('is-resizing-sidebar');
    const onMove = (moveEvent: PointerEvent) => {
      const scale = getUiScaleFactor() || 1;
      const delta = (moveEvent.clientX - startX) / scale;
      setSidebarWidth(clampSidebarWidth(startWidth + delta));
    };
    const onUp = () => {
      setSidebarResizing(false);
      document.body.classList.remove('is-resizing-sidebar');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      try {
        if (resizerEl.hasPointerCapture(pointerId)) resizerEl.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      sidebarResizeCleanupRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    sidebarResizeCleanupRef.current = onUp;
  }, [sidebarWidth]);
  useEffect(() => {
    if (settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (matchesShortcut(event, 'sidebar.toggle')) {
        event.preventDefault();
        setSidebarOpen(open => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen]);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [splitTab, setSplitTab] = useState<GenerateSplitTab>('assets');
  const [splitRatio, setSplitRatio] = useState(readSplitRatio);
  const [assetsResizing, setAssetsResizing] = useState(false);
  const [pendingAssets, setPendingAssets] = useState<SessionAsset[]>([]);
  const sessionAssets = useMemo(() => [...extractSessionAssets(messages), ...pendingAssets], [messages, pendingAssets]);
  const boundCanvasId = useMemo(
    () => conversations.find(c => c.id === activeConv)?.canvasId ?? null,
    [conversations, activeConv],
  );
  const activeSplitRatio = splitRatio;
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('theme');
    const t: 'light' | 'dark' =
      saved === 'dark' || saved === 'light'
        ? saved
        : window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
    document.documentElement.dataset.theme = t;
    return t;
  });
  const chatRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const sessionEventUnsubscribeRef = useRef<(() => void) | null>(null);
  /** 当前展示的会话（ref 同步，供流式回调判断事件归属，避免闭包读到旧值） */
  const activeConvRef = useRef<string | null>(null);
  /** 当前进行中的流所属会话；用户切换会话后用于丢弃不属于当前视图的事件 */
  const streamSessionRef = useRef<string | null>(null);
  const assetsCountRef = useRef(0);
  const sheetAreaRef = useRef<HTMLDivElement>(null);
  const splitTabRef = useRef<GenerateSplitTab>(splitTab);
  splitTabRef.current = splitTab;
  const assetsRatioRef = useRef(splitRatio);
  const assetsResizeRef = useRef<{ left: number; width: number; pointerId: number } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)');
    const onChange = (event: MediaQueryListEvent) => setSidebarOpen(!event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    assetsRatioRef.current = splitRatio;
  }, [splitRatio]);

  useEffect(() => {
    const count = sessionAssets.length;
    if (count === 0) {
      if (!boundCanvasId && splitTabRef.current === 'assets') setAssetsOpen(false);
    } else if (assetsCountRef.current === 0 && window.innerWidth > 900 && !boundCanvasId) {
      setSplitTab('assets');
      setAssetsOpen(true);
    }
    assetsCountRef.current = count;
  }, [sessionAssets.length, boundCanvasId]);

  const applyAssetsRatio = (next: number) => {
    assetsRatioRef.current = next;
    setSplitRatio(next);
  };

  const persistAssetsRatio = () => {
    try {
      localStorage.setItem(SPLIT_RATIO_KEY, String(Number(assetsRatioRef.current.toFixed(4))));
    } catch {
      /* ignore unavailable storage */
    }
  };

  const handleAssetsResizeStart = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const area = sheetAreaRef.current;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    assetsResizeRef.current = { left: rect.left, width: rect.width, pointerId: event.pointerId };
    setAssetsResizing(true);
  };

  const handleAssetsResizeMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = assetsResizeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const raw = 1 - (event.clientX - state.left) / state.width;
    applyAssetsRatio(clampAssetsRatio(raw, state.width));
  };

  const handleAssetsResizeEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = assetsResizeRef.current;
    if (!state) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    assetsResizeRef.current = null;
    setAssetsResizing(false);
    persistAssetsRatio();
  };

  const handleAssetsResizeKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home') return;
    event.preventDefault();
    const width = sheetAreaRef.current?.getBoundingClientRect().width ?? 0;
    const next = event.key === 'Home'
      ? DEFAULT_SPLIT_RATIO
      : assetsRatioRef.current + (event.key === 'ArrowLeft' ? 0.02 : -0.02);
    applyAssetsRatio(clampAssetsRatio(next, width));
    persistAssetsRatio();
  };

  const resetAssetsRatio = () => {
    const width = sheetAreaRef.current?.getBoundingClientRect().width ?? 0;
    applyAssetsRatio(clampAssetsRatio(DEFAULT_SPLIT_RATIO, width));
    persistAssetsRatio();
  };

  const handleCanvasBound = useCallback(
    (event: { sessionId: string; canvasId: string; title: string; stage?: ShortVideoStage }) => {
      setConversations(prev =>
        prev.map(c => (c.id === event.sessionId ? { ...c, canvasId: event.canvasId } : c)),
      );
      setCanvasList(prev => {
        const existing = prev.find(item => item.id === event.canvasId);
        const now = Date.now();
        return upsertCanvasSummary(prev, {
          id: event.canvasId,
          title: event.title || existing?.title || event.canvasId,
          nodeCount: existing?.nodeCount ?? 0,
          ...(event.stage ? { workflowStage: event.stage } : existing?.workflowStage ? { workflowStage: existing.workflowStage } : {}),
          createdAt: existing?.createdAt ?? now,
          updatedAt: Math.max(existing?.updatedAt ?? 0, now),
        });
      });
      if (activeConvRef.current === event.sessionId) {
        setSplitTab(event.stage === 'assembly' ? 'assembly' : 'workflow');
        setAssetsOpen(true);
      }
    },
    [],
  );

  const refreshComfyStatus = useCallback(() => {
    fetchComfyStatus()
      .then(setComfyStatus)
      .catch(() => undefined);
  }, []);

  const refreshWorkflows = useCallback(() => {
    fetchWorkflows()
      .then(setWorkflows)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    fetchGenerateData()
      .then(setData)
      .catch(e => setError(String(e?.message ?? e)));
    refreshWorkflows();
    refreshComfyStatus();
    fetchAppSettings()
      .then(settings => {
        if (typeof settings.ui?.scale === 'number') {
          applyUiScale(settings.ui.scale);
        }
        if (settings.shortcuts?.bindings) {
          applyShortcutBindings(settings.shortcuts.bindings);
        }
      })
      .catch(() => undefined);
  }, [refreshComfyStatus, refreshWorkflows]);

  useEffect(() => {
    let alive = true;
    fetchActivity().then(snapshot => {
      if (alive) setActivity(snapshot);
    }).catch(() => undefined);
    const unsubscribe = openActivityEvents(event => {
      if (!alive) return;
      setActivity(previous => mergeActivityEvent(previous, event));
      if (event.type === 'session:renamed') {
        // 对话自动命名完成（可能发生在聊天流结束后），实时更新侧边栏标题
        setConversations(prev =>
          prev.map(c => (c.id === event.sessionId ? { ...c, title: event.title } : c)),
        );
      }
    });
    fetchSessions()
      .then(r => {
        if (!alive) return;
        setConversations(r.sessions);
        if (r.activeId) {
          setActiveConv(r.activeId);
          const activeMeta = r.sessions.find(s => s.id === r.activeId);
          if (activeMeta?.canvasId && window.innerWidth > 900) {
            setSplitTab('workflow');
            setAssetsOpen(true);
          }
          return fetchSessionMessages(r.activeId).then(msgs => {
            if (alive) {
              setMessages(msgs);
              setLoadedConv(r.activeId);
            }
          });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  // 同步当前展示会话到 ref（切换会话后，仍在运行的旧流靠它识别自己已被切走）
  useEffect(() => {
    activeConvRef.current = activeConv;
  }, [activeConv]);

  // 记住当前页面路由，刷新后停留在原页面
  useEffect(() => {
    try {
      localStorage.setItem(NAV_STORAGE_KEY, activeNav);
    } catch {
      /* ignore */
    }
  }, [activeNav]);

  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_CANVAS_STORAGE_KEY, activeCanvasId);
    } catch {
      /* ignore */
    }
  }, [activeCanvasId]);

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_CANVAS_TABS_KEY, JSON.stringify(openCanvasTabIds));
    } catch {
      /* ignore */
    }
  }, [openCanvasTabIds]);

  const removeCanvasesFromState = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const removed = new Set(ids);
    setCanvasList(prevList => {
      const nextList = prevList.filter(item => !removed.has(item.id));
      setOpenCanvasTabIds(prevTabs => {
        const nextTabs = prevTabs.filter(tabId => !removed.has(tabId));
        if (nextTabs.length > 0) {
          setActiveCanvasId(curr => (removed.has(curr) || !nextTabs.includes(curr) ? nextTabs[0]! : curr));
          return nextTabs;
        }
        const fallback = nextList[0]?.id ?? DEFAULT_CANVAS_ID;
        setActiveCanvasId(fallback);
        return [fallback];
      });
      return nextList;
    });
  }, []);

  // 拉取画布列表并订阅全局画布增删改 SSE 事件
  useEffect(() => {
    let alive = true;
    fetchCanvases()
      .then(res => {
        if (!alive) return;
        setCanvasList(res.canvases);
        if (res.canvases.length > 0) {
          const known = new Set(res.canvases.map(c => c.id));
          const storedActive = readStoredCanvasId();
          const storedTabs = readStoredOpenCanvasTabs(storedActive);
          const validTabs = storedTabs.filter(id => known.has(id));
          const nextTabs = validTabs.length > 0 ? validTabs : [res.canvases[0]!.id];
          const nextActive = nextTabs.includes(storedActive) ? storedActive : nextTabs[0]!;
          setOpenCanvasTabIds(nextTabs);
          setActiveCanvasId(nextActive);
        }
      })
      .catch(() => undefined);

    const unsubscribe = openAllCanvasEvents(event => {
      if (event.type === 'canvas:updated') {
        const doc = event.canvas;
        setCanvasList(prev =>
          upsertCanvasSummary(prev, {
            id: doc.id,
            title: doc.title,
            nodeCount: doc.nodes.length,
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
          }),
        );
      } else if (event.type === 'canvas:renamed') {
        if (event.id === DEFAULT_CANVAS_ID) setDefaultCanvasTitle(event.title);
        setCanvasList(prev =>
          prev
            .map(item =>
              item.id === event.id
                ? { ...item, title: event.title, updatedAt: event.updatedAt }
                : item,
            )
            .sort((a, b) => b.updatedAt - a.updatedAt),
        );
      } else if (event.type === 'canvas:deleted') {
        removeCanvasesFromState([event.id]);
      }
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, [removeCanvasesFromState]);

  // 刷新后重新订阅仍在运行的会话；后端会先回放断线期间的事件。
  useEffect(() => {
    if (!loadedConv) return;
    let disposed = false;
    let closeSubscription: () => void = () => undefined;
    fetchActivity()
      .then(snapshot => {
        if (
          disposed ||
          streamAbortRef.current ||
          !snapshot.sessions.some(session => session.sessionId === loadedConv && session.status === 'running')
        ) return;
        setSending(true);
        // 恢复进行中的会话时，Agent 正文大概率已输出完毕，直接停止打字光标
        setAgentReplyDone(true);
        closeSubscription = openSessionEvents(loadedConv, event => {
          if (event.type === 'agent:started' || event.type === 'agent:end') {
            if (event.sessionId) {
              activeConvRef.current = event.sessionId;
              setActiveConv(event.sessionId);
            }
          }
          if (event.type === 'agent:reply_done' || event.type === 'agent:end') {
            setAgentReplyDone(true);
          }
          if (event.type === 'agent:error' || event.type === 'agent:end') {
            setSending(false);
            setAgentReplyDone(true);
          }
          if (event.type === 'session:renamed') {
            setConversations(prev =>
              prev.map(c => (c.id === event.sessionId ? { ...c, title: event.title } : c)),
            );
          }
          if (event.type === 'session:canvas_bound') {
            handleCanvasBound(event);
          }
          setMessages(previous => mergeStreamEvent(previous, event, event.type === 'agent:end'));
          if (event.type === 'agent:end') {
            setSending(false);
            setMessages(latest => {
              const last = latest.at(-1);
              if (last?.role === 'assistant') void updateLastMessage(loadedConv!, last).catch(() => undefined);
              return latest;
            });
          }
        });
        sessionEventUnsubscribeRef.current = closeSubscription;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      closeSubscription();
      if (sessionEventUnsubscribeRef.current === closeSubscription) sessionEventUnsubscribeRef.current = null;
    };
  }, [loadedConv]);

  const handleSend = async (text?: string, opts?: ComposerSubmitOpts, replaceMessageIndex?: number, regenerateIndex?: number) => {
    const content = (text ?? input).trim();
    if (!content || sending) return;
    const isRegenerate = regenerateIndex !== undefined;
    const assets = opts?.assets?.length ? opts.assets : pendingAssets;
    const userMsg: ChatMessage = { role: 'user', content, assets: assets.length ? assets : undefined };
    if (isRegenerate) {
      // 同位置重新生成：原助手消息保留为旧版本，当前位置换成新的流式占位
      setMessages(prev => {
        const target = prev[regenerateIndex!];
        if (!target || target.role !== 'assistant') return prev;
        const baseVersions = target.versions?.length ? target.versions : [snapshotAssistantMessage(target)];
        const placeholder = newAssistantMessage();
        // 重新生成后的旧分支后续消息不再存在，直接截断
        return [
          ...prev.slice(0, regenerateIndex),
          { ...placeholder, versions: [...baseVersions, placeholder], versionIndex: baseVersions.length },
        ];
      });
    } else {
      setMessages(prev => replaceMessageIndex === undefined
        ? [...prev, userMsg]
        : [...prev.slice(0, replaceMessageIndex), userMsg]);
      setPendingAssets([]);
      setInput('');
      // 预置一条空的助手消息用于流式填充
      const initialAssistantMsg = newAssistantMessage();
      setMessages(prev => [...prev, initialAssistantMsg]);
    }
    setSending(true);
    setAgentReplyDone(false);
    const streamAbort = new AbortController();
    streamAbortRef.current = streamAbort;
    // 记录该流所属会话：切换会话后，属于旧会话的事件不再写入当前视图
    streamSessionRef.current = activeConv;

    let sid = activeConv;
    let receivedStreamContent = false;
    let sawAgentEnd = false;

    try {
      await sendChatStream(
        content,
        {
          ...opts,
          sessionId: activeConv,
          assets,
          replaceMessageIndex,
          ...(isRegenerate ? { regenerateIndex } : {}),
        },
        event => {
          if (event.type === 'agent:reply_done') {
            setAgentReplyDone(true);
          }
          if (event.type === 'agent:error') {
            setSending(false);
            setAgentReplyDone(true);
          }
          if (event.type === 'agent:end') {
            sawAgentEnd = true;
            setSending(false);
            setAgentReplyDone(true);
          }
          if (
            event.type === 'agent:thinking' ||
            event.type === 'agent:response_policy' ||
            event.type === 'agent:response_protocol' ||
            event.type === 'agent:text' ||
            event.type === 'agent:reply_done' ||
            event.type === 'agent:prompt' ||
            event.type === 'agent:route' ||
            event.type === 'agent:response_block' ||
            event.type === 'agent:action_card' ||
            event.type === 'tool:call' ||
            event.type === 'tool:result' ||
            event.type === 'task:queued' ||
            event.type === 'task:progress' ||
            event.type === 'task:artifact' ||
            event.type === 'task:completed' ||
            event.type === 'task:failed' ||
            event.type === 'task:canceled' ||
            event.type === 'agent:error'
          ) {
            receivedStreamContent = true;
          }

          if (event.type === 'agent:started' || event.type === 'agent:end') {
            if (event.sessionId) {
              const targetId = event.sessionId;
              sid = targetId;
              streamSessionRef.current = targetId;
              // 侧边栏列表总是更新（新会话出现/时间戳）；仅当用户未切走（仍是该流所属会话，
              // 或新会话尚未建立时 activeConvRef 为 null）才跟随切换活动会话，避免把视图拉回旧会话
              setConversations(prev => {
                const now = Date.now();
                const exists = prev.some(c => c.id === targetId);
                if (!exists) return [...prev, { id: targetId, title: t('app.newChatTitle'), updatedAt: now }];
                return prev.map(c => (c.id === targetId ? { ...c, updatedAt: now } : c));
              });
              if (activeConvRef.current === null || activeConvRef.current === targetId) {
                activeConvRef.current = targetId;
                setActiveConv(targetId);
              }
            }
          }

          if (event.type === 'session:renamed') {
            // 新会话自动命名完成后，实时更新侧边栏标题
            setConversations(prev =>
              prev.map(c => (c.id === event.sessionId ? { ...c, title: event.title } : c)),
            );
          }
          if (event.type === 'session:canvas_bound') {
            handleCanvasBound(event);
          }

          // 该流已不属于当前展示的会话（用户已切换/新建/删除会话）→ 丢弃后续 UI 更新，
          // 避免旧会话的流式内容串进新会话的视图
          if (activeConvRef.current !== streamSessionRef.current) return;

          setMessages(prev => {
            const targetIdx = isRegenerate ? regenerateIndex! : prev.length - 1;
            if (targetIdx < 0) return prev;
            const target = prev[targetIdx];
            if (!target || target.role !== 'assistant') return prev;
            const current: ChatMessage = {
              role: 'assistant',
              content: target.content || '',
              thinking: target.thinking,
              thinkingDurationMs: target.thinkingDurationMs,
              responsePolicy: target.responsePolicy,
              toolCalls: target.toolCalls ? [...target.toolCalls] : [],
              trace: target.trace ? [...target.trace] : [],
              tasks: target.tasks ? [...target.tasks] : [],
              actionCards: target.actionCards ? [...target.actionCards] : [],
              routes: target.routes ? [...target.routes] : [],
              generationPrompts: target.generationPrompts ? [...target.generationPrompts] : [],
              responseBlocks: target.responseBlocks ? [...target.responseBlocks] : [],
              responseProtocolActive: target.responseProtocolActive,
              stages: target.stages ? [...target.stages] : [],
              jobId: target.jobId,
              taskId: target.taskId,
              versions: target.versions,
              versionIndex: target.versionIndex,
            };

            if (event.type === 'agent:thinking') {
              current.status = undefined;
              current.thinking = (current.thinking || '') + event.delta;
              current.trace = applyTraceEvent(current.trace || [], event);
            } else if (event.type === 'agent:response_policy') {
              current.status = undefined;
              current.responsePolicy = event.policy;
            } else if (event.type === 'agent:response_protocol') {
              current.status = undefined;
              current.responseProtocolActive = event.active;
            } else if (event.type === 'agent:text') {
              current.status = undefined;
              current.content = (current.content || '') + event.delta;
              current.trace = applyTraceEvent(current.trace || [], event);
            } else if (event.type === 'agent:prompt') {
              current.status = undefined;
              if (!(current.generationPrompts || []).some(item => item === event.prompt)) {
                current.generationPrompts = [...(current.generationPrompts || []), event.prompt];
              }
            } else if (event.type === 'agent:response_block') {
              current.status = undefined;
              const blocks = [...(current.responseBlocks || [])];
              const blockIndex = blocks.findIndex(block => block.id === event.block.id);
              if (blockIndex >= 0) blocks[blockIndex] = event.block;
              else blocks.push(event.block);
              blocks.sort((a, b) => responseBlockOrder(a) - responseBlockOrder(b));
              current.responseBlocks = blocks;
            } else if (event.type === 'agent:route') {
              current.status = undefined;
              const routes = [...(current.routes || [])];
              if (!routes.some(route => route.taskId && event.route.taskId ? route.taskId === event.route.taskId : route.finalWorkflowId === event.route.finalWorkflowId && route.requestedWorkflowId === event.route.requestedWorkflowId)) {
                routes.push(event.route);
              }
              current.routes = routes;
            } else if (event.type === 'agent:action_card') {
              current.status = undefined;
              current.actionCards = [...(current.actionCards || []), event.card];
            } else if (event.type === 'tool:call') {
              current.status = undefined;
              const tc: ToolCallData = {
                callId: event.callId,
                name: event.name,
                args: event.args,
              };
              current.toolCalls = [...(current.toolCalls || []), tc];
              current.trace = applyTraceEvent(current.trace || [], event);
            } else if (event.type === 'tool:result') {
              current.status = undefined;
              current.toolCalls = (current.toolCalls || []).map(t =>
                t.callId === event.callId ? { ...t, result: event.result } : t,
              );
              current.trace = applyTraceEvent(current.trace || [], event);
            } else if (event.type === 'agent:reply_done') {
              current.trace = applyTraceEvent(current.trace || [], event);
            } else if (
              event.type === 'task:queued' ||
              event.type === 'task:progress' ||
              event.type === 'task:completed' ||
              event.type === 'task:failed' ||
              event.type === 'task:canceled'
            ) {
              current.status = undefined;
              if ('task' in event && event.task) {
                const taskObj = event.task;
                const tasks = [...(current.tasks || [])];
                const tIdx = tasks.findIndex(t => t.id === taskObj.id);
                if (tIdx >= 0) {
                  tasks[tIdx] = taskObj;
                } else {
                  tasks.push(taskObj);
                }
                current.tasks = tasks;
              }
            } else if (event.type === 'task:artifact') {
              current.status = undefined;
              // 自动将 artifact 合并到 task 中（如果有对应 task）
              if (current.tasks) {
                current.tasks = current.tasks.map(t => {
                  if (t.id === event.taskId) {
                    const outputs = [...(t.outputs || [])];
                    if (!outputs.some(o => o.url === event.url)) {
                      outputs.push({
                        kind: event.kind,
                        url: event.url,
                        filename: event.filename || 'output',
                        label: event.label,
                        text: event.text,
                        value: event.value,
                      });
                    }
                    return { ...t, outputs };
                  }
                  return t;
                });
              }
            } else if (event.type === 'agent:error') {
              current.status = undefined;
              current.stages = [
                ...(current.stages || []),
                { type: 'error', logs: [event.error] },
              ];
            } else if (event.type === 'agent:end') {
              current.trace = applyTraceEvent(current.trace || [], event);
              if (!event.canceled && !receivedStreamContent) {
                current.stages = [
                  ...(current.stages || []),
                  { type: 'error', logs: [t('app.streamEndNoOutput')] },
                ];
              }
            }

            return prev.map((m, i) => (i === targetIdx ? current : m));
          });
        },
        streamAbort.signal,
      );

      // 流结束但没有收到 agent:end 时，兜底标记错误并结束执行状态
      if (!sawAgentEnd && !streamAbort.signal.aborted) {
        setMessages(latest => latest.map((m, i) => {
          if (i !== latest.length - 1 || m.role !== 'assistant') return m;
          if ((m.stages ?? []).some(stage => stage.type === 'error')) return m;
          return {
            ...m,
            status: undefined,
            stages: [...(m.stages ?? []), { type: 'error', logs: [t('app.streamEndNoOutput')] }],
          };
        }));
      }

      // 流结束，将最后完整的助手消息持久化落盘（仅当仍停留在该流所属会话时，
      // 避免把当前展示会话的最后一条消息写进 sid 的会话文件）
      if (sid && activeConvRef.current === sid) {
        if (isRegenerate) {
          // 新版本补进 versions 并设为当前版本；后端已在结束时落盘同一版本
          setMessages(latest => latest.map((m, i) => {
            if (i !== regenerateIndex || m.role !== 'assistant') return m;
            const snapshot = snapshotAssistantMessage(m);
            const base = m.versions ?? [];
            const versions = base.length > 0 ? [...base.slice(0, -1), snapshot] : [snapshot];
            return { ...snapshot, versions, versionIndex: versions.length - 1 };
          }));
        } else {
          setMessages(latest => {
            const lastMsg = latest[latest.length - 1];
            if (lastMsg && lastMsg.role === 'assistant') {
              void updateLastMessage(sid!, lastMsg).catch(() => undefined);
            }
            return latest;
          });
        }
      }
    } catch (err) {
      if (streamAbort.signal.aborted) {
        return;
      }
      // 非中止错误（如网络失败）也不写入已切换走的会话视图
      if (sid && activeConvRef.current !== sid) return;
      if (isRegenerate) {
        setMessages(prev => prev.map((m, i) => i === regenerateIndex
          ? {
            ...m,
            content: m.content || t('app.requestFailed'),
            stages: [...(m.stages || []), { type: 'error', logs: [t('app.requestFailedLog')] }],
          }
          : m));
      } else {
        setMessages(prev => [
          ...prev,
          {
            role: 'assistant',
            content: t('app.requestFailed'),
            stages: [{ type: 'error', logs: [t('app.requestFailedLog')] }],
          },
        ]);
      }
    } finally {
      if (streamAbortRef.current === streamAbort) streamAbortRef.current = null;
      setSending(false);
      setAgentReplyDone(true);
    }
  };

  const fetchAssetDataUrl = async (asset: SessionAsset): Promise<string | null> => {
    if (asset.url.startsWith('data:')) return asset.url;
    try {
      const response = await fetch(asset.url);
      if (!response.ok) return null;
      const blob = await response.blob();
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  };

  // 解析文本中 @imageN/@videoN 提及的会话素材为上传载荷（与 Composer.submit 同口径）。
  // 重新生成/编辑重发旧消息时若不附带素材，Agent 只能看到文本里的 @ 标签而拿不到真实文件。
  const attachMentionedAssets = async (text: string) => {
    const mentioned = findMentionedSessionAssets(text, sessionAssets);
    const uploaded = await Promise.all(mentioned.map(async asset => ({
      asset,
      dataUrl: await fetchAssetDataUrl(asset),
    })));
    return {
      images: uploaded
        .filter(item => item.asset.kind === 'image' && item.dataUrl)
        .map(item => ({ name: item.asset.name, dataUrl: item.dataUrl! })),
      videos: uploaded
        .filter(item => item.asset.kind === 'video' && item.dataUrl)
        .map(item => ({ name: item.asset.name, dataUrl: item.dataUrl! })),
      assets: mentioned,
    };
  };

  const handleRegenerate = async (index: number) => {
    if (sending || messageActionPending) return;
    const target = messages[index];
    if (!target || target.role !== 'assistant') return;
    const userMsg = [...messages].slice(0, index).reverse().find(m => m.role === 'user');
    if (!userMsg) return;
    const assets = await attachMentionedAssets(userMsg.content);
    void handleSend(userMsg.content, assets, undefined, index);
  };

  const handleSelectVersion = async (index: number, versionIndex: number) => {
    if (!activeConv || sending) return;
    const current = messages[index];
    if (!current?.versions || !current.versions[versionIndex]) return;
    const versions = current.versions;
    const chosen = versions[versionIndex]!;
    setMessages(prev => prev.map((m, i) => (i === index
      ? { ...snapshotAssistantMessage(chosen), versions, versionIndex }
      : m)));
    try {
      await setMessageVersion(activeConv, index, versionIndex);
    } catch {
      /* ignore */
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      await cancelJob(jobId);
    } catch {
      /* ignore */
    }
    setMessages(prev => prev.map(m => (m.jobId === jobId ? mergeJobEvent(m, { type: 'cancelled' }) : m)));
  };

  const handleStopConversation = () => {
    streamAbortRef.current?.abort();
    if (activeConv) {
      void cancelSession(activeConv).catch(() => undefined);
    }
  };

  const handleForkMessage = async (index: number) => {
    if (!activeConv || sending || messageActionPending) return;
    streamAbortRef.current?.abort();
    setMessageActionPending(true);
    try {
      const result = await forkSession(activeConv, index);
      activeConvRef.current = result.sessionId;
      setConversations(result.sessions);
      setActiveConv(result.sessionId);
      setLoadedConv(result.sessionId);
      setMessages(result.messages);
      setPendingAssets([]);
    } catch {
      /* ignore */
    } finally {
      setMessageActionPending(false);
    }
  };

  const handleRevertMessage = async (index: number) => {
    if (!activeConv || sending || messageActionPending) return;
    if (!window.confirm(t('app.confirmRevertMessage'))) return;
    const target = messages[index];
    setMessageActionPending(true);
    try {
      const result = await revertSession(activeConv, index);
      setMessages(result.messages);
      if (target && target.role === 'user') {
        const restoredText = target.content ?? '';
        setInput(restoredText);
        if (target.assets?.length) {
          const remainingUrls = new Set(extractSessionAssets(result.messages).map(a => a.url));
          const restoredAssets = target.assets.filter(a => a.url && !remainingUrls.has(a.url));
          if (restoredAssets.length > 0) {
            setPendingAssets(prev => {
              const seen = new Set(prev.map(a => a.url));
              return [...prev, ...restoredAssets.filter(a => !seen.has(a.url))];
            });
            composerRef.current?.restoreAssets(restoredAssets, restoredText);
          }
        }
        requestAnimationFrame(() => composerRef.current?.focus());
      }
    } catch {
      /* ignore */
    } finally {
      setMessageActionPending(false);
    }
  };

  const handleCancelTask = async (taskId: string) => {
    try {
      await cancelTask(taskId);
      setMessages(prev =>
        prev.map(m => {
          if (!m.tasks) return m;
          return {
            ...m,
            tasks: m.tasks.map(t => (t.id === taskId ? { ...t, status: 'canceled' } : t)),
          };
        }),
      );
    } catch {
      /* ignore */
    }
  };

  const handleActionCard = (card: ActionCardData) => {
    const images = card.images?.map(url => ({ dataUrl: url }));
    void handleSend(card.prompt, {
      workflowId: card.workflowId,
      images,
      params: card.params,
    });
  };

  const handleAddNodeToContext = useCallback((asset: SessionAsset) => {
    if (composerRef.current) {
      composerRef.current.addAsset(asset);
      return;
    }
    const existing = sessionAssets.find(item => item.url === asset.url && item.kind === asset.kind);
    const named: SessionAsset = existing ?? {
      ...asset,
      name: asset.name || nextSessionAssetName(asset.kind, sessionAssets),
    };
    if (!existing) setPendingAssets(prev => [...prev, named]);
    setInput(prev => insertAssetMention(prev, prev.length, named.name).text);
    setActiveNav('generate');
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [sessionAssets]);

  const handleNewChat = async () => {
    // 中止进行中的流，避免其事件写入新建的空会话
    streamAbortRef.current?.abort();
    activeConvRef.current = null;
    try {
      const r = await createSession();
      setConversations(r.sessions);
      activeConvRef.current = r.activeId;
      setActiveConv(r.activeId);
      setLoadedConv(null);
      setMessages([]);
      setPendingAssets([]);
      setInput('');
    } catch {
      /* ignore */
    }
  };

  const handleSelectConversation = (id: string) => {
    if (id === activeConv) return;
    // 中止旧会话的流：服务端生成继续（事件按会话缓冲），切回时由会话事件订阅回放；
    // 同步更新 ref，确保旧流残余事件不会写入新会话视图
    streamAbortRef.current?.abort();
    activeConvRef.current = id;
    setActiveConv(id);
    setLoadedConv(null);
    setMessages([]);
    const targetMeta = conversations.find(c => c.id === id);
    if (targetMeta?.canvasId) {
      if (window.innerWidth > 900) {
        setSplitTab('workflow');
        setAssetsOpen(true);
      }
    } else if (splitTabRef.current !== 'assets') {
      setSplitTab('assets');
    }
    void apiSelectSession(id).catch(() => undefined);
    fetchSessionMessages(id)
      .then(msgs => {
        setMessages(msgs);
        setLoadedConv(id);
      })
      .catch(() => undefined);
  };

  const handleRenameConversation = async (id: string) => {
    const conv = conversations.find(c => c.id === id);
    const title = window.prompt(t('app.promptRename'), conv?.title ?? '');
    if (title == null) return;
    try {
      const r = await apiRenameSession(id, title.trim());
      setConversations(r.sessions);
    } catch {
      /* ignore */
    }
  };

  const handleDeleteConversation = async (id: string) => {
    if (!window.confirm(t('app.confirmDelete'))) return;
    // 中止进行中的流，避免其事件写入删除后切换到的会话
    streamAbortRef.current?.abort();
    try {
      const r = await apiDeleteSession(id);
      setConversations(r.sessions);
      if (r.activeId) {
        activeConvRef.current = r.activeId;
        setActiveConv(r.activeId);
        setLoadedConv(null);
        fetchSessionMessages(r.activeId)
          .then(msgs => {
            setMessages(msgs);
            setLoadedConv(r.activeId);
          })
          .catch(() => undefined);
      } else {
        activeConvRef.current = null;
        setActiveConv(null);
        setLoadedConv(null);
        setMessages([]);
      }
    } catch {
      /* ignore */
    }
  };

  const handleDeleteConversations = async (ids: string[]) => {
    if (ids.length === 0 || !window.confirm(t('sidebar.confirmDeleteSelected', { count: ids.length }))) return;
    const activeDeleted = activeConv !== null && ids.includes(activeConv);
    if (activeDeleted) streamAbortRef.current?.abort();
    try {
      const r = await apiDeleteSessions(ids);
      setConversations(r.sessions);
      if (!activeDeleted) return;
      if (r.activeId) {
        activeConvRef.current = r.activeId;
        setActiveConv(r.activeId);
        setLoadedConv(null);
        fetchSessionMessages(r.activeId)
          .then(msgs => {
            setMessages(msgs);
            setLoadedConv(r.activeId);
          })
          .catch(() => undefined);
      } else {
        activeConvRef.current = null;
        setActiveConv(null);
        setLoadedConv(null);
        setMessages([]);
      }
    } catch {
      /* ignore */
    }
  };

  const displayCanvasList = useMemo<CanvasSummary[]>(() => {
    if (activeCanvasId === DEFAULT_CANVAS_ID && !canvasList.some(c => c.id === DEFAULT_CANVAS_ID)) {
      return [
        {
          id: DEFAULT_CANVAS_ID,
          title: defaultCanvasTitle || t('canvas.switcher.defaultTitle'),
          nodeCount: 0,
          createdAt: 0,
          updatedAt: 0,
        },
        ...canvasList,
      ];
    }
    return canvasList;
  }, [activeCanvasId, canvasList, defaultCanvasTitle, t]);

  const openCanvasTabs = useMemo(() => {
    const titleMap = new Map(displayCanvasList.map(c => [c.id, c.title]));
    return openCanvasTabIds.map(id => ({
      id,
      title:
        titleMap.get(id) ??
        (id === DEFAULT_CANVAS_ID
          ? defaultCanvasTitle || t('canvas.switcher.defaultTitle')
          : t('canvas.tabs.untitled')),
    }));
  }, [displayCanvasList, openCanvasTabIds, defaultCanvasTitle, t]);

  const handleCanvasSynced = useCallback(
    (summary: { id: string; title: string; updatedAt: number; nodeCount: number }) => {
      setCanvasList(prev => {
        const existing = prev.find(item => item.id === summary.id);
        return upsertCanvasSummary(prev, {
          id: summary.id,
          title: summary.title,
          nodeCount: summary.nodeCount,
          createdAt: existing?.createdAt ?? summary.updatedAt,
          updatedAt: Math.max(existing?.updatedAt ?? 0, summary.updatedAt),
        });
      });
    },
    [],
  );

  const handleCreateCanvas = async () => {
    const base = t('canvas.tabs.untitled');
    const existingTitles = new Set(displayCanvasList.map(c => c.title));
    let title = base;
    let suffix = 2;
    while (existingTitles.has(title)) {
      title = `${base} ${suffix++}`;
    }
    const id = `canvas-${Date.now().toString(36)}`;
    const now = Date.now();
    try {
      const res = await saveCanvas(id, {
        title,
        nodes: [],
        edges: [],
        viewport: { x: 60, y: 60, scale: 1 },
      });
      const doc = res.canvas;
      setCanvasList(prev =>
        upsertCanvasSummary(prev, {
          id: doc.id,
          title: doc.title,
          nodeCount: doc.nodes.length,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
        }),
      );
    } catch {
      setCanvasList(prev =>
        upsertCanvasSummary(prev, {
          id,
          title,
          nodeCount: 0,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    setOpenCanvasTabIds(prev => (prev.includes(id) ? prev : [...prev, id]));
    setActiveCanvasId(id);
    setActiveNav('canvas');
  };

  const handleCreateWorkflowCanvasForSession = async () => {
    const conv = conversations.find(c => c.id === activeConv);
    const title = conv?.title && conv.title !== t('app.newChatTitle')
      ? conv.title
      : t('canvas.tabs.untitled');
    const id = `canvas-${Date.now().toString(36)}`;
    try {
      const res = await saveCanvas(id, {
        title,
        nodes: [],
        edges: [],
        viewport: { x: 60, y: 60, scale: 1 },
        workflow: { kind: 'short-video', stage: 'script' },
      });
      const doc = res.canvas;
      setCanvasList(prev =>
        upsertCanvasSummary(prev, {
          id: doc.id,
          title: doc.title,
          nodeCount: doc.nodes.length,
          workflowStage: doc.workflow?.stage,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
        }),
      );
      if (activeConv) {
        const bound = await bindSessionCanvas(activeConv, doc.id);
        setConversations(bound.sessions);
      }
      setSplitTab('workflow');
      setAssetsOpen(true);
    } catch {
      /* ignore */
    }
  };

  const handleBindCanvasToSession = async (canvasId: string) => {
    if (!activeConv) return;
    try {
      const bound = await bindSessionCanvas(activeConv, canvasId);
      setConversations(bound.sessions);
      setSplitTab('workflow');
      setAssetsOpen(true);
    } catch {
      /* ignore */
    }
  };

  const handleOpenFullCanvas = (canvasId: string) => {
    setOpenCanvasTabIds(prev => (prev.includes(canvasId) ? prev : [...prev, canvasId]));
    setActiveCanvasId(canvasId);
    setActiveNav('canvas');
  };

  const handleAdvanceWorkflowStage = (nextStage: ShortVideoStage) => {
    if (nextStage === 'assembly') {
      if (boundCanvasId) {
        void updateCanvasWorkflow(boundCanvasId, { stage: 'assembly' }).catch(() => undefined);
      }
      setSplitTab('assembly');
      setAssetsOpen(true);
      return;
    }
    if (nextStage === 'asset') {
      void handleSend(t('workflowStage.confirmScriptPrompt'));
      return;
    }
    if (nextStage === 'video') {
      void handleSend(t('workflowStage.confirmAssetsPrompt'));
    }
  };

  const handleSelectCanvas = useCallback((id: string) => {
    setOpenCanvasTabIds(prev => (prev.includes(id) ? prev : [...prev, id]));
    setActiveCanvasId(id);
  }, []);

  const handleCloseCanvasTab = useCallback((id: string) => {
    setOpenCanvasTabIds(prev => {
      if (prev.length <= 1) return prev;
      const idx = prev.indexOf(id);
      if (idx === -1) return prev;
      const next = prev.filter(tabId => tabId !== id);
      if (activeCanvasId === id) {
        const fallback = idx > 0 ? prev[idx - 1]! : prev[1]!;
        setActiveCanvasId(fallback);
      }
      return next;
    });
  }, [activeCanvasId]);

  const handleRenameCanvas = async (id: string, nextTitle?: string) => {
    const current = displayCanvasList.find(c => c.id === id);
    const currentTitle =
      current?.title ??
      (id === DEFAULT_CANVAS_ID
        ? defaultCanvasTitle || t('canvas.switcher.defaultTitle')
        : t('canvas.tabs.untitled'));
    const raw = nextTitle !== undefined ? nextTitle : window.prompt(t('canvas.switcher.renamePrompt'), currentTitle);
    if (raw == null) return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === currentTitle) return;
    if (id === DEFAULT_CANVAS_ID) setDefaultCanvasTitle(trimmed);
    setCanvasList(prev =>
      prev.map(item => (item.id === id ? { ...item, title: trimmed } : item)),
    );
    try {
      const res = await apiRenameCanvas(id, trimmed);
      handleCanvasSynced({
        id: res.canvas.id,
        title: res.canvas.title,
        updatedAt: res.canvas.updatedAt,
        nodeCount: res.canvas.nodes.length,
      });
    } catch {
      /* ignore 404 for unsaved local default canvas */
    }
  };

  const handleDeleteCanvas = async (id: string) => {
    const title = displayCanvasList.find(c => c.id === id)?.title ?? id;
    if (!window.confirm(t('canvas.switcher.deleteConfirm', { title }))) return;
    try {
      await apiDeleteCanvas(id);
    } catch {
      /* ignore if unsaved */
    }
    removeCanvasesFromState([id]);
  };

  const handleDeleteCanvases = async (ids: string[]) => {
    if (ids.length === 0 || !window.confirm(t('canvas.sidebar.confirmDeleteSelected', { count: ids.length }))) return;
    await Promise.all(ids.map(id => apiDeleteCanvas(id).catch(() => undefined)));
    removeCanvasesFromState(ids);
  };

  if (error) {
    return (
      <div className="app-error">
        <p>{t('app.loadFailed', { error })}</p>
        <p className="app-error-hint">{t('app.loadFailedHint')}</p>
      </div>
    );
  }

  if (!data) {
    return <div className="app-loading">{t('common.loading')}</div>;
  }

  const isEmpty = messages.length === 0;
  // 会话列表属于「生成」工作台，画布列表属于「画布」工作台
  const isChatView = activeNav === 'generate';
  const isCanvasView = activeNav === 'canvas';
  // 导航文案按 id 走 i18n（服务端仅提供 id/icon）；未知 id 回退为原始值
  const devLabel = t(`nav.${activeNav}` as 'nav.unknown', { defaultValue: activeNav });
  const activeTitle = isChatView
    ? conversations.find(conversation => conversation.id === activeConv)?.title ?? t('app.newChatTitle')
    : isCanvasView
      ? displayCanvasList.find(c => c.id === activeCanvasId)?.title ?? t('canvas.switcher.defaultTitle')
      : activeNav === 'drafts'
        ? t('drafts.title')
        : activeNav === 'assets'
          ? t('assetsView.title')
          : devLabel;
  const runningTaskCount = activity.tasks.filter(task => task.status === 'running' || task.status === 'queued').length;
  const comfyState = comfyStatus === null ? 'unknown' : comfyStatus.connected ? 'online' : 'offline';
  const comfyLabel = comfyState === 'online'
    ? t('workspace.connected')
    : comfyState === 'offline'
      ? t('workspace.disconnected')
      : t('workspace.unknown');

  return (
    <div
      className={`app${sidebarOpen ? '' : ' sidebar-collapsed'}${sidebarResizing ? ' is-sidebar-resizing' : ''}`}
      style={{ '--sidebar-width': `${sidebarWidth}px` } as React.CSSProperties}
    >
      <AppSidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        items={data.rail.items}
        activeNav={activeNav}
        onNavigate={setActiveNav}
        theme={theme}
        onToggleTheme={() => setTheme(current => (current === 'dark' ? 'light' : 'dark'))}
        onOpenSettings={() => setSettingsOpen(true)}
        tasks={activity.tasks.filter(task => task.sessionId === activeConv)}
        onCancelTask={handleCancelTask}
        showHistory={isChatView || isCanvasView}
        createLabel={isCanvasView ? t('canvas.switcher.newCanvas') : undefined}
        historyTitle={isCanvasView ? t('canvas.sidebar.title') : undefined}
        historyEmptyText={isCanvasView ? t('canvas.sidebar.empty') : undefined}
        conversations={isCanvasView ? displayCanvasList : conversations}
        activeConv={isCanvasView ? activeCanvasId : activeConv}
        onNewChat={isCanvasView ? () => void handleCreateCanvas() : () => void handleNewChat()}
        onSelectConversation={isCanvasView ? handleSelectCanvas : handleSelectConversation}
        onRename={isCanvasView ? id => void handleRenameCanvas(id) : id => void handleRenameConversation(id)}
        onDelete={isCanvasView ? id => void handleDeleteCanvas(id) : id => void handleDeleteConversation(id)}
        onDeleteMany={isCanvasView ? ids => void handleDeleteCanvases(ids) : ids => void handleDeleteConversations(ids)}
        onResizeStart={handleSidebarResizeStart}
      />
      {sidebarOpen && (
        <Button
          type="button"
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-label={t('sidebar.collapse')}
        />
      )}
      <div className="workbench">
        <header className="main-topbar">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="topbar-icon-btn"
            onClick={() => setSidebarOpen(open => !open)}
            title={sidebarOpen ? t('sidebar.collapse') : t('sidebar.open')}
            aria-label={sidebarOpen ? t('sidebar.collapse') : t('sidebar.open')}
            aria-expanded={sidebarOpen}
          >
            <IconPanelLeft size={16} strokeWidth={1.7} />
          </Button>
          {!(isChatView && isEmpty) && (
            <div className="topbar-crumb">
              <IconAppWindow className="topbar-crumb-icon" size={14} strokeWidth={1.75} />
              <span className="topbar-crumb-root">Minidream</span>
              <span className="topbar-crumb-sep">/</span>
              <span className="topbar-title" title={activeTitle}>{activeTitle}</span>
            </div>
          )}
          <div className="topbar-spacer" />
          {runningTaskCount > 0 && (
            <Button
              type="button"
              variant="raised"
              size="sm"
              className="topbar-running"
              onClick={() => setSidebarOpen(true)}
              title={t('statusbar.viewActivity')}
            >
              <span className="topbar-running-dot" />
              {t('workspace.runningTasks', { count: runningTaskCount })}
            </Button>
          )}
          <div className={`topbar-status is-${comfyState}`} title={comfyLabel}>
            <span className="topbar-status-dot" />
            <span className="topbar-status-text">{comfyLabel}</span>
          </div>
          {isChatView && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={`topbar-icon-btn topbar-panel-toggle${assetsOpen ? ' active' : ''}`}
              onClick={() => setAssetsOpen(open => !open)}
              title={assetsOpen ? t('assets.collapse') : t('assets.expand')}
              aria-label={assetsOpen ? t('assets.collapse') : t('assets.expand')}
              aria-expanded={assetsOpen}
            >
              <IconPanelRight size={17} strokeWidth={1.7} filled={assetsOpen} />
            </Button>
          )}
        </header>
        <div
          ref={sheetAreaRef}
          className={`sheet-area${activeNav === 'generate' && assetsOpen ? ' has-assets' : ''}${assetsResizing ? ' is-resizing' : ''}`}
          style={{ '--assets-ratio': activeSplitRatio } as React.CSSProperties}
        >
          <main className="main">
          {activeNav === 'drafts' ? (
            <DraftsView />
          ) : activeNav === 'assets' ? (
            <AssetsView />
          ) : activeNav === 'canvas' ? (
            <CanvasWorkspace
              workflows={workflows}
              tabs={openCanvasTabs}
              activeCanvasId={activeCanvasId}
              onSelectTab={handleSelectCanvas}
              onCreateTab={() => void handleCreateCanvas()}
              onCloseTab={handleCloseCanvasTab}
              onRenameTab={(id, title) => void handleRenameCanvas(id, title)}
              onCanvasSynced={handleCanvasSynced}
              onCanvasDeleted={id => removeCanvasesFromState([id])}
              onAddNodeToContext={handleAddNodeToContext}
            />
          ) : activeNav === 'generate' ? (
            isEmpty ? (
              <div className="generate-empty">
                <BrandMark size={68} plain className="empty-mark" />
                <h1 className="generate-title">{t('hero.title')}</h1>
              </div>
            ) : (
              <div className="chat-scroll" ref={chatRef}>
                <ChatView
                  messages={messages}
                  liveIndex={sending && !agentReplyDone ? messages.length - 1 : null}
                  resetKey={loadedConv ?? activeConv ?? ''}
                  onRegenerate={handleRegenerate}
                  onSelectVersion={handleSelectVersion}
                  onCancelJob={handleCancelJob}
                  onCancelTask={handleCancelTask}
                  onActionCard={handleActionCard}
                  sessionAssets={sessionAssets}
                  onForkMessage={handleForkMessage}
                  onRevertMessage={handleRevertMessage}
                  actionsDisabled={sending || messageActionPending}
                />
              </div>
            )
          ) : (
            <div className="dev-view">
              <div className="dev-view-icon">
                <IconSparkles size={28} strokeWidth={1.6} />
              </div>
              <h1 className="dev-view-title">{t('app.devTitle', { label: devLabel })}</h1>
              <p className="dev-view-desc">{t('app.devDesc')}</p>
            </div>
          )}
          {activeNav === 'generate' && (
            <div className="composer-wrap">
              <Composer
                ref={composerRef}
                composer={data.composer}
                workflows={workflows}
                sessionId={activeConv}
                sessionAssets={sessionAssets}
                value={input}
                onChange={setInput}
                onAssetUploaded={asset => setPendingAssets(prev => [...prev, asset])}
                onSubmit={opts => handleSend(undefined, opts)}
                onStop={handleStopConversation}
                disabled={sending}
              />
            </div>
          )}
          </main>
          {activeNav === 'generate' && assetsOpen && (
            <>
              <GenerateSplitPanel
                activeTab={splitTab}
                onSelectTab={setSplitTab}
                onClose={() => setAssetsOpen(false)}
                boundCanvasId={boundCanvasId}
                boundCanvasTitle={
                  boundCanvasId
                    ? displayCanvasList.find(c => c.id === boundCanvasId)?.title ?? t('canvas.tabs.untitled')
                    : ''
                }
                canvasList={displayCanvasList}
                workflows={workflows}
                sessionAssets={sessionAssets}
                sending={sending}
                onCreateWorkflowCanvas={() => void handleCreateWorkflowCanvasForSession()}
                onBindCanvas={id => void handleBindCanvasToSession(id)}
                onOpenFullCanvas={handleOpenFullCanvas}
                onCanvasSynced={handleCanvasSynced}
                onCanvasDeleted={id => removeCanvasesFromState([id])}
                onAddNodeToContext={handleAddNodeToContext}
                onAdvanceStage={handleAdvanceWorkflowStage}
              />
              <div
                className="sheet-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label={t('assets.resize')}
                aria-valuemin={Math.round(MIN_ASSETS_RATIO * 100)}
                aria-valuemax={Math.round(MAX_ASSETS_RATIO * 100)}
                aria-valuenow={Math.round(activeSplitRatio * 100)}
                tabIndex={0}
                title={t('assets.resizeHint')}
                onPointerDown={handleAssetsResizeStart}
                onPointerMove={handleAssetsResizeMove}
                onPointerUp={handleAssetsResizeEnd}
                onPointerCancel={handleAssetsResizeEnd}
                onDoubleClick={resetAssetsRatio}
                onKeyDown={handleAssetsResizeKey}
              />
            </>
          )}
        </div>
      </div>
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        comfyStatus={comfyStatus}
        workflows={workflows}
        onRefreshStatus={refreshComfyStatus}
        onRefreshWorkflows={refreshWorkflows}
      />
    </div>
  );
}
