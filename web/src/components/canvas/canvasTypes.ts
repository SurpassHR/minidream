import type { LightboxImage } from '../ImageLightbox';

export interface CanvasViewport {
  x: number;
  y: number;
  scale: number;
}

export type CanvasTool = 'select' | 'hand';

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type TextNoteTone = 'neutral' | 'blue' | 'amber' | 'green';
export const GENERATOR_NODE_MAX_HEIGHT = 560;
export type GeneratorStatus = 'idle' | 'queued' | 'running' | 'done';
export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se';
export type CanvasStageColumn = 'script' | 'asset' | 'scene' | 'video';

export interface CanvasNodeBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  title: string;
  stage?: CanvasStageColumn;
}

export interface CanvasMediaTake {
  id: string;
  url: string;
  assetId?: string;
  filename?: string;
  generation?: LightboxImage['generation'];
  naturalWidth?: number;
  naturalHeight?: number;
  createdAt?: number;
}

export interface ImageCanvasNode extends CanvasNodeBase {
  kind: 'image';
  url: string;
  /** 正在执行的任务 id：该节点为生成中的预览占位节点 */
  pendingTaskId?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  assetId?: string;
  selected?: boolean;
  generation?: LightboxImage['generation'];
  takes?: CanvasMediaTake[];
  activeTakeId?: string;
  viewMode?: 'single' | 'grid';
}

export interface VideoCanvasNode extends CanvasNodeBase {
  kind: 'video';
  url: string;
  /** 正在执行的任务 id：该节点为生成中的预览占位节点 */
  pendingTaskId?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  assetId?: string;
  selected?: boolean;
  generation?: LightboxImage['generation'];
  takes?: CanvasMediaTake[];
  activeTakeId?: string;
  viewMode?: 'single' | 'grid';
}

export interface TextCanvasNode extends CanvasNodeBase {
  kind: 'text';
  content: string;
  tone: TextNoteTone;
}

export interface CustomCanvasNode extends CanvasNodeBase {
  kind: 'custom';
  pluginId: string;
  params: Record<string, unknown>;
  status?: 'idle' | 'running' | 'done' | 'error';
  error?: string;
  result?: {
    url: string;
    assetId?: string;
    naturalWidth?: number;
    naturalHeight?: number;
    meta?: Record<string, unknown>;
  };
}

export interface GeneratorCanvasNode extends CanvasNodeBase {
  kind: 'generator';
  providerId: string;
  workflowId: string;
  mode: 'image' | 'video';
  prompt: string;
  textInputs: Record<string, string>;
  paramValues: Record<string, unknown>;
  paramsExpanded?: boolean;
  model: string;
  ratio: string;
  status: GeneratorStatus;
  progress: number;
  activeTaskId?: string;
  error?: string;
}

export type CanvasNode =
  | ImageCanvasNode
  | VideoCanvasNode
  | TextCanvasNode
  | CustomCanvasNode
  | GeneratorCanvasNode;

export interface CanvasEdge {
  id: string;
  sourceId: string;
  targetId: string;
  targetInputId?: string;
  kind: 'reference' | 'output';
}

export interface CanvasSnapshot {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export interface CanvasPersistedState extends CanvasSnapshot {
  version: 1;
  viewport: CanvasViewport;
}

export interface SnapGuide {
  orientation: 'vertical' | 'horizontal';
  position: number;
  start: number;
  end: number;
}

export type AlignAction =
  | 'left'
  | 'centerH'
  | 'right'
  | 'top'
  | 'centerV'
  | 'bottom'
  | 'distributeH'
  | 'distributeV';

export interface ConnectingState {
  sourceId: string;
  currentWorld: CanvasPoint;
  hoveredTargetId: string | null;
  hoveredInputId: string | null;
}

export interface AssetDragPayload {
  id: string;
  kind: 'image' | 'video';
  url: string;
  filename: string;
  generation?: LightboxImage['generation'];
}
