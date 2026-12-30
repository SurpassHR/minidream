import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  cancelTask,
  fetchCanvas,
  fetchCanvasNodePlugins,
  fetchProviders,
  fetchWorkflows,
  openCanvasEvents,
  optimizeCanvasPrompt,
  runCanvasNode,
  saveCanvas,
  selectCanvasTake,
  type CanvasCustomNodePlugin,
  type CanvasDocument,
  type CanvasWorkflowMeta,
  type ProviderRecord,
  type ShortVideoStage,
  type TaskItem,
  type WorkflowSpec,
} from '../../api';
import ImageLightbox, { type LightboxImage } from '../ImageLightbox';
import VideoLightbox from '../VideoLightbox';
import CanvasAssetsDrawer, { CANVAS_ASSET_MIME } from './CanvasAssetsDrawer';
import CanvasContextMenu from './CanvasContextMenu';
import CanvasMinimap from './CanvasMinimap';
import CanvasNodeCard, { type ConnectedReferenceItem } from './CanvasNodeCard';
import CanvasQuickAddMenu from './CanvasQuickAddMenu';
import CanvasSelectionBar from './CanvasSelectionBar';
import CanvasToolbar from './CanvasToolbar';
import { inferNodeStage } from './WorkflowStageBar';
import {
  buildMockGeneratedUrl,
  createInitialDemoState,
  loadCanvasDemoState,
  normalizeCanvasNodes,
  saveCanvasDemoState,
} from './canvasDemoData';
import {
  alignOrDistributeNodes,
  computeEdgePath,
  computeSnapGuides,
  fitBoundsViewport,
  normalizeRect,
  portPosition,
  ratioToDimensions,
  rectsIntersect,
  screenToWorld,
  zoomAroundPoint,
} from './canvasGeometry';
import {
  GENERATOR_NODE_MAX_HEIGHT,
  type AlignAction,
  type AssetDragPayload,
  type CanvasEdge,
  type CanvasNode,
  type CanvasPoint,
  type CanvasSnapshot,
  type CanvasTool,
  type CanvasViewport,
  type ConnectingState,
  type CustomCanvasNode,
  type GeneratorCanvasNode,
  type ResizeCorner,
  type SnapGuide,
} from './canvasTypes';
import {
  customPluginMap,
  defaultCustomParams,
  localizeText,
  nodeHasMediaOutput,
  nodeMediaKind,
} from './customNodes';
import type { SessionAsset } from '../../sessionAssets';
import { getUiScaleFactor } from '../../uiScale';
import {
  defaultParamValues,
  extractWorkflowSchema,
  inferRatioFromParams,
  inputSlotPortPosition,
  isVideoWorkflow,
  matchesMediaSlotId,
  resolveEffectiveParams,
  resolveLoraOverrides,
} from './canvasWorkflowSchema';
import './CanvasView.css';

interface CanvasViewProps {
  workflows: WorkflowSpec[];
  canvasId: string;
  canvasTitle: string;
  isActive?: boolean;
  embedded?: boolean;
  focusStageRequest?: { stage: ShortVideoStage; nonce: number } | null;
  runStageRequest?: { stage: 'asset' | 'video'; nonce: number } | null;
  selectTakeRequest?: { nodeId: string; takeId?: string; nonce: number } | null;
  onCanvasStateChange?: (state: { nodes: CanvasNode[]; edges: CanvasEdge[]; workflow?: CanvasWorkflowMeta }) => void;
  onCanvasSynced?: (summary: { id: string; title: string; updatedAt: number; nodeCount: number }) => void;
  onCanvasDeleted?: (id: string) => void;
  onAddNodeToContext?: (asset: SessionAsset) => void;
}

const MAX_HISTORY = 60;
const NODE_HEADER_HEIGHT = 32;
const EMPTY_REFS: ConnectedReferenceItem[] = [];
const EMPTY_WORKFLOWS: WorkflowSpec[] = [];

/** 旧版本地工作流 ID → 网关模型 ID 的一次性迁移映射 */
const LEGACY_WORKFLOW_ALIASES: Record<string, string> = {
  image_krea2_turbo_t2i: 'krea2-t2i',
  'video-minimax-h3-r2v': 'mmh3-ref2v',
  'video-minimax-h3-i2v': 'mmh3-fl2v',
};

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

type DragInteraction =
  | {
      kind: 'pan';
      startX: number;
      startY: number;
      originX: number;
      originY: number;
    }
  | {
      kind: 'marquee';
      startWorld: CanvasPoint;
      startScreen: CanvasPoint;
      baseSelected: Set<string>;
      additive: boolean;
    }
  | {
      kind: 'move';
      startWorld: CanvasPoint;
      startClientX: number;
      startClientY: number;
      pointerId: number;
      captured: boolean;
      movingIds: Set<string>;
      initialPositions: Map<string, { x: number; y: number; width: number; height: number }>;
      beforeSnapshot: CanvasSnapshot;
      moved: boolean;
    }
  | {
      kind: 'resize';
      nodeId: string;
      corner: ResizeCorner;
      startWorld: CanvasPoint;
      initial: { x: number; y: number; width: number; height: number };
      lockRatio: boolean;
      aspectRatio: number;
      minW: number;
      minH: number;
      beforeSnapshot: CanvasSnapshot;
      resized: boolean;
    };

function cloneSnapshot(nodes: CanvasNode[], edges: CanvasEdge[]): CanvasSnapshot {
  return {
    nodes: nodes.map(node => ({ ...node })),
    edges: edges.map(edge => ({ ...edge })),
  };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function edgeForSlotExists(
  edges: CanvasEdge[],
  inputId: string,
  singleInputFallback: boolean,
): boolean {
  return edges.some(edge =>
    edge.kind === 'reference' && (edge.targetInputId === inputId || (singleInputFallback && !edge.targetInputId)),
  );
}

function nextZIndex(nodes: CanvasNode[]): number {
  return nodes.reduce((max, n) => Math.max(max, n.zIndex), 0) + 1;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

async function blobUrlToDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to convert blob'));
    reader.readAsDataURL(blob);
  });
}

function referenceEdgeSlotRow(
  edges: CanvasEdge[],
  targetId: string,
  schema: ReturnType<typeof extractWorkflowSchema>,
  edge: CanvasEdge,
): number | null {
  let row = 0;
  for (let i = 0; i < schema.mediaInputs.length; i++) {
    const input = schema.mediaInputs[i]!;
    if (input.type === 'file_list') {
      const slotEdges = edges.filter(
        e =>
          e.kind === 'reference' &&
          e.targetId === targetId &&
          (matchesMediaSlotId(e.targetInputId, input.id, input.type) || (i === 0 && !e.targetInputId)),
      );
      const pos = slotEdges.findIndex(e => e.id === edge.id);
      if (pos >= 0) return row + pos;
      row += slotEdges.length + 1;
    } else {
      const matches = matchesMediaSlotId(edge.targetInputId, input.id, input.type) || (i === 0 && !edge.targetInputId);
      if (matches) return row;
      row += 1;
    }
  }
  return null;
}

function computeTaskProgress(task: TaskItem): number {
  const stages = task.stages ?? [];
  if (stages.length === 0) return task.status === 'running' ? 30 : 8;
  const activeIdx = stages.findIndex(s => s.status === 'active');
  const active = activeIdx >= 0 ? stages[activeIdx] : stages[stages.length - 1];
  if (active && typeof active.progress === 'number' && Number.isFinite(active.progress)) {
    return Math.max(4, Math.min(99, active.progress));
  }
  if (active && typeof active.step === 'number' && typeof active.totalSteps === 'number' && active.totalSteps > 0) {
    return Math.max(4, Math.min(99, Math.round((active.step / active.totalSteps) * 100)));
  }
  const completedCount = stages.filter(s => s.status === 'completed').length;
  return Math.max(8, Math.min(95, Math.round((completedCount / stages.length) * 100)));
}

const DEFAULT_CANVAS_ID = 'default';

export default function CanvasView({
  workflows,
  canvasId,
  canvasTitle,
  isActive = true,
  embedded = false,
  focusStageRequest = null,
  runStageRequest = null,
  selectTakeRequest = null,
  onCanvasStateChange,
  onCanvasSynced,
  onCanvasDeleted,
  onAddNodeToContext,
}: CanvasViewProps) {
  const { t, i18n } = useTranslation();
  const initialRef = useRef<ReturnType<typeof loadCanvasDemoState> | null>(null);
  if (!initialRef.current) {
    initialRef.current =
      canvasId === DEFAULT_CANVAS_ID
        ? loadCanvasDemoState()
        : { nodes: [], edges: [], viewport: { x: 60, y: 60, scale: 1 } };
  }

  const [nodes, setNodes] = useState<CanvasNode[]>(initialRef.current.nodes);
  const [edges, setEdges] = useState<CanvasEdge[]>(initialRef.current.edges);
  const [viewport, setViewport] = useState<CanvasViewport>(initialRef.current.viewport);
  const [tool, setTool] = useState<CanvasTool>('select');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [connecting, setConnecting] = useState<ConnectingState | null>(null);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const [contextMenu, setContextMenu] = useState<
    | { kind: 'canvas'; x: number; y: number; world: CanvasPoint }
    | { kind: 'node'; x: number; y: number; nodeId: string }
    | { kind: 'edge'; x: number; y: number; edgeId: string }
    | null
  >(null);
  const [quickAdd, setQuickAdd] = useState<{ x: number; y: number; world: CanvasPoint } | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImage | null>(null);
  const [lightboxVideo, setLightboxVideo] = useState<{ src: string; name: string; generation?: LightboxImage['generation'] } | null>(null);
  const [history, setHistory] = useState<{ past: CanvasSnapshot[]; future: CanvasSnapshot[] }>({ past: [], future: [] });
  const [viewSize, setViewSize] = useState({ width: 1200, height: 760 });
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [customPlugins, setCustomPlugins] = useState<CanvasCustomNodePlugin[]>([]);
  const customPluginsById = useMemo(() => customPluginMap(customPlugins), [customPlugins]);
  const customPluginsByIdRef = useRef(customPluginsById);
  customPluginsByIdRef.current = customPluginsById;
  const [workflowsByProvider, setWorkflowsByProvider] = useState<Record<string, WorkflowSpec[]>>(() => {
    const init: Record<string, WorkflowSpec[]> = {};
    if (workflows.length > 0) init.default = workflows;
    return init;
  });
  const [loadingProviders, setLoadingProviders] = useState<Record<string, boolean>>({});
  const [optimizingByNode, setOptimizingByNode] = useState<Record<string, string[]>>({});
  const [syncState, setSyncState] = useState<'loading' | 'saved' | 'saving' | 'local'>('loading');
  const [workflowMeta, setWorkflowMeta] = useState<CanvasWorkflowMeta | undefined>(undefined);
  const hydratedFromServerRef = useRef(false);
  const lastSavedUpdatedAtRef = useRef(0);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const skipNextSaveRef = useRef(false);
  const autoFittedInitialNodesRef = useRef(false);
  const canvasTitleRef = useRef(canvasTitle);
  canvasTitleRef.current = canvasTitle;
  const onCanvasStateChangeRef = useRef(onCanvasStateChange);
  onCanvasStateChangeRef.current = onCanvasStateChange;
  const onCanvasSyncedRef = useRef(onCanvasSynced);
  onCanvasSyncedRef.current = onCanvasSynced;
  const onCanvasDeletedRef = useRef(onCanvasDeleted);
  onCanvasDeletedRef.current = onCanvasDeleted;
  const lastFocusNonceRef = useRef<number | null>(null);
  const lastRunNonceRef = useRef<number | null>(null);
  const lastTakeNonceRef = useRef<number | null>(null);
  const fetchedProvidersRef = useRef<Set<string>>(new Set(workflows.length > 0 ? ['default'] : []));

  const viewportRef = useRef<HTMLDivElement>(null);
  const marqueeElRef = useRef<HTMLDivElement>(null);
  const rafIdRef = useRef<number | null>(null);
  const latestPointerRef = useRef<{ clientX: number; clientY: number; altKey: boolean; shiftKey: boolean } | null>(null);
  const dragRef = useRef<DragInteraction | null>(null);
  const connectingRef = useRef<ConnectingState | null>(null);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const viewportStateRef = useRef(viewport);
  const selectedIdsRef = useRef(selectedIds);
  const selectedEdgeIdRef = useRef(selectedEdgeId);
  const providersRef = useRef(providers);
  const workflowsByProviderRef = useRef(workflowsByProvider);
  const genTimersRef = useRef<Map<string, number>>(new Map());
  const taskUnsubsRef = useRef<Map<string, () => void>>(new Map());
  const toastTimerRef = useRef<number | null>(null);

  nodesRef.current = nodes;
  edgesRef.current = edges;
  viewportStateRef.current = viewport;
  selectedIdsRef.current = selectedIds;
  selectedEdgeIdRef.current = selectedEdgeId;
  connectingRef.current = connecting;
  providersRef.current = providers;
  workflowsByProviderRef.current = workflowsByProvider;

  const showToast = useCallback((message: string) => {
    setStatusHint(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setStatusHint(null), 1800);
  }, []);

  const pushHistory = useCallback((snapshot?: CanvasSnapshot) => {
    const snap = snapshot ?? cloneSnapshot(nodesRef.current, edgesRef.current);
    setHistory(prev => ({
      past: [...prev.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
    }));
  }, []);

  const undo = useCallback(() => {
    setHistory(prev => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1]!;
      const current = cloneSnapshot(nodesRef.current, edgesRef.current);
      setNodes(previous.nodes);
      setEdges(previous.edges);
      setSelectedIds(new Set());
      setSelectedEdgeId(null);
      return {
        past: prev.past.slice(0, -1),
        future: [current, ...prev.future.slice(0, MAX_HISTORY - 1)],
      };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory(prev => {
      if (prev.future.length === 0) return prev;
      const next = prev.future[0]!;
      const current = cloneSnapshot(nodesRef.current, edgesRef.current);
      setNodes(next.nodes);
      setEdges(next.edges);
      setSelectedIds(new Set());
      setSelectedEdgeId(null);
      return {
        past: [...prev.past.slice(-(MAX_HISTORY - 1)), current],
        future: prev.future.slice(1),
      };
    });
  }, []);

  // Sync default provider workflows from prop
  useEffect(() => {
    if (workflows.length > 0) {
      fetchedProvidersRef.current.add('default');
      setWorkflowsByProvider(prev => ({ ...prev, default: workflows }));
    }
  }, [workflows]);

  const loadProviderWorkflows = useCallback(async (providerId: string): Promise<WorkflowSpec[]> => {
    if (fetchedProvidersRef.current.has(providerId)) {
      return workflowsByProviderRef.current[providerId] ?? [];
    }
    fetchedProvidersRef.current.add(providerId);
    setLoadingProviders(prev => ({ ...prev, [providerId]: true }));
    try {
      const list = await fetchWorkflows(providerId);
      setWorkflowsByProvider(prev => ({ ...prev, [providerId]: list }));
      return list;
    } catch {
      fetchedProvidersRef.current.delete(providerId);
      return [];
    } finally {
      setLoadingProviders(prev => ({ ...prev, [providerId]: false }));
    }
  }, []);

  // Load enabled providers and custom node plugins on mount
  useEffect(() => {
    let active = true;
    fetchCanvasNodePlugins()
      .then(plugins => {
        if (active) setCustomPlugins(plugins);
      })
      .catch(() => undefined);
    fetchProviders()
      .then(result => {
        if (!active) return;
        const enabled = result.providers.filter(p => p.enabled !== false);
        setProviders(enabled);
        enabled.forEach(provider => {
          void loadProviderWorkflows(provider.id);
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [loadProviderWorkflows]);

  // Auto-load workflows for any provider referenced by existing generator nodes
  useEffect(() => {
    const providerIds = new Set<string>();
    for (const node of nodes) {
      if (node.kind === 'generator' && node.providerId) {
        providerIds.add(node.providerId);
      }
    }
    providerIds.forEach(pid => {
      if (!fetchedProvidersRef.current.has(pid)) {
        void loadProviderWorkflows(pid);
      }
    });
  }, [nodes, loadProviderWorkflows]);

  const resolveWorkflowSpec = useCallback((providerId: string, workflowId: string): WorkflowSpec | undefined => {
    const list = workflowsByProviderRef.current[providerId] ?? [];
    return list.find(wf => wf.id === workflowId);
  }, []);

  // Measure viewport size for minimap and fit-view
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setViewSize({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!isActive) return;
    const el = viewportRef.current;
    if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return;
    setViewSize({ width: el.clientWidth, height: el.clientHeight });
  }, [isActive]);

  // Hydrate canvas from backend persistence
  useEffect(() => {
    let active = true;
    hydratedFromServerRef.current = false;
    setSyncState('loading');
    fetchCanvas(canvasId)
      .then(result => {
        if (!active) return;
        if (result?.canvas) {
          const doc = result.canvas;
          const loadedNodes = normalizeCanvasNodes(doc.nodes as CanvasNode[], { resetTransient: true });
          skipNextSaveRef.current = true;
          lastSavedUpdatedAtRef.current = doc.updatedAt;
          setNodes(loadedNodes);
          setEdges(doc.edges as CanvasEdge[]);
          setWorkflowMeta(doc.workflow);
          setViewport(doc.viewport);
          autoFittedInitialNodesRef.current = loadedNodes.length > 0;
          setHistory({ past: [], future: [] });
          setSyncState('saved');
          onCanvasSyncedRef.current?.({
            id: doc.id,
            title: doc.title,
            updatedAt: doc.updatedAt,
            nodeCount: loadedNodes.length,
          });
        } else if (canvasId === DEFAULT_CANVAS_ID) {
          setSyncState('saved');
        } else {
          skipNextSaveRef.current = true;
          setNodes([]);
          setEdges([]);
          setWorkflowMeta(undefined);
          setViewport({ x: 60, y: 60, scale: 1 });
          autoFittedInitialNodesRef.current = false;
          setHistory({ past: [], future: [] });
          setSyncState('saved');
        }
        hydratedFromServerRef.current = true;
      })
      .catch(() => {
        if (!active) return;
        setSyncState('local');
        hydratedFromServerRef.current = true;
      });
    return () => {
      active = false;
    };
  }, [canvasId]);

  // Subscribe to real-time SSE canvas updates (from Director Agent / backend tasks)
  useEffect(() => {
    const applyServerDoc = (doc: CanvasDocument) => {
      if (doc.updatedAt <= lastSavedUpdatedAtRef.current) return;
      const hadNoNodes = nodesRef.current.length === 0;
      lastSavedUpdatedAtRef.current = doc.updatedAt;
      skipNextSaveRef.current = true;
      const nextNodes = doc.nodes as CanvasNode[];
      setNodes(nextNodes);
      setEdges(doc.edges as CanvasEdge[]);
      setWorkflowMeta(doc.workflow);
      setSyncState('saved');
      if (hadNoNodes && nextNodes.length > 0 && !autoFittedInitialNodesRef.current) {
        autoFittedInitialNodesRef.current = true;
        window.requestAnimationFrame(() => {
          const el = viewportRef.current;
          if (el && el.clientWidth > 0 && el.clientHeight > 0) {
            setViewport(fitBoundsViewport(nextNodes, el.clientWidth, el.clientHeight, embedded ? 40 : 72));
          }
        });
      }
      onCanvasSyncedRef.current?.({
        id: doc.id,
        title: doc.title,
        updatedAt: doc.updatedAt,
        nodeCount: doc.nodes.length,
      });
    };
    const refreshFromServer = () => {
      if (!hydratedFromServerRef.current) return;
      fetchCanvas(canvasId)
        .then(result => {
          if (result?.canvas) applyServerDoc(result.canvas);
        })
        .catch(() => undefined);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshFromServer();
    };
    const unsub = openCanvasEvents(canvasId, event => {
      if (event.type === 'canvas:updated') {
        applyServerDoc(event.canvas);
      } else if (event.type === 'canvas:renamed') {
        lastSavedUpdatedAtRef.current = Math.max(lastSavedUpdatedAtRef.current, event.updatedAt);
      } else if (event.type === 'canvas:deleted') {
        onCanvasDeletedRef.current?.(event.id);
      }
    }, undefined, refreshFromServer);
    window.addEventListener('focus', refreshFromServer);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', refreshFromServer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unsub();
    };
  }, [canvasId]);

  useEffect(() => {
    onCanvasStateChangeRef.current?.({ nodes, edges, workflow: workflowMeta });
  }, [nodes, edges, workflowMeta]);

  // Persist canvas state to localStorage + backend (debounced)
  useEffect(() => {
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      if (canvasId === DEFAULT_CANVAS_ID) {
        saveCanvasDemoState({ nodes, edges, viewport });
      }
      return;
    }
    const timer = window.setTimeout(() => {
      if (canvasId === DEFAULT_CANVAS_ID) {
        saveCanvasDemoState({ nodes, edges, viewport });
      }
      if (!hydratedFromServerRef.current) return;
      setSyncState('saving');
      const payloadNodes = normalizeCanvasNodes(nodes);
      saveChainRef.current = saveChainRef.current.then(async () => {
        try {
          const res = await saveCanvas(canvasId, {
            title: canvasTitleRef.current || canvasId,
            nodes: payloadNodes,
            edges,
            viewport,
            baseUpdatedAt: lastSavedUpdatedAtRef.current,
          });
          if (res.conflict) {
            const doc = res.canvas;
            lastSavedUpdatedAtRef.current = doc.updatedAt;
            skipNextSaveRef.current = true;
            setNodes(normalizeCanvasNodes(doc.nodes as CanvasNode[]));
            setEdges(doc.edges as CanvasEdge[]);
            setWorkflowMeta(doc.workflow);
            setSyncState('saved');
            onCanvasSyncedRef.current?.({
              id: doc.id,
              title: doc.title,
              updatedAt: doc.updatedAt,
              nodeCount: doc.nodes.length,
            });
            return;
          }
          lastSavedUpdatedAtRef.current = res.canvas.updatedAt;
          setSyncState('saved');
          onCanvasSyncedRef.current?.({
            id: res.canvas.id,
            title: res.canvas.title,
            updatedAt: res.canvas.updatedAt,
            nodeCount: res.canvas.nodes.length,
          });
        } catch {
          setSyncState('local');
        }
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [canvasId, nodes, edges, viewport]);

  // Cleanup timers and SSE subscriptions on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      genTimersRef.current.forEach(timer => window.clearInterval(timer));
      genTimersRef.current.clear();
      taskUnsubsRef.current.forEach(unsub => unsub());
      taskUnsubsRef.current.clear();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Non-passive wheel handler for smooth cursor-centered zoom and trackpad pan
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.canvas-assets-drawer, .canvas-toolbar, .canvas-selection-bar, .canvas-minimap-wrap, textarea, select')) {
        return;
      }
      const scrollArea = target?.closest('.canvas-gen-scroll') as HTMLElement | null;
      if (scrollArea && scrollArea.scrollHeight > scrollArea.clientHeight + 1) {
        return;
      }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const uiScale = getUiScaleFactor();
      const shouldPan = e.shiftKey || (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaX) > 2);
      if (shouldPan) {
        const dx = (e.shiftKey && e.deltaX === 0 ? -e.deltaY : -e.deltaX) / uiScale;
        const dy = (e.shiftKey && e.deltaX === 0 ? 0 : -e.deltaY) / uiScale;
        setViewport(prev => ({ ...prev, x: prev.x + dx, y: prev.y + dy }));
        return;
      }
      const factor = e.deltaY < 0 ? 1.09 : 0.92;
      setViewport(prev =>
        zoomAroundPoint(
          prev,
          prev.scale * factor,
          (e.clientX - rect.left) / uiScale,
          (e.clientY - rect.top) / uiScale,
        ),
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const getViewportCenterWorld = useCallback((): CanvasPoint => {
    const el = viewportRef.current;
    if (!el) return { x: 400, y: 300 };
    const rect = el.getBoundingClientRect();
    return screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2, rect, viewportStateRef.current);
  }, []);

  const addTextNode = useCallback((at?: CanvasPoint) => {
    const center = at ?? getViewportCenterWorld();
    pushHistory();
    const id = createId('text');
    const node: CanvasNode = {
      id,
      kind: 'text',
      title: t('canvas.note.defaultTitle'),
      x: Math.round(center.x - 130),
      y: Math.round(center.y - 80),
      width: 260,
      height: 160,
      zIndex: nextZIndex(nodesRef.current),
      tone: 'amber',
      content: '',
    };
    setNodes(prev => [...prev, node]);
    setSelectedIds(new Set([id]));
    setSelectedEdgeId(null);
  }, [getViewportCenterWorld, pushHistory, t]);

  const addCustomNode = useCallback((pluginId: string, at?: CanvasPoint, refNodeId?: string) => {
    const plugin = customPluginsByIdRef.current.get(pluginId);
    if (!plugin) {
      showToast(t('canvas.custom.pluginMissing', { id: pluginId }));
      return;
    }
    const refNode = refNodeId ? nodesRef.current.find(n => n.id === refNodeId) : undefined;
    const center = at ?? (refNode
      ? { x: refNode.x + refNode.width + 176, y: refNode.y + refNode.height / 2 }
      : getViewportCenterWorld());
    pushHistory();
    const id = createId('custom');
    const node: CustomCanvasNode = {
      id,
      kind: 'custom',
      pluginId: plugin.id,
      title: localizeText(plugin.title, i18n.language, plugin.id),
      x: Math.round(center.x - 160),
      y: Math.round(center.y - 140),
      width: 320,
      height: 280,
      zIndex: nextZIndex(nodesRef.current),
      params: defaultCustomParams(plugin),
      status: 'idle',
    };
    setNodes(prev => [...prev, node]);
    if (refNode) {
      const refKind = nodeMediaKind(refNode, customPluginsByIdRef.current);
      const slot = plugin.inputs.find(input => input.kind === refKind);
      if (slot && refKind) {
        setEdges(prev => [
          ...prev,
          { id: createId('edge'), sourceId: refNode.id, targetId: id, targetInputId: slot.id, kind: 'reference' },
        ]);
      }
    }
    setSelectedIds(new Set([id]));
    setSelectedEdgeId(null);
  }, [getViewportCenterWorld, i18n.language, pushHistory, showToast, t]);

  const addGeneratorNode = useCallback((at?: CanvasPoint, refNodeId?: string) => {
    const center = at ?? getViewportCenterWorld();
    pushHistory();
    const id = createId('gen');
    const defaultProviderId = providersRef.current[0]?.id ?? 'default';
    const providerList = workflowsByProviderRef.current[defaultProviderId] ?? [];
    const defaultSpec = providerList[0];
    const defaultWorkflowId = defaultSpec?.id ?? 'demo-flux';
    const schema = extractWorkflowSchema(defaultSpec);
    const mode: 'image' | 'video' = isVideoWorkflow(defaultSpec) ? 'video' : 'image';
    const defaultParams = defaultParamValues(schema.params, schema.loraGroups);
    const primaryTextId = schema.textInputs[0]?.id ?? 'prompt';
    const node: GeneratorCanvasNode = {
      id,
      kind: 'generator',
      title: defaultSpec?.name ?? t('canvas.gen.defaultTitle'),
      x: Math.round(center.x - 190),
      y: Math.round(center.y - 190),
      width: 380,
      height: 380,
      zIndex: nextZIndex(nodesRef.current),
      providerId: defaultProviderId,
      workflowId: defaultWorkflowId,
      mode,
      prompt: '',
      textInputs: { [primaryTextId]: '' },
      paramValues: defaultParams,
      paramsExpanded: false,
      model: defaultWorkflowId,
      ratio: inferRatioFromParams(defaultParams, '16:9'),
      status: 'idle',
      progress: 0,
    };
    const outputId = createId('gen-out');
    const outputNode: CanvasNode = {
      id: outputId,
      kind: mode,
      title: t('canvas.media.outputTitle', { title: node.title }),
      ...(node.stage ? { stage: node.stage } : {}),
      x: node.x + node.width + 96,
      y: node.y,
      width: 300,
      height: 232,
      zIndex: node.zIndex + 1,
      url: '',
      takes: [],
      selected: true,
    };
    setNodes(prev => [...prev, node, outputNode]);
    setEdges(prev => [
      ...prev,
      { id: createId('edge'), sourceId: id, targetId: outputId, kind: 'output' },
    ]);
    if (refNodeId) {
      const refNode = nodesRef.current.find(n => n.id === refNodeId);
      const refKind = nodeMediaKind(refNode, customPluginsByIdRef.current);
      const compatibleSlot = refKind ? schema.mediaInputs.find(input => input.kind === refKind) : undefined;
      if (compatibleSlot) {
        setEdges(prev => [
          ...prev,
          { id: createId('edge'), sourceId: refNodeId, targetId: id, targetInputId: compatibleSlot.id, kind: 'reference' },
        ]);
      } else {
        showToast(t('canvas.toast.incompatibleInput'));
      }
    }
    setSelectedIds(new Set([id]));
    setSelectedEdgeId(null);
  }, [getViewportCenterWorld, pushHistory, showToast, t]);

  const addWorkflowGeneratorNode = useCallback((providerId: string, workflowId: string, at?: CanvasPoint) => {
    const center = at ?? getViewportCenterWorld();
    pushHistory();
    const id = createId('gen');
    const spec = (workflowsByProviderRef.current[providerId] ?? []).find(wf => wf.id === workflowId);
    const schema = extractWorkflowSchema(spec);
    const mode: 'image' | 'video' = isVideoWorkflow(spec) ? 'video' : 'image';
    const defaultParams = defaultParamValues(schema.params, schema.loraGroups);
    const primaryTextId = schema.textInputs[0]?.id ?? 'prompt';
    const node: GeneratorCanvasNode = {
      id,
      kind: 'generator',
      title: spec?.name ?? workflowId,
      x: Math.round(center.x - 190),
      y: Math.round(center.y - 120),
      width: 380,
      height: 360,
      zIndex: nextZIndex(nodesRef.current),
      providerId,
      workflowId,
      mode,
      prompt: '',
      textInputs: { [primaryTextId]: '' },
      paramValues: defaultParams,
      paramsExpanded: false,
      model: workflowId,
      ratio: inferRatioFromParams(defaultParams, '16:9'),
      status: 'idle',
      progress: 0,
    };
    const outputId = createId('gen-out');
    const outputNode: CanvasNode = {
      id: outputId,
      kind: mode,
      title: t('canvas.media.outputTitle', { title: node.title }),
      ...(node.stage ? { stage: node.stage } : {}),
      x: node.x + node.width + 96,
      y: node.y,
      width: 300,
      height: 232,
      zIndex: node.zIndex + 1,
      url: '',
      takes: [],
      selected: true,
    };
    setNodes(prev => [...prev, node, outputNode]);
    setEdges(prev => [
      ...prev,
      { id: createId('edge'), sourceId: id, targetId: outputId, kind: 'output' },
    ]);
    setSelectedIds(new Set([id]));
    setSelectedEdgeId(null);
  }, [getViewportCenterWorld, pushHistory, t]);

  const bringNodeToFront = useCallback((nodeId: string) => {
    pushHistory();
    setNodes(prev => {
      const z = nextZIndex(prev);
      return prev.map(n => (n.id === nodeId ? { ...n, zIndex: z } : n));
    });
  }, [pushHistory]);

  const sendNodeToBack = useCallback((nodeId: string) => {
    pushHistory();
    setNodes(prev => {
      const minZ = prev.reduce((min, n) => Math.min(min, n.zIndex), 1);
      return prev.map(n => (n.id === nodeId ? { ...n, zIndex: minZ - 1 } : n));
    });
  }, [pushHistory]);

  const disconnectNodeEdges = useCallback((nodeId: string) => {
    if (!edgesRef.current.some(e => e.sourceId === nodeId || e.targetId === nodeId)) return;
    pushHistory();
    setEdges(prev => prev.filter(e => e.sourceId !== nodeId && e.targetId !== nodeId));
  }, [pushHistory]);

  const handleNodeAutoHeight = useCallback((nodeId: string, height: number) => {
    setNodes(prev => {
      let changed = false;
      const next = prev.map(n => {
        if (n.id !== nodeId || (n.kind !== 'generator' && n.kind !== 'custom')) return n;
        const bounded = Math.min(GENERATOR_NODE_MAX_HEIGHT, Math.max(260, height));
        if (Math.abs(n.height - bounded) <= 1) return n;
        changed = true;
        return { ...n, height: bounded };
      });
      return changed ? next : prev;
    });
  }, []);

  const handleNodeContextMenu = useCallback((e: React.MouseEvent<HTMLElement>, nodeId: string) => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setQuickAdd(null);
    if (!selectedIdsRef.current.has(nodeId)) {
      const next = new Set([nodeId]);
      selectedIdsRef.current = next;
      setSelectedIds(next);
      setSelectedEdgeId(null);
    }
    const uiScale = getUiScaleFactor();
    setContextMenu({
      kind: 'node',
      x: (e.clientX - rect.left) / uiScale,
      y: (e.clientY - rect.top) / uiScale,
      nodeId,
    });
  }, []);

  const addAssetNode = useCallback((payload: AssetDragPayload, at?: CanvasPoint) => {
    const center = at ?? getViewportCenterWorld();
    let x = Math.round(center.x - 140);
    let y = Math.round(center.y - 105);
    if (!at) {
      for (let step = 0; step < 6; step++) {
        const collides = nodesRef.current.some(
          n => Math.abs(n.x - x) < 40 && Math.abs(n.y - y) < 40,
        );
        if (!collides) break;
        x += 36;
        y += 36;
      }
    }
    pushHistory();
    const id = createId(payload.kind);
    const node: CanvasNode = {
      id,
      kind: payload.kind,
      title: payload.filename,
      x,
      y,
      width: 280,
      height: 210,
      zIndex: nextZIndex(nodesRef.current),
      url: payload.url,
      assetId: payload.id,
      generation: payload.generation,
    };
    setNodes(prev => [...prev, node]);
    setSelectedIds(new Set([id]));
    setSelectedEdgeId(null);
  }, [getViewportCenterWorld, pushHistory]);

  const importLocalFiles = useCallback((files: FileList | File[], at?: CanvasPoint) => {
    const list = Array.from(files).filter(f => f.type.startsWith('image/') || f.type.startsWith('video/'));
    if (list.length === 0) return;
    const base = at ?? getViewportCenterWorld();
    void (async () => {
      const created: CanvasNode[] = [];
      let z = nextZIndex(nodesRef.current);

      for (let index = 0; index < list.length; index++) {
        const file = list[index]!;
        const isVideo = file.type.startsWith('video/');
        let url: string;
        if (!isVideo && file.size <= 12 * 1024 * 1024) {
          try {
            url = await readFileAsDataUrl(file);
          } catch {
            url = URL.createObjectURL(file);
          }
        } else {
          url = URL.createObjectURL(file);
        }
        created.push({
          id: createId(isVideo ? 'video' : 'image'),
          kind: isVideo ? 'video' : 'image',
          title: file.name || (isVideo ? t('canvas.kind.video') : t('canvas.kind.image')),
          x: Math.round(base.x - 140 + index * 32),
          y: Math.round(base.y - 105 + index * 32),
          width: 280,
          height: 210,
          zIndex: z++,
          url,
        });
      }

      pushHistory();
      setNodes(prev => [...prev, ...created]);
      setSelectedIds(new Set(created.map(n => n.id)));
      setSelectedEdgeId(null);
      showToast(t('canvas.toast.imported', { count: created.length }));
    })();
  }, [getViewportCenterWorld, pushHistory, showToast, t]);

  const duplicateSelected = useCallback(() => {
    const ids = selectedIdsRef.current;
    if (ids.size === 0) return;
    const toCopy = nodesRef.current.filter(n => ids.has(n.id));
    if (toCopy.length === 0) return;
    pushHistory();
    let z = nextZIndex(nodesRef.current);
    const idMap = new Map<string, string>();
    const copies: CanvasNode[] = toCopy.map(n => {
      const nextId = createId(n.kind);
      idMap.set(n.id, nextId);
      return {
        ...n,
        id: nextId,
        x: n.x + 32,
        y: n.y + 32,
        zIndex: z++,
        ...(n.kind === 'generator'
          ? { status: 'idle' as const, progress: 0 }
          : n.kind === 'custom'
            ? { status: n.status === 'running' ? ('idle' as const) : n.status, error: undefined }
            : {}),
      } as CanvasNode;
    });
    const copiedEdges: CanvasEdge[] = edgesRef.current
      .filter(e => idMap.has(e.sourceId) && idMap.has(e.targetId))
      .map(e => ({
        ...e,
        id: createId('edge'),
        sourceId: idMap.get(e.sourceId)!,
        targetId: idMap.get(e.targetId)!,
      }));

    setNodes(prev => [...prev, ...copies]);
    if (copiedEdges.length > 0) setEdges(prev => [...prev, ...copiedEdges]);
    setSelectedIds(new Set(copies.map(c => c.id)));
  }, [pushHistory]);

  const deleteSelected = useCallback(() => {
    const ids = selectedIdsRef.current;
    const edgeId = selectedEdgeIdRef.current;
    if (ids.size > 0) {
      pushHistory();
      ids.forEach(id => {
        const timer = genTimersRef.current.get(id);
        if (timer) {
          window.clearInterval(timer);
          genTimersRef.current.delete(id);
        }
        const unsub = taskUnsubsRef.current.get(id);
        if (unsub) {
          unsub();
          taskUnsubsRef.current.delete(id);
        }
      });
      setNodes(prev => prev.filter(n => !ids.has(n.id)));
      setEdges(prev => prev.filter(e => !ids.has(e.sourceId) && !ids.has(e.targetId)));
      setSelectedIds(new Set());
      return;
    }
    if (edgeId) {
      pushHistory();
      setEdges(prev => prev.filter(e => e.id !== edgeId));
      setSelectedEdgeId(null);
    }
  }, [pushHistory]);

  const handleFitView = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    setViewport(fitBoundsViewport(nodesRef.current, el.clientWidth, el.clientHeight, 72));
  }, []);

  const handleResetZoom = useCallback(() => {
    const el = viewportRef.current;
    if (!el) {
      setViewport(prev => ({ ...prev, scale: 1 }));
      return;
    }
    setViewport(prev => zoomAroundPoint(prev, 1, el.clientWidth / 2, el.clientHeight / 2));
  }, []);

  const handleZoomStep = useCallback((factor: number) => {
    const el = viewportRef.current;
    if (!el) return;
    setViewport(prev => zoomAroundPoint(prev, prev.scale * factor, el.clientWidth / 2, el.clientHeight / 2));
  }, []);

  const handleResetDemo = useCallback(() => {
    genTimersRef.current.forEach(timer => window.clearInterval(timer));
    genTimersRef.current.clear();
    taskUnsubsRef.current.forEach(unsub => unsub());
    taskUnsubsRef.current.clear();
    const fresh = createInitialDemoState();
    setNodes(fresh.nodes);
    setEdges(fresh.edges);
    setViewport(fresh.viewport);
    setSelectedIds(new Set());
    setSelectedEdgeId(null);
    setHistory({ past: [], future: [] });
    showToast(t('canvas.toast.reset'));
  }, [showToast, t]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!isActive) {
      setSpaceHeld(false);
      return;
    }
    const isCanvasFocused = (target: EventTarget | null) => {
      if (!embedded) return true;
      const el = viewportRef.current;
      if (!el) return false;
      const active = document.activeElement;
      if (active && el.contains(active)) return true;
      return target instanceof Node && el.contains(target);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isCanvasFocused(e.target)) return;
      if (isEditableTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }

      if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (quickAdd) {
          setQuickAdd(null);
          return;
        }
        if (connectingRef.current) {
          setConnecting(null);
          return;
        }
        setSelectedIds(new Set());
        setSelectedEdgeId(null);
        return;
      }

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateSelected();
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedIds(new Set(nodesRef.current.map(n => n.id)));
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        handleResetZoom();
        return;
      }
      if (e.shiftKey && (e.key === '1' || e.code === 'Digit1')) {
        e.preventDefault();
        handleFitView();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIdsRef.current.size > 0 || selectedEdgeIdRef.current) {
          e.preventDefault();
          deleteSelected();
        }
        return;
      }
      if (e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const el = viewportRef.current;
        if (el) {
          setContextMenu(null);
          setQuickAdd({
            x: Math.round(el.clientWidth / 2 - 150),
            y: Math.round(el.clientHeight / 2 - 160),
            world: getViewportCenterWorld(),
          });
        }
        return;
      }
      if (!mod && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'v') setTool('select');
        else if (lower === 'h') setTool('hand');
        else if (lower === 't') addTextNode();
        else if (lower === 'g') addGeneratorNode();
        else if (lower === 'a') setAssetsOpen(open => !open);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [isActive, embedded, addGeneratorNode, addTextNode, contextMenu, deleteSelected, duplicateSelected, getViewportCenterWorld, handleFitView, handleResetZoom, quickAdd, redo, undo]);

  // Clipboard image paste
  useEffect(() => {
    if (!isActive) return;
    const onPaste = (e: ClipboardEvent) => {
      if (embedded) {
        const el = viewportRef.current;
        const active = document.activeElement;
        const inside = Boolean(el && ((active && el.contains(active)) || (e.target instanceof Node && el.contains(e.target))));
        if (!inside) return;
      }
      if (isEditableTarget(e.target)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.some(f => f.type.startsWith('image/') || f.type.startsWith('video/'))) {
        e.preventDefault();
        importLocalFiles(files);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isActive, embedded, importLocalFiles]);

  const handleViewportPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = viewportRef.current;
    if (!el) return;
    const target = e.target as HTMLElement;
    if (embedded && !isEditableTarget(target)) {
      el.focus({ preventScroll: true });
    }
    if (target.closest('.canvas-toolbar, .canvas-selection-bar, .canvas-minimap-wrap, .canvas-assets-drawer, .canvas-context-menu, .canvas-quick-add')) {
      return;
    }
    setContextMenu(null);
    setQuickAdd(null);
    const isPanGesture = e.button === 1 || (e.button === 0 && (spaceHeld || tool === 'hand'));
    if (!isPanGesture) return;
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      originX: viewportStateRef.current.x,
      originY: viewportStateRef.current.y,
    };
  };

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = viewportRef.current;
    if (!el) return;
    const target = e.target as HTMLElement;
    if (target.closest('.canvas-node, .canvas-toolbar, .canvas-selection-bar, .canvas-minimap-wrap, .canvas-assets-drawer, .canvas-context-menu, .canvas-quick-add')) {
      return;
    }

    if (e.button !== 0) return;
    if (target.closest('.canvas-edge-hit')) return;

    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const startWorld = screenToWorld(e.clientX, e.clientY, rect, viewport);
    const uiScale = getUiScaleFactor();
    const startScreen = { x: (e.clientX - rect.left) / uiScale, y: (e.clientY - rect.top) / uiScale };
    const additive = e.shiftKey;
    const baseSelected = additive ? new Set(selectedIds) : new Set<string>();
    if (!additive) {
      const empty = new Set<string>();
      selectedIdsRef.current = empty;
      setSelectedIds(empty);
      setSelectedEdgeId(null);
    }
    dragRef.current = {
      kind: 'marquee',
      startWorld,
      startScreen,
      baseSelected,
      additive,
    };
    if (marqueeElRef.current) {
      marqueeElRef.current.style.display = 'none';
    }
  };

  const handleNodePointerDown = useCallback((e: React.PointerEvent<HTMLElement>, nodeId: string) => {
    const el = viewportRef.current;
    if (!el) return;

    if (e.button === 1 || spaceHeld || tool === 'hand') {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        originX: viewportStateRef.current.x,
        originY: viewportStateRef.current.y,
      };
      return;
    }

    if (e.button !== 0) return;
    e.stopPropagation();

    const currentSelected = selectedIdsRef.current;
    let nextSelected: Set<string>;
    if (e.shiftKey) {
      nextSelected = new Set(currentSelected);
      if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
      else nextSelected.add(nodeId);
    } else if (currentSelected.has(nodeId)) {
      nextSelected = new Set(currentSelected);
    } else {
      nextSelected = new Set([nodeId]);
    }
    setSelectedIds(nextSelected);
    setSelectedEdgeId(null);

    if (!nextSelected.has(nodeId)) return;

    const initialPositions = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const node of nodesRef.current) {
      if (nextSelected.has(node.id)) {
        initialPositions.set(node.id, { x: node.x, y: node.y, width: node.width, height: node.height });
      }
    }

    dragRef.current = {
      kind: 'move',
      startWorld: screenToWorld(e.clientX, e.clientY, el.getBoundingClientRect(), viewportStateRef.current),
      startClientX: e.clientX,
      startClientY: e.clientY,
      pointerId: e.pointerId,
      captured: false,
      movingIds: nextSelected,
      initialPositions,
      beforeSnapshot: cloneSnapshot(nodesRef.current, edgesRef.current),
      moved: false,
    };
  }, [spaceHeld, tool]);

  const handleStartResize = useCallback((e: React.PointerEvent<HTMLButtonElement>, nodeId: string, corner: ResizeCorner) => {
    const el = viewportRef.current;
    const node = nodesRef.current.find(n => n.id === nodeId);
    if (!el || !node || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const isMedia = node.kind === 'image' || node.kind === 'video';
    const mediaBodyH = Math.max(1, node.height - NODE_HEADER_HEIGHT);
    const aspectRatio = isMedia
      ? (node.naturalWidth && node.naturalHeight
          ? node.naturalWidth / node.naturalHeight
          : node.width / mediaBodyH)
      : (node.height > 0 ? node.width / node.height : 1);
    dragRef.current = {
      kind: 'resize',
      nodeId,
      corner,
      startWorld: screenToWorld(e.clientX, e.clientY, el.getBoundingClientRect(), viewportStateRef.current),
      initial: { x: node.x, y: node.y, width: node.width, height: node.height },
      lockRatio: isMedia,
      aspectRatio,
      minW: node.kind === 'generator' ? 340 : node.kind === 'text' ? 200 : 140,
      minH: node.kind === 'generator' ? 260 : node.kind === 'text' ? 120 : 100,
      beforeSnapshot: cloneSnapshot(nodesRef.current, edgesRef.current),
      resized: false,
    };
  }, []);

  const handleStartConnect = useCallback((e: React.PointerEvent<HTMLButtonElement>, sourceId: string) => {
    const el = viewportRef.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const world = screenToWorld(e.clientX, e.clientY, el.getBoundingClientRect(), viewportStateRef.current);
    setConnecting({ sourceId, currentWorld: world, hoveredTargetId: null, hoveredInputId: null });
  }, []);

  const handleCompleteConnectSlot = useCallback((e: React.PointerEvent<HTMLElement>, targetId: string, inputId?: string, portIndex?: number) => {
    const conn = connectingRef.current;
    if (!conn) return;
    e.stopPropagation();
    const sourceNode = nodesRef.current.find(n => n.id === conn.sourceId);
    const targetNode = nodesRef.current.find(n => n.id === targetId);
    setConnecting(null);

    if (!sourceNode || !targetNode || sourceNode.id === targetNode.id) {
      return;
    }

    if (targetNode.kind === 'custom') {
      const plugin = customPluginsByIdRef.current.get(targetNode.pluginId);
      if (!plugin) {
        showToast(t('canvas.custom.pluginMissing', { id: targetNode.pluginId }));
        return;
      }
      if (!nodeHasMediaOutput(sourceNode, customPluginsByIdRef.current)) {
        showToast(t('canvas.custom.sourceNotReady'));
        return;
      }
      const sourceKind = nodeMediaKind(sourceNode, customPluginsByIdRef.current);
      const slot = inputId
        ? plugin.inputs.find(input => input.id === inputId)
        : plugin.inputs.find(input => input.kind === sourceKind);
      if (!slot || !sourceKind || slot.kind !== sourceKind) {
        showToast(t('canvas.toast.incompatibleInput'));
        return;
      }
      pushHistory();
      setEdges(prev => {
        const filtered = slot.multiple
          ? prev
          : prev.filter(edge => !(edge.kind === 'reference' && edge.targetId === targetNode.id && edge.targetInputId === slot.id));
        const exists = filtered.some(
          edge => edge.kind === 'reference' && edge.sourceId === sourceNode.id && edge.targetId === targetNode.id && edge.targetInputId === slot.id,
        );
        if (exists) return filtered;
        return [
          ...filtered,
          { id: createId('edge'), sourceId: sourceNode.id, targetId: targetNode.id, targetInputId: slot.id, kind: 'reference' },
        ];
      });
      showToast(t('canvas.toast.connected'));
      return;
    }
    if (targetNode.kind !== 'generator') return;

    const spec = resolveWorkflowSpec(targetNode.providerId, targetNode.workflowId);
    const schema = extractWorkflowSchema(spec);
    if (schema.mediaInputs.length === 0) {
      showToast(t('canvas.toast.incompatibleInput'));
      return;
    }

    if (!nodeHasMediaOutput(sourceNode, customPluginsByIdRef.current)) {
      showToast(t('canvas.custom.sourceNotReady'));
      return;
    }
    const sourceKind = nodeMediaKind(sourceNode, customPluginsByIdRef.current);
    if (!sourceKind) {
      showToast(t('canvas.toast.incompatibleInput'));
      return;
    }
    let targetSlot = inputId ? schema.mediaInputs.find(item => item.id === inputId) : undefined;
    if (targetSlot) {
      if (targetSlot.kind !== sourceKind) {
        showToast(t('canvas.toast.incompatibleInput'));
        return;
      }
    } else {
      const compatible = schema.mediaInputs.filter(item => item.kind === sourceKind);
      if (compatible.length === 0) {
        showToast(t('canvas.toast.incompatibleInput'));
        return;
      }
      const occupied = new Set(
        edgesRef.current
          .filter(edge => edge.targetId === targetNode.id && edge.kind === 'reference')
          .map(edge => edge.targetInputId)
          .filter((id): id is string => Boolean(id)),
      );
      targetSlot = compatible.find(item => item.type === 'file_list')
        ?? compatible.find(item => !occupied.has(item.id))
        ?? compatible[0]!;
    }

    const isListSlot = targetSlot.type === 'file_list';
    const alreadySame = edgesRef.current.some(
      edge =>
        edge.sourceId === sourceNode.id &&
        edge.targetId === targetNode.id &&
        matchesMediaSlotId(edge.targetInputId, targetSlot!.id, targetSlot!.type) &&
        edge.kind === 'reference',
    );
    if (alreadySame) return;

    if (isListSlot && targetSlot.kind !== sourceKind) {
      showToast(t('canvas.toast.incompatibleInput'));
      return;
    }

    const listEdges = isListSlot
      ? edgesRef.current.filter(
          edge =>
            edge.kind === 'reference' &&
            edge.targetId === targetNode.id &&
            (matchesMediaSlotId(edge.targetInputId, targetSlot!.id, targetSlot!.type) ||
              (!edge.targetInputId && schema.mediaInputs[0]?.id === targetSlot!.id)),
        )
      : [];
    const replaceEdge = isListSlot && portIndex !== undefined && portIndex < listEdges.length
      ? listEdges[portIndex]
      : undefined;

    pushHistory();
    setEdges(prev => {
      if (replaceEdge) {
        return prev.map(edge =>
          edge.id === replaceEdge.id
            ? { ...edge, sourceId: sourceNode.id, targetInputId: targetSlot!.id }
            : edge,
        );
      }
      const filtered = isListSlot
        ? prev
        : prev.filter(
            edge => !(edge.kind === 'reference' && edge.targetId === targetNode.id && edge.targetInputId === targetSlot!.id),
          );
      return [
        ...filtered,
        {
          id: createId('edge'),
          sourceId: sourceNode.id,
          targetId: targetNode.id,
          targetInputId: targetSlot!.id,
          kind: 'reference',
        },
      ];
    });
    showToast(t('canvas.toast.connected'));
  }, [pushHistory, resolveWorkflowSpec, showToast, t]);

  const handleHoverConnectSlot = useCallback((targetId: string | null, inputId: string | null) => {
    setConnecting(prev => {
      if (!prev) return null;
      if (targetId && targetId === prev.sourceId) return prev;
      if (prev.hoveredTargetId === targetId && prev.hoveredInputId === inputId) return prev;
      return { ...prev, hoveredTargetId: targetId, hoveredInputId: inputId };
    });
  }, []);

  const applyWorkflowToNode = useCallback((
    nodeId: string,
    providerId: string,
    spec: WorkflowSpec | undefined,
    fallbackWorkflowId: string,
  ) => {
    const schema = extractWorkflowSchema(spec);
    const nextWorkflowId = spec?.id ?? fallbackWorkflowId;
    const nextParams = defaultParamValues(schema.params, schema.loraGroups);
    const nextMode: 'image' | 'video' = isVideoWorkflow(spec) ? 'video' : 'image';
    const nextPrimaryTextId = schema.textInputs[0]?.id ?? 'prompt';

    setNodes(prev =>
      prev.map(node => {
        if (node.id !== nodeId || node.kind !== 'generator') return node;
        const carryPrompt = node.prompt || Object.values(node.textInputs)[0] || '';
        return {
          ...node,
          providerId,
          workflowId: nextWorkflowId,
          model: nextWorkflowId,
          title: spec?.name ?? node.title,
          mode: nextMode,
          textInputs: { [nextPrimaryTextId]: carryPrompt },
          prompt: carryPrompt,
          paramValues: nextParams,
          ratio: inferRatioFromParams(nextParams, node.ratio),
        };
      }),
    );

    setEdges(prev => {
      const nodeMap = new Map(nodesRef.current.map(n => [n.id, n]));
      const usedSlots = new Set<string>();
      const kept: CanvasEdge[] = [];
      for (const edge of prev) {
        if (edge.targetId !== nodeId || edge.kind !== 'reference') {
          kept.push(edge);
          continue;
        }
        const source = nodeMap.get(edge.sourceId);
        const sourceKind = source?.kind === 'video' ? 'video' : 'image';
        const exact = edge.targetInputId
          ? schema.mediaInputs.find(input => input.id === edge.targetInputId && input.kind === sourceKind && !usedSlots.has(input.id))
          : undefined;
        const fallbackSlot = exact ?? schema.mediaInputs.find(input => input.kind === sourceKind && !usedSlots.has(input.id));
        if (fallbackSlot) {
          usedSlots.add(fallbackSlot.id);
          kept.push({ ...edge, targetInputId: fallbackSlot.id });
        }
      }
      return kept;
    });
  }, []);

  // 旧画布文档里可能残留已下线的本地工作流 ID，加载网关模型后自动迁移到对应模型（保留提示词与同名参数）
  useEffect(() => {
    if (workflows.length === 0) return;
    const specs = new Map(workflows.map(model => [model.id, model]));
    const targets = new Map<string, WorkflowSpec>();
    for (const node of nodes) {
      if (node.kind !== 'generator') continue;
      if (specs.has(node.workflowId)) continue;
      const mapped = LEGACY_WORKFLOW_ALIASES[node.workflowId];
      if (!mapped) continue;
      const spec = specs.get(mapped);
      if (spec) targets.set(node.id, spec);
    }
    if (targets.size === 0) return;

    setNodes(prev =>
      prev.map(node => {
        if (node.kind !== 'generator') return node;
        const spec = targets.get(node.id);
        if (!spec) return node;
        const schema = extractWorkflowSchema(spec);
        const nextParams = defaultParamValues(schema.params, schema.loraGroups);
        for (const param of schema.params) {
          if (node.paramValues?.[param.id] !== undefined) {
            nextParams[param.id] = node.paramValues[param.id];
            continue;
          }
          const legacyKey = Object.keys(node.paramValues ?? {}).find(key => key.startsWith(`${param.id}-`));
          if (legacyKey && node.paramValues?.[legacyKey] !== undefined) {
            nextParams[param.id] = node.paramValues[legacyKey];
          }
        }
        const primaryTextId = schema.textInputs[0]?.id ?? 'prompt';
        const carryPrompt = node.prompt || Object.values(node.textInputs ?? {})[0] || '';
        return {
          ...node,
          providerId: 'default',
          workflowId: spec.id,
          model: spec.id,
          title: spec.name,
          mode: isVideoWorkflow(spec) ? 'video' : 'image',
          textInputs: { ...node.textInputs, [primaryTextId]: carryPrompt },
          prompt: carryPrompt,
          paramValues: nextParams,
          ratio: inferRatioFromParams(nextParams, node.ratio),
        };
      }),
    );
  }, [nodes, workflows]);

  const handleChangeWorkflow = useCallback((nodeId: string, workflowId: string) => {
    const node = nodesRef.current.find(n => n.id === nodeId);
    if (!node || node.kind !== 'generator') return;
    pushHistory();
    const spec = resolveWorkflowSpec(node.providerId, workflowId);
    applyWorkflowToNode(nodeId, node.providerId, spec, workflowId);
  }, [applyWorkflowToNode, pushHistory, resolveWorkflowSpec]);

  const handleChangeProvider = useCallback((nodeId: string, providerId: string) => {
    const node = nodesRef.current.find(n => n.id === nodeId);
    if (!node || node.kind !== 'generator' || node.providerId === providerId) return;
    pushHistory();
    setNodes(prev =>
      prev.map(n => (n.id === nodeId && n.kind === 'generator' ? { ...n, providerId } : n)),
    );
    const cached = workflowsByProviderRef.current[providerId];
    if (cached && cached.length > 0) {
      applyWorkflowToNode(nodeId, providerId, cached[0], cached[0]!.id);
      return;
    }
    void loadProviderWorkflows(providerId).then(list => {
      const latest = nodesRef.current.find(n => n.id === nodeId);
      if (!latest || latest.kind !== 'generator' || latest.providerId !== providerId) return;
      if (list.length > 0) {
        applyWorkflowToNode(nodeId, providerId, list[0], list[0]!.id);
      }
    });
  }, [applyWorkflowToNode, loadProviderWorkflows, pushHistory]);

  const flushPointerMove = useCallback(() => {
    rafIdRef.current = null;
    const ptr = latestPointerRef.current;
    const el = viewportRef.current;
    if (!ptr || !el) return;
    const rect = el.getBoundingClientRect();

    if (connectingRef.current) {
      const currentWorld = screenToWorld(ptr.clientX, ptr.clientY, rect, viewportStateRef.current);
      setConnecting(prev => (prev ? { ...prev, currentWorld } : null));
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'pan') {
      const uiScale = getUiScaleFactor();
      setViewport(prev => ({
        ...prev,
        x: drag.originX + (ptr.clientX - drag.startX) / uiScale,
        y: drag.originY + (ptr.clientY - drag.startY) / uiScale,
      }));
      return;
    }

    const uiScale = getUiScaleFactor();
    const world = screenToWorld(ptr.clientX, ptr.clientY, rect, viewportStateRef.current);

    if (drag.kind === 'marquee') {
      const curScreenX = (ptr.clientX - rect.left) / uiScale;
      const curScreenY = (ptr.clientY - rect.top) / uiScale;
      const left = Math.min(drag.startScreen.x, curScreenX);
      const top = Math.min(drag.startScreen.y, curScreenY);
      const width = Math.abs(curScreenX - drag.startScreen.x);
      const height = Math.abs(curScreenY - drag.startScreen.y);

      const boxEl = marqueeElRef.current;
      if (boxEl) {
        if (width > 2 || height > 2) {
          boxEl.style.display = 'block';
          boxEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
          boxEl.style.width = `${width}px`;
          boxEl.style.height = `${height}px`;
        } else {
          boxEl.style.display = 'none';
        }
      }

      const box = normalizeRect(drag.startWorld, world);
      const next = new Set(drag.baseSelected);
      for (const node of nodesRef.current) {
        if (rectsIntersect(box, node)) next.add(node.id);
      }
      if (!setsEqual(selectedIdsRef.current, next)) {
        selectedIdsRef.current = next;
        setSelectedIds(next);
      }
      return;
    }

    if (drag.kind === 'move') {
      if (!drag.captured) {
        if (Math.hypot(ptr.clientX - drag.startClientX, ptr.clientY - drag.startClientY) <= 3) {
          return;
        }
        try {
          el.setPointerCapture(drag.pointerId);
        } catch {
          /* pointer may already be released */
        }
        drag.captured = true;
      }
      let dx = world.x - drag.startWorld.x;
      let dy = world.y - drag.startWorld.y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;

      if (!ptr.altKey) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        drag.initialPositions.forEach(init => {
          minX = Math.min(minX, init.x + dx);
          minY = Math.min(minY, init.y + dy);
          maxX = Math.max(maxX, init.x + init.width + dx);
          maxY = Math.max(maxY, init.y + init.height + dy);
        });
        const staticNodes = nodesRef.current.filter(n => !drag.movingIds.has(n.id));
        const snap = computeSnapGuides(
          drag.movingIds,
          { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
          staticNodes,
          6 / viewportStateRef.current.scale,
        );
        dx += snap.dx;
        dy += snap.dy;
        setGuides(snap.guides);
      } else {
        setGuides([]);
      }

      setNodes(prev =>
        prev.map(node => {
          const init = drag.initialPositions.get(node.id);
          if (!init) return node;
          return {
            ...node,
            x: Math.round(init.x + dx),
            y: Math.round(init.y + dy),
          };
        }),
      );
      return;
    }

    if (drag.kind === 'resize') {
      const dx = world.x - drag.startWorld.x;
      const dy = world.y - drag.startWorld.y;
      const { initial, corner, minW, minH, aspectRatio } = drag;
      const keepRatio = drag.lockRatio && !ptr.shiftKey;

      let left = initial.x;
      let top = initial.y;
      let right = initial.x + initial.width;
      let bottom = initial.y + initial.height;

      if (corner === 'ne' || corner === 'se') right = initial.x + initial.width + dx;
      else left = initial.x + dx;

      if (corner === 'sw' || corner === 'se') bottom = initial.y + initial.height + dy;
      else top = initial.y + dy;

      let width = Math.max(minW, right - left);
      let height = Math.max(minH, bottom - top);

      if (keepRatio) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          const mediaH = Math.max(minH - NODE_HEADER_HEIGHT, Math.round(width / aspectRatio));
          height = mediaH + NODE_HEADER_HEIGHT;
          width = Math.round(mediaH * aspectRatio);
        } else {
          const mediaH = Math.max(minH - NODE_HEADER_HEIGHT, height - NODE_HEADER_HEIGHT);
          width = Math.max(minW, Math.round(mediaH * aspectRatio));
          height = Math.round(width / aspectRatio) + NODE_HEADER_HEIGHT;
        }
      }

      if (corner === 'nw' || corner === 'sw') left = right - width;
      if (corner === 'nw' || corner === 'ne') top = bottom - height;

      drag.resized = true;
      setNodes(prev =>
        prev.map(n =>
          n.id === drag.nodeId
            ? { ...n, x: Math.round(left), y: Math.round(top), width: Math.round(width), height: Math.round(height) }
            : n,
        ),
      );
    }
  }, []);

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!connectingRef.current && !dragRef.current) return;
    latestPointerRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
    };
    if (rafIdRef.current === null) {
      rafIdRef.current = window.requestAnimationFrame(flushPointerMove);
    }
  };

  const handleViewportPointerUp = () => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    latestPointerRef.current = null;
    if (marqueeElRef.current) {
      marqueeElRef.current.style.display = 'none';
    }
    if (connectingRef.current) {
      setConnecting(null);
    }
    const drag = dragRef.current;
    dragRef.current = null;
    setGuides([]);

    if (!drag) return;
    if (drag.kind === 'move' && drag.moved) {
      pushHistory(drag.beforeSnapshot);
    } else if (drag.kind === 'resize' && drag.resized) {
      pushHistory(drag.beforeSnapshot);
    }
  };

  const handleUpdateNode = useCallback((nodeId: string, patch: Partial<CanvasNode>, recordHistory = false) => {
    if (recordHistory) pushHistory();
    setNodes(prev => prev.map(n => (n.id === nodeId ? ({ ...n, ...patch } as CanvasNode) : n)));
  }, [pushHistory]);

  const handleCopyPrompt = useCallback(() => {
    showToast(t('canvas.toast.promptCopied'));
  }, [showToast, t]);

  const handleAddNodeToContext = useCallback((node: CanvasNode) => {
    if (!onAddNodeToContext) return;
    let asset: SessionAsset | undefined;
    if ((node.kind === 'image' || node.kind === 'video') && !node.pendingTaskId && node.url) {
      asset = {
        kind: node.kind,
        url: node.url,
        name: '',
        filename: node.title,
      };
    } else if (node.kind === 'custom' && node.result?.url) {
      const plugin = customPluginsByIdRef.current.get(node.pluginId);
      if (plugin?.output.kind === 'image' || plugin?.output.kind === 'video') {
        asset = {
          kind: plugin.output.kind,
          url: node.result.url,
          name: '',
          filename: node.title,
        };
      }
    }
    if (!asset) return;
    onAddNodeToContext(asset);
    showToast(t('canvas.toast.addedToContext'));
  }, [onAddNodeToContext, showToast, t]);

  const handleOptimizePrompt = useCallback((
    nodeId: string,
    inputId: string,
    currentText: string,
    fieldLabel?: string,
    isPrimary = false,
  ) => {
    const trimmed = currentText.trim();
    if (!trimmed) return;
    const target = nodesRef.current.find(n => n.id === nodeId);
    if (!target || target.kind !== 'generator') return;

    setOptimizingByNode(prev => {
      const list = prev[nodeId] ?? [];
      if (list.includes(inputId)) return prev;
      return { ...prev, [nodeId]: [...list, inputId] };
    });

    const spec = resolveWorkflowSpec(target.providerId, target.workflowId);
    const schema = extractWorkflowSchema(spec);
    const nodeMap = new Map(nodesRef.current.map(n => [n.id, n]));
    const references = edgesRef.current
      .filter(e => e.targetId === nodeId && e.kind === 'reference')
      .map(edge => {
        const src = nodeMap.get(edge.sourceId);
        const srcKind = nodeMediaKind(src, customPluginsByIdRef.current);
        if (!src || !srcKind || !nodeHasMediaOutput(src, customPluginsByIdRef.current)) return null;
        const slot = edge.targetInputId
          ? schema.mediaInputs.find(item => item.id === edge.targetInputId)
          : undefined;
        return { title: src.title, kind: srcKind, slotLabel: slot?.label };
      })
      .filter((item): item is { title: string; kind: 'image' | 'video'; slotLabel: string | undefined } => Boolean(item));

    void optimizeCanvasPrompt({
      providerId: target.providerId,
      workflowId: schema.isFallback ? undefined : target.workflowId,
      inputId,
      prompt: trimmed,
      fieldLabel,
      references,
    })
      .then(result => {
        pushHistory();
        setNodes(prev =>
          prev.map(n => {
            if (n.id !== nodeId || n.kind !== 'generator') return n;
            const nextTextInputs = { ...n.textInputs, [inputId]: result.prompt };
            return isPrimary
              ? { ...n, textInputs: nextTextInputs, prompt: result.prompt }
              : { ...n, textInputs: nextTextInputs };
          }),
        );
        showToast(t('canvas.toast.promptOptimized'));
      })
      .catch(error => {
        const message = error instanceof Error ? error.message : String(error);
        showToast(t('canvas.toast.optimizeFailed', { error: message }));
      })
      .finally(() => {
        setOptimizingByNode(prev => {
          const list = (prev[nodeId] ?? []).filter(id => id !== inputId);
          if (list.length === 0) {
            const next = { ...prev };
            delete next[nodeId];
            return next;
          }
          return { ...prev, [nodeId]: list };
        });
      });
  }, [pushHistory, resolveWorkflowSpec, showToast, t]);

  const handleUnlinkEdge = useCallback((edgeId: string) => {
    pushHistory();
    setEdges(prev => prev.filter(e => e.id !== edgeId));
  }, [pushHistory]);

  const handlePreview = useCallback((node: CanvasNode) => {
    if (node.kind === 'image') {
      if (!node.url) return;
      setLightboxImage({ url: node.url, alt: node.title, generation: node.generation });
    } else if (node.kind === 'custom') {
      const plugin = customPluginsByIdRef.current.get(node.pluginId);
      const url = typeof node.result?.url === 'string' ? node.result.url : '';
      if (!url || !plugin) return;
      if (plugin.output.kind === 'video') {
        setLightboxVideo({ src: url, name: node.title });
      } else {
        setLightboxImage({ url, alt: node.title });
      }
    } else if (node.kind === 'video') {
      if (!node.url) return;
      setLightboxVideo({ src: node.url, name: node.title, generation: node.generation });
    }
  }, []);

  const handleMediaNaturalSize = useCallback((nodeId: string, width: number, height: number) => {
    setNodes(prev =>
      prev.map(node => {
        if (node.id !== nodeId || (node.kind !== 'image' && node.kind !== 'video')) return node;
        if (node.naturalWidth) return node;
        const ratio = width / height;
        let mediaW: number;
        let mediaH: number;
        if (ratio >= 1) {
          mediaW = 320;
          mediaH = Math.max(100, Math.round(mediaW / ratio));
        } else {
          mediaH = 360;
          mediaW = Math.max(140, Math.round(mediaH * ratio));
        }
        return {
          ...node,
          naturalWidth: width,
          naturalHeight: height,
          width: mediaW,
          height: mediaH + NODE_HEADER_HEIGHT,
        };
      }),
    );
  }, []);

  const handleCancelGenerate = useCallback((nodeId: string) => {
    const timer = genTimersRef.current.get(nodeId);
    if (timer) {
      window.clearInterval(timer);
      genTimersRef.current.delete(nodeId);
    }
    const unsub = taskUnsubsRef.current.get(nodeId);
    if (unsub) {
      unsub();
      taskUnsubsRef.current.delete(nodeId);
    }
    const node = nodesRef.current.find(n => n.id === nodeId);
    if (node && node.kind === 'generator' && node.activeTaskId) {
      void cancelTask(node.activeTaskId).catch(() => undefined);
      showToast(t('canvas.toast.canceled'));
    }
    setNodes(prev =>
      prev.map(n =>
        n.id === nodeId && n.kind === 'generator'
          ? { ...n, status: 'idle', progress: 0, activeTaskId: undefined, error: undefined }
          : n,
      ),
    );
  }, [showToast, t]);

  const handleGenerate = useCallback((nodeId: string) => {
    const target = nodesRef.current.find(n => n.id === nodeId);
    if (!target) return;
    if (target.kind === 'custom') {
      if (target.status === 'running') return;
      const plugin = customPluginsByIdRef.current.get(target.pluginId);
      if (!plugin) {
        showToast(t('canvas.custom.pluginMissing', { id: target.pluginId }));
        return;
      }
      const incoming = edgesRef.current.filter(edge => edge.targetId === nodeId && edge.kind === 'reference');
      const inputIds: Record<string, string> = {};
      for (const edge of incoming) {
        const slotId = edge.targetInputId || (plugin.inputs.length === 1 ? plugin.inputs[0]!.id : '');
        if (slotId && !inputIds[slotId]) inputIds[slotId] = edge.sourceId;
      }
      const missingInput = plugin.inputs.find(input => {
        if (!input.required) return false;
        return !edgeForSlotExists(incoming, input.id, plugin.inputs.length === 1);
      });
      if (missingInput) {
        showToast(t('canvas.toast.missingRequiredInput', {
          label: localizeText(missingInput.label, i18n.language, missingInput.id),
        }));
        return;
      }
      const params = target.params ?? {};
      setNodes(prev =>
        prev.map(n =>
          n.id === nodeId && n.kind === 'custom'
            ? { ...n, status: 'running' as const, error: undefined }
            : n,
        ),
      );
      void (async () => {
        try {
          const response = await runCanvasNode(canvasId, nodeId, { params, inputs: inputIds });
          const output = response.result ?? (response.url
            ? {
                url: response.url,
                assetId: response.assetId,
                naturalWidth: response.width,
                naturalHeight: response.height,
              }
            : undefined);
          if (!output?.url) throw new Error(t('canvas.custom.noOutput'));
          const naturalWidth = output.naturalWidth;
          const naturalHeight = output.naturalHeight;
          setNodes(prev =>
            prev.map(n => {
              if (n.id !== nodeId || n.kind !== 'custom') return n;
              const next: CustomCanvasNode = {
                ...n,
                params,
                result: {
                  url: output.url,
                  ...(output.assetId ? { assetId: output.assetId } : {}),
                  ...(naturalWidth && naturalHeight ? { naturalWidth, naturalHeight } : {}),
                  ...(output.meta ? { meta: output.meta } : {}),
                },
                status: 'done',
                error: undefined,
              };
              if (plugin.output.kind === 'image' && naturalWidth && naturalHeight) {
                const ratio = naturalWidth / Math.max(1, naturalHeight);
                const mediaW = ratio >= 1 ? 320 : Math.max(140, Math.round(360 * ratio));
                const mediaH = ratio >= 1 ? Math.max(100, Math.round(mediaW / ratio)) : 360;
                next.width = mediaW;
                next.height = mediaH + NODE_HEADER_HEIGHT;
              }
              return next;
            }),
          );
          showToast(t('canvas.custom.success', { title: target.title }));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setNodes(prev =>
            prev.map(n =>
              n.id === nodeId && n.kind === 'custom'
                ? { ...n, status: 'idle' as const, error: message }
                : n,
            ),
          );
          showToast(t('canvas.custom.failedWith', { error: message }));
        }
      })();
      return;
    }
    if (target.kind !== 'generator') return;
    if (genTimersRef.current.has(nodeId) || taskUnsubsRef.current.has(nodeId)) return;

    const spec = resolveWorkflowSpec(target.providerId, target.workflowId);
    const schema = extractWorkflowSchema(spec);
    const incoming = edgesRef.current.filter(e => e.targetId === nodeId && e.kind === 'reference');
    const missingReq = schema.mediaInputs.find(input => {
      if (!input.required) return false;
      const connected = incoming.some(
        edge => edge.targetInputId === input.id || (!edge.targetInputId && schema.mediaInputs[0]?.id === input.id),
      );
      return !connected;
    });
    if (missingReq) {
      showToast(t('canvas.toast.missingRequiredInput', { label: missingReq.label }));
      return;
    }

    // Real ComfyUI execution when a mapped WorkflowSpec is active
    if (!schema.isFallback && spec) {
      const effectiveParams = resolveEffectiveParams(schema.params, target.paramValues);
      if (schema.loraGroups.length > 0) {
        effectiveParams.lora_overrides = resolveLoraOverrides(schema.loraGroups, target.paramValues.lora_overrides);
      }
      const primaryTextId = schema.textInputs[0]?.id;
      const primaryPrompt = (primaryTextId ? target.textInputs[primaryTextId] : undefined) ?? target.prompt;
      const ratio = inferRatioFromParams(effectiveParams, target.ratio);

      setNodes(prev =>
        prev.map(n =>
          n.id === nodeId && n.kind === 'generator'
            ? { ...n, status: 'queued', progress: 5, error: undefined }
            : n,
        ),
      );

      void (async () => {
        try {
          const response = await runCanvasNode(canvasId, nodeId);
          setNodes(prev =>
            prev.map(n => {
              if (n.id !== nodeId || n.kind !== 'generator') return n;
              if (n.error) return n;
              if (response.status === 'failed' || response.status === 'canceled') {
                return {
                  ...n,
                  status: 'idle' as const,
                  progress: 0,
                  activeTaskId: undefined,
                  error: response.error || (response.status === 'canceled' ? t('canvas.toast.canceled') : t('canvas.gen.failed')),
                };
              }
              return {
                ...n,
                activeTaskId: response.taskId ?? n.activeTaskId,
                status: response.status === 'running' ? 'running' : 'queued',
                progress: 5,
              };
            }),
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setNodes(prev =>
            prev.map(n =>
              n.id === nodeId && n.kind === 'generator'
                ? { ...n, status: 'idle', progress: 0, activeTaskId: undefined, error: message }
                : n,
            ),
          );
          showToast(t('canvas.toast.generateFailed', { error: message }));
        }
      })();
      return;
    }

    // Fallback Mock execution when no real mapped workflow is active
    const steps = [18, 42, 68, 88, 100];
    let idx = 0;

    setNodes(prev =>
      prev.map(n => (n.id === nodeId && n.kind === 'generator' ? { ...n, status: 'queued', progress: 8, error: undefined } : n)),
    );

    const timer = window.setInterval(() => {
      const progress = steps[idx++];
      if (progress === undefined) {
        window.clearInterval(timer);
        genTimersRef.current.delete(nodeId);
        return;
      }

      if (progress < 100) {
        setNodes(prev =>
          prev.map(n =>
            n.id === nodeId && n.kind === 'generator'
              ? { ...n, status: 'running', progress }
              : n,
          ),
        );
        return;
      }

      window.clearInterval(timer);
      genTimersRef.current.delete(nodeId);

      const genNode = nodesRef.current.find(n => n.id === nodeId);
      if (!genNode || genNode.kind !== 'generator') return;

      const latestSpec = resolveWorkflowSpec(genNode.providerId, genNode.workflowId);
      const latestSchema = extractWorkflowSchema(latestSpec);
      const effectiveParams = resolveEffectiveParams(latestSchema.params, genNode.paramValues);
      if (latestSchema.loraGroups.length > 0) {
        effectiveParams.lora_overrides = resolveLoraOverrides(latestSchema.loraGroups, genNode.paramValues.lora_overrides);
      }
      const primaryTextId = latestSchema.textInputs[0]?.id;
      const primaryPrompt = (primaryTextId ? genNode.textInputs[primaryTextId] : undefined) ?? genNode.prompt;
      const ratio = inferRatioFromParams(effectiveParams, genNode.ratio);
      const outMode: 'image' | 'video' =
        latestSchema.primaryOutput?.kind === 'video' ? 'video' : genNode.mode;
      const providerName =
        providersRef.current.find(p => p.id === genNode.providerId)?.name ?? genNode.providerId;

      const dims = ratioToDimensions(ratio, 300);
      const seed = Math.floor(Date.now() % 100000);
      const existingOutCount = edgesRef.current.filter(e => e.sourceId === nodeId && e.kind === 'output').length;
      const resultUrl = buildMockGeneratedUrl(primaryPrompt, ratio, outMode, seed);
      const naturalDims = ratioToDimensions(ratio, 512);
      const resultTitle = primaryPrompt.trim()
        ? `${primaryPrompt.trim().slice(0, 12)} · #${existingOutCount + 1}`
        : t('canvas.gen.resultTitle', { index: existingOutCount + 1 });
      const resultGeneration = {
        prompt: primaryPrompt || undefined,
        workflowId: genNode.workflowId,
        ratio,
        createdAt: Date.now(),
        params: {
          provider: providerName,
          providerId: genNode.providerId,
          ...effectiveParams,
        },
      };
      const resultTake = {
        id: createId('take'),
        url: resultUrl,
        filename: resultTitle,
        naturalWidth: naturalDims.width,
        naturalHeight: naturalDims.height,
        generation: resultGeneration,
        createdAt: Date.now(),
      };
      const existingOutput = edgesRef.current
        .filter(e => e.kind === 'output' && e.sourceId === nodeId)
        .map(e => nodesRef.current.find(n => n.id === e.targetId))
        .find((n): n is Extract<CanvasNode, { kind: 'image' | 'video' }> => Boolean(n && (n.kind === 'image' || n.kind === 'video')));

      if (existingOutput) {
        const legacyTakes = existingOutput.takes?.length
          ? existingOutput.takes
          : existingOutput.url
            ? [{
                id: existingOutput.activeTakeId || `take-legacy-${existingOutput.id}`,
                url: existingOutput.url,
                ...(existingOutput.assetId ? { assetId: existingOutput.assetId } : {}),
                ...(existingOutput.generation ? { generation: existingOutput.generation } : {}),
                ...(existingOutput.naturalWidth && existingOutput.naturalHeight
                  ? { naturalWidth: existingOutput.naturalWidth, naturalHeight: existingOutput.naturalHeight }
                  : {}),
              }]
            : [];
        const nextTakes = [...legacyTakes, resultTake];
        pushHistory();
        setNodes(prev => prev.map(n => {
          if (n.id === nodeId && n.kind === 'generator') {
            return { ...n, status: 'done' as const, progress: 100 };
          }
          if (n.id === existingOutput.id && (n.kind === 'image' || n.kind === 'video')) {
            return {
              ...n,
              url: resultUrl,
              takes: nextTakes,
              activeTakeId: resultTake.id,
              generation: resultGeneration,
              naturalWidth: naturalDims.width,
              naturalHeight: naturalDims.height,
              selected: true,
              pendingTaskId: undefined,
            };
          }
          return n;
        }));
      } else {
        const resultId = createId('gen-out');
        const dims = ratioToDimensions(ratio, 300);
        const resultNode: CanvasNode = {
          id: resultId,
          kind: 'image',
          title: resultTitle,
          x: genNode.x + genNode.width + 96,
          y: genNode.y + Math.max(0, (genNode.height - dims.height) / 2) + existingOutCount * 42,
          width: dims.width,
          height: dims.height,
          zIndex: nextZIndex(nodesRef.current),
          url: resultUrl,
          takes: [resultTake],
          activeTakeId: resultTake.id,
          naturalWidth: naturalDims.width,
          naturalHeight: naturalDims.height,
          selected: true,
          generation: resultGeneration,
        };
        pushHistory();
        setNodes(prev => [
          ...prev.map(n =>
            n.id === nodeId && n.kind === 'generator'
              ? { ...n, status: 'done' as const, progress: 100 }
              : n,
          ),
          resultNode,
        ]);
        setEdges(prev => [
          ...prev,
          { id: createId('edge'), sourceId: nodeId, targetId: resultId, kind: 'output' },
        ]);
      }
      showToast(t('canvas.toast.generated'));
    }, 380);

    genTimersRef.current.set(nodeId, timer);
  }, [canvasId, i18n.language, pushHistory, resolveWorkflowSpec, showToast, t]);

  const handleAlign = useCallback((action: AlignAction) => {
    pushHistory();
    setNodes(prev => alignOrDistributeNodes(prev, selectedIdsRef.current, action));
  }, [pushHistory]);

  const handleReferenceToGenerator = useCallback((node: CanvasNode) => {
    const center = { x: node.x + node.width + 260, y: node.y + node.height / 2 };
    addGeneratorNode(center, node.id);
  }, [addGeneratorNode]);

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (
      e.dataTransfer.types.includes(CANVAS_ASSET_MIME) ||
      e.dataTransfer.types.includes('Files')
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!dropHover) setDropHover(true);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    setDropHover(false);
    const el = viewportRef.current;
    if (!el) return;
    const world = screenToWorld(e.clientX, e.clientY, el.getBoundingClientRect(), viewportStateRef.current);

    const rawAsset = e.dataTransfer.getData(CANVAS_ASSET_MIME);
    if (rawAsset) {
      e.preventDefault();
      try {
        const payload = JSON.parse(rawAsset) as AssetDragPayload;
        addAssetNode(payload, world);
      } catch {
        /* ignore invalid payload */
      }
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      importLocalFiles(e.dataTransfer.files, world);
    }
  };

  const nodeMap = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);

  const referencesByTarget = useMemo(() => {
    const map = new Map<string, ConnectedReferenceItem[]>();
    for (const edge of edges) {
      if (edge.kind !== 'reference') continue;
      const source = nodeMap.get(edge.sourceId);
      if (!source) continue;
      const list = map.get(edge.targetId) ?? [];
      list.push({ edgeId: edge.id, targetInputId: edge.targetInputId, node: source });
      map.set(edge.targetId, list);
    }
    return map;
  }, [edges, nodeMap]);

  const selectedNodes = useMemo(() => nodes.filter(n => selectedIds.has(n.id)), [nodes, selectedIds]);
  const singleSelected = selectedIds.size === 1;
  const effectiveTool = spaceHeld ? 'hand' : tool;

  const handleSelectTake = useCallback((nodeId: string, takeId?: string) => {
    if (takeId) {
      void selectCanvasTake(canvasId, nodeId, takeId)
        .then(res => {
          if (!res.canvas || res.canvas.updatedAt <= lastSavedUpdatedAtRef.current) return;
          lastSavedUpdatedAtRef.current = res.canvas.updatedAt;
          skipNextSaveRef.current = true;
          setNodes(res.canvas.nodes as CanvasNode[]);
          setEdges(res.canvas.edges as CanvasEdge[]);
          setWorkflowMeta(res.canvas.workflow);
          setSyncState('saved');
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          showToast(t('canvas.toast.takeFailed', { error: message }));
        });
      return;
    }
    // 兼容旧画布：同一生成器下多个输出节点通过 selected 标记采用版本
    const currentEdges = edgesRef.current;
    const outEdge = currentEdges.find(e => e.kind === 'output' && e.targetId === nodeId);
    if (!outEdge) return;
    const siblingIds = new Set(
      currentEdges
        .filter(e => e.kind === 'output' && e.sourceId === outEdge.sourceId)
        .map(e => e.targetId),
    );
    pushHistory();
    setNodes(prev =>
      prev.map(n => {
        if (!siblingIds.has(n.id) || (n.kind !== 'image' && n.kind !== 'video')) return n;
        return { ...n, selected: n.id === nodeId };
      }),
    );
  }, [canvasId, pushHistory, showToast, t]);

  // Handle external focus-stage requests from WorkflowStageBar
  useEffect(() => {
    if (!focusStageRequest || lastFocusNonceRef.current === focusStageRequest.nonce) return;
    lastFocusNonceRef.current = focusStageRequest.nonce;
    const el = viewportRef.current;
    if (!el || nodesRef.current.length === 0) return;
    const stage = focusStageRequest.stage;
    const targetNodes = stage === 'concept' || stage === 'assembly'
      ? nodesRef.current
      : nodesRef.current.filter(n => {
          const inferred = inferNodeStage(n);
          if (stage === 'asset') return inferred === 'asset' || inferred === 'scene';
          return inferred === stage;
        });
    const list = targetNodes.length > 0 ? targetNodes : nodesRef.current;
    setViewport(fitBoundsViewport(list, el.clientWidth, el.clientHeight, embedded ? 40 : 72));
  }, [focusStageRequest, embedded]);

  // Handle external run-stage requests from WorkflowStageBar
  useEffect(() => {
    if (!runStageRequest || lastRunNonceRef.current === runStageRequest.nonce) return;
    lastRunNonceRef.current = runStageRequest.nonce;
    const targetStage = runStageRequest.stage;
    const idleNodes = nodesRef.current.filter(n => {
      if (n.kind !== 'generator' || n.status !== 'idle') return false;
      const inferred = inferNodeStage(n);
      if (targetStage === 'video') return inferred === 'video' || n.mode === 'video';
      return inferred !== 'video' && n.mode !== 'video';
    });
    idleNodes.forEach(n => handleGenerate(n.id));
  }, [runStageRequest, handleGenerate]);

  // Handle external select-take requests from FinalCutPanel
  useEffect(() => {
    if (!selectTakeRequest || lastTakeNonceRef.current === selectTakeRequest.nonce) return;
    lastTakeNonceRef.current = selectTakeRequest.nonce;
    handleSelectTake(selectTakeRequest.nodeId, selectTakeRequest.takeId);
  }, [selectTakeRequest, handleSelectTake]);

  return (
    <section
      className={`canvas-page${embedded ? ' is-embedded' : ''}${dropHover ? ' is-drop-hover' : ''}`}
      aria-label={t('canvas.title')}
    >
      <div
        ref={viewportRef}
        tabIndex={embedded ? -1 : undefined}
        className={`canvas-viewport tool-${effectiveTool}`}
        style={{
          backgroundPosition: `${viewport.x}px ${viewport.y}px`,
          backgroundSize: `${24 * viewport.scale}px ${24 * viewport.scale}px`,
        }}
        onPointerDownCapture={handleViewportPointerDownCapture}
        onMouseDownCapture={e => { if (e.button === 1) e.preventDefault(); }}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
        onPointerCancel={handleViewportPointerUp}
        onDoubleClick={e => {
          const target = e.target as HTMLElement;
          if (target.closest('.canvas-node, .canvas-toolbar, .canvas-selection-bar, .canvas-minimap-wrap, .canvas-assets-drawer, .canvas-context-menu, .canvas-quick-add')) {
            return;
          }
          const el = viewportRef.current;
          if (!el) return;
          const rect = el.getBoundingClientRect();
          const uiScale = getUiScaleFactor();
          setContextMenu(null);
          setQuickAdd({
            x: (e.clientX - rect.left) / uiScale,
            y: (e.clientY - rect.top) / uiScale,
            world: screenToWorld(e.clientX, e.clientY, rect, viewportStateRef.current),
          });
        }}
        onContextMenu={e => {
          const target = e.target as HTMLElement;
          if (
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.closest('.canvas-toolbar, .canvas-selection-bar, .canvas-minimap-wrap, .canvas-assets-drawer, .canvas-context-menu, .canvas-quick-add')
          ) {
            return;
          }
          e.preventDefault();
          const el = viewportRef.current;
          if (!el) return;
          const rect = el.getBoundingClientRect();
          const uiScale = getUiScaleFactor();
          setQuickAdd(null);
          setContextMenu({
            kind: 'canvas',
            x: (e.clientX - rect.left) / uiScale,
            y: (e.clientY - rect.top) / uiScale,
            world: screenToWorld(e.clientX, e.clientY, rect, viewportStateRef.current),
          });
        }}
        onAuxClick={e => { if (e.button === 1) e.preventDefault(); }}
        onDragOver={handleDragOver}
        onDragLeave={() => setDropHover(false)}
        onDrop={handleDrop}
      >
        <div
          className="canvas-world"
          style={{
            transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
          }}
        >
          <svg className="canvas-edges-layer" aria-hidden="true">
            {edges.map(edge => {
              const source = nodeMap.get(edge.sourceId);
              const target = nodeMap.get(edge.targetId);
              if (!source || !target) return null;
              const start = portPosition(source, 'output');
              let end = portPosition(target, 'input');
              if (edge.kind === 'reference' && target.kind === 'generator') {
                const targetList = workflowsByProvider[target.providerId] ?? EMPTY_WORKFLOWS;
                const spec = targetList.find(wf => wf.id === target.workflowId);
                const schema = extractWorkflowSchema(spec);
                if (schema.mediaInputs.length > 0) {
                  const row = referenceEdgeSlotRow(edges, target.id, schema, edge);
                  if (row !== null) end = inputSlotPortPosition(target, row);
                }
              } else if (edge.kind === 'reference' && target.kind === 'custom') {
                const plugin = customPluginsById.get(target.pluginId);
                if (plugin) {
                  const index = Math.max(0, plugin.inputs.findIndex(input => input.id === edge.targetInputId));
                  end = {
                    x: target.x,
                    y: target.y + NODE_HEADER_HEIGHT + 10 + index * 38 + 15,
                  };
                }
              }
              const d = computeEdgePath(start, end);
              const isSelected = selectedEdgeId === edge.id;
              return (
                <g key={edge.id}>
                  <path
                    d={d}
                    className="canvas-edge-hit"
                    onPointerDown={e => {
                      e.stopPropagation();
                      setContextMenu(null);
                      setQuickAdd(null);
                      setSelectedIds(new Set());
                      setSelectedEdgeId(edge.id);
                    }}
                    onContextMenu={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      const el = viewportRef.current;
                      if (!el) return;
                      const rect = el.getBoundingClientRect();
                      const uiScale = getUiScaleFactor();
                      setQuickAdd(null);
                      setSelectedIds(new Set());
                      setSelectedEdgeId(edge.id);
                      selectedEdgeIdRef.current = edge.id;
                      setContextMenu({
                        kind: 'edge',
                        x: (e.clientX - rect.left) / uiScale,
                        y: (e.clientY - rect.top) / uiScale,
                        edgeId: edge.id,
                      });
                    }}
                  />
                  <path
                    d={d}
                    className={`canvas-edge is-${edge.kind}${isSelected ? ' is-selected' : ''}`}
                  />
                </g>
              );
            })}

            {connecting && (() => {
              const source = nodeMap.get(connecting.sourceId);
              if (!source) return null;
              const start = portPosition(source, 'output');
              return (
                <path
                  d={computeEdgePath(start, connecting.currentWorld)}
                  className="canvas-edge is-preview"
                />
              );
            })()}

            {guides.map((guide, index) => (
              guide.orientation === 'vertical' ? (
                <line
                  key={`v-${index}`}
                  x1={guide.position}
                  y1={guide.start}
                  x2={guide.position}
                  y2={guide.end}
                  className="canvas-snap-guide"
                />
              ) : (
                <line
                  key={`h-${index}`}
                  x1={guide.start}
                  y1={guide.position}
                  x2={guide.end}
                  y2={guide.position}
                  className="canvas-snap-guide"
                />
              )
            ))}
          </svg>

          {nodes.map(node => {
            const pWorkflows = node.kind === 'generator' ? (workflowsByProvider[node.providerId] ?? EMPTY_WORKFLOWS) : EMPTY_WORKFLOWS;
            const wfSpec = node.kind === 'generator' ? pWorkflows.find(wf => wf.id === node.workflowId) : undefined;
            const customPlugin = node.kind === 'custom' ? customPluginsById.get(node.pluginId) : undefined;
            const isTarget = connecting?.hoveredTargetId === node.id
              && (node.kind === 'generator' || (node.kind === 'custom' && Boolean(customPlugin)))
              && connecting.sourceId !== node.id;
            return (
              <CanvasNodeCard
                key={node.id}
                node={node}
                selected={selectedIds.has(node.id)}
                showResizeHandles={singleSelected && selectedIds.has(node.id)}
                isConnectionTarget={isTarget}
                isConnectionSource={connecting?.sourceId === node.id}
                hoveredInputId={isTarget ? connecting?.hoveredInputId : null}
                references={referencesByTarget.get(node.id) ?? EMPTY_REFS}
                providers={providers}
                workflowSpec={wfSpec}
                providerWorkflows={pWorkflows}
                customPlugin={customPlugin}
                loadingWorkflows={node.kind === 'generator' ? Boolean(loadingProviders[node.providerId]) : false}
                optimizingInputIds={optimizingByNode[node.id]}
                onNodePointerDown={handleNodePointerDown}
                onStartResize={handleStartResize}
                onStartConnect={handleStartConnect}
                onCompleteConnectSlot={handleCompleteConnectSlot}
                onHoverConnectSlot={handleHoverConnectSlot}
                onChangeProvider={handleChangeProvider}
                onChangeWorkflow={handleChangeWorkflow}
                onOptimizePrompt={handleOptimizePrompt}
                onCopyPrompt={handleCopyPrompt}
                onNodeAutoHeight={handleNodeAutoHeight}
                onNodeContextMenu={handleNodeContextMenu}
                onUpdateNode={handleUpdateNode}
                onPreview={handlePreview}
                onUnlinkEdge={handleUnlinkEdge}
                onGenerate={handleGenerate}
                onCancelGenerate={handleCancelGenerate}
                onMediaNaturalSize={handleMediaNaturalSize}
                canSelectTake={(node.kind === 'image' || node.kind === 'video') && !node.pendingTaskId && edges.some(e => e.kind === 'output' && e.targetId === node.id)}
                onSelectTake={handleSelectTake}
              />
            );
          })}
        </div>

        <div ref={marqueeElRef} className="canvas-marquee" aria-hidden="true" />

        <CanvasAssetsDrawer
          open={assetsOpen}
          onClose={() => setAssetsOpen(false)}
          onAddAsset={payload => addAssetNode(payload)}
        />

        <CanvasSelectionBar
          selectedNodes={selectedNodes}
          onPreview={handlePreview}
          onReferenceToGenerator={handleReferenceToGenerator}
          onAlign={handleAlign}
          onDuplicate={duplicateSelected}
          onDelete={deleteSelected}
        />

        <CanvasToolbar
          tool={effectiveTool}
          onChangeTool={setTool}
          onAddText={() => addTextNode()}
          customPlugins={customPlugins}
          onAddCustomNode={pluginId => addCustomNode(pluginId)}
          onAddGenerator={() => addGeneratorNode()}
          assetsOpen={assetsOpen}
          onToggleAssets={() => setAssetsOpen(open => !open)}
          onUploadFiles={files => importLocalFiles(files)}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          onUndo={undo}
          onRedo={redo}
          onResetDemo={handleResetDemo}
          embedded={embedded}
        />

        <CanvasMinimap
          nodes={nodes}
          selectedIds={selectedIds}
          viewport={viewport}
          viewWidth={viewSize.width}
          viewHeight={viewSize.height}
          onPanToWorldCenter={(wx, wy) =>
            setViewport(prev => ({
              ...prev,
              x: viewSize.width / 2 - wx * prev.scale,
              y: viewSize.height / 2 - wy * prev.scale,
            }))
          }
          onZoomStep={handleZoomStep}
          onResetZoom={handleResetZoom}
          onFitView={handleFitView}
        />

        {quickAdd && (
          <CanvasQuickAddMenu
            position={{ x: quickAdd.x, y: quickAdd.y }}
            viewWidth={viewSize.width}
            viewHeight={viewSize.height}
            providers={providers}
            workflowsByProvider={workflowsByProvider}
            customPlugins={customPlugins}
            onAddWorkflow={(providerId, workflowId) => addWorkflowGeneratorNode(providerId, workflowId, quickAdd.world)}
            onAddGenerator={() => addGeneratorNode(quickAdd.world)}
            onAddCustomNode={pluginId => addCustomNode(pluginId, quickAdd.world)}
            onAddText={() => addTextNode(quickAdd.world)}
            onToggleAssets={() => setAssetsOpen(open => !open)}
            onClose={() => setQuickAdd(null)}
          />
        )}

        {contextMenu && (() => {
          const menuNode = contextMenu.kind === 'node' ? nodeMap.get(contextMenu.nodeId) : undefined;
          const nodeHasEdges = contextMenu.kind === 'node'
            ? edges.some(e => e.sourceId === contextMenu.nodeId || e.targetId === contextMenu.nodeId)
            : false;
          const nodeHasParams = menuNode && menuNode.kind === 'generator'
            ? extractWorkflowSchema((workflowsByProvider[menuNode.providerId] ?? EMPTY_WORKFLOWS).find(wf => wf.id === menuNode.workflowId)).params.length > 0
            : false;
          return (
            <CanvasContextMenu
              x={contextMenu.x}
              y={contextMenu.y}
              viewWidth={viewSize.width}
              viewHeight={viewSize.height}
              kind={contextMenu.kind}
              node={menuNode}
              selectedNodes={contextMenu.kind === 'node' ? nodes.filter(n => selectedIds.has(n.id)) : undefined}
              nodeHasEdges={nodeHasEdges}
              nodeHasParams={nodeHasParams}
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              customPlugins={customPlugins}
              onOpenQuickAdd={() => {
                const world = contextMenu.kind === 'canvas' ? contextMenu.world : getViewportCenterWorld();
                setQuickAdd({ x: contextMenu.x, y: contextMenu.y, world });
              }}
              onAddGenerator={() => addGeneratorNode(contextMenu.kind === 'canvas' ? contextMenu.world : undefined)}
              onAddCustomNode={pluginId => addCustomNode(pluginId, contextMenu.kind === 'canvas' ? contextMenu.world : undefined)}
              onAddText={() => addTextNode(contextMenu.kind === 'canvas' ? contextMenu.world : undefined)}
              onToggleAssets={() => setAssetsOpen(open => !open)}
              onSelectAll={() => setSelectedIds(new Set(nodesRef.current.map(n => n.id)))}
              onFitView={handleFitView}
              onResetZoom={handleResetZoom}
              onUndo={undo}
              onRedo={redo}
              onPreviewNode={handlePreview}
              onReferenceToGenerator={handleReferenceToGenerator}
              onAddNodeToContext={onAddNodeToContext ? handleAddNodeToContext : undefined}
              onGenerateNode={handleGenerate}
              onGenerateNodes={ids => {
                for (const id of ids) handleGenerate(id);
              }}
              onCancelGenerateNode={handleCancelGenerate}
              onToggleNodeParams={id => {
                const target = nodesRef.current.find(n => n.id === id);
                if (target && target.kind === 'generator') {
                  handleUpdateNode(id, { paramsExpanded: !target.paramsExpanded }, false);
                }
              }}
              onDuplicate={duplicateSelected}
              onBringToFront={bringNodeToFront}
              onSendToBack={sendNodeToBack}
              onDisconnectEdges={disconnectNodeEdges}
              onDelete={deleteSelected}
              onClose={() => setContextMenu(null)}
            />
          );
        })()}

        {statusHint && (
          <div className="canvas-toast" role="status">{statusHint}</div>
        )}

        {dropHover && (
          <div className="canvas-drop-overlay">
            <span>{t('canvas.dropHint')}</span>
          </div>
        )}

        <div className="canvas-demo-banner">
          <span className={`canvas-demo-dot is-${syncState}`} />
          <span>{t(`canvas.sync.${syncState}`)}</span>
        </div>
      </div>

      {lightboxImage && createPortal(
        <ImageLightbox
          image={lightboxImage}
          onClose={() => setLightboxImage(null)}
        />,
        document.body,
      )}
      {lightboxVideo && createPortal(
        <VideoLightbox
          src={lightboxVideo.src}
          name={lightboxVideo.name}
          generation={lightboxVideo.generation}
          onClose={() => setLightboxVideo(null)}
        />,
        document.body,
      )}
    </section>
  );
}
