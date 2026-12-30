import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasCustomNodePlugin, ProviderRecord, WorkflowParam, WorkflowSpec } from '../../api';
import Button from '../Button';
import { VideoPreview } from '../VideoPreview';
import TaskPreview from '../TaskPreview';
import type {
  CanvasMediaTake,
  CanvasNode,
  CustomCanvasNode,
  GeneratorCanvasNode,
  ImageCanvasNode,
  ResizeCorner,
  TextNoteTone,
  VideoCanvasNode,
} from './canvasTypes';
import { localizeText } from './customNodes';
import { extractWorkflowSchema, isVideoWorkflow, matchesMediaSlotId, resolveLoraOverrides } from './canvasWorkflowSchema';

const FALLBACK_MODELS = [
  { id: 'demo-flux', name: 'Flux Demo (Mock)' },
  { id: 'demo-sdxl', name: 'SDXL Demo (Mock)' },
  { id: 'demo-video', name: 'Video Demo (Mock)' },
];

const RATIO_OPTIONS = ['1:1', '16:9', '9:16', '4:3', '3:4'];
const NOTE_TONES: TextNoteTone[] = ['neutral', 'blue', 'amber', 'green'];
const RESIZE_CORNERS: ResizeCorner[] = ['nw', 'ne', 'sw', 'se'];

export interface ConnectedReferenceItem {
  edgeId: string;
  targetInputId?: string;
  node: CanvasNode;
}

interface CanvasNodeCardProps {
  node: CanvasNode;
  selected: boolean;
  showResizeHandles: boolean;
  isConnectionTarget: boolean;
  isConnectionSource: boolean;
  hoveredInputId?: string | null;
  references: ConnectedReferenceItem[];
  providers: ProviderRecord[];
  workflowSpec?: WorkflowSpec;
  providerWorkflows: WorkflowSpec[];
  customPlugin?: CanvasCustomNodePlugin;
  loadingWorkflows?: boolean;
  optimizingInputIds?: string[];
  onNodePointerDown: (e: React.PointerEvent<HTMLElement>, nodeId: string) => void;
  onStartResize: (e: React.PointerEvent<HTMLButtonElement>, nodeId: string, corner: ResizeCorner) => void;
  onStartConnect: (e: React.PointerEvent<HTMLButtonElement>, nodeId: string) => void;
  onCompleteConnectSlot: (e: React.PointerEvent<HTMLElement>, targetId: string, inputId?: string, portIndex?: number) => void;
  onHoverConnectSlot: (targetId: string | null, inputId: string | null) => void;
  onChangeProvider: (nodeId: string, providerId: string) => void;
  onChangeWorkflow: (nodeId: string, workflowId: string) => void;
  onOptimizePrompt: (nodeId: string, inputId: string, currentText: string, fieldLabel?: string, isPrimary?: boolean) => void;
  onCopyPrompt?: () => void;
  onNodeAutoHeight?: (nodeId: string, height: number) => void;
  onNodeContextMenu?: (e: React.MouseEvent<HTMLElement>, nodeId: string) => void;
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNode>, recordHistory?: boolean) => void;
  onPreview: (node: CanvasNode) => void;
  onUnlinkEdge: (edgeId: string) => void;
  onGenerate: (nodeId: string) => void;
  onCancelGenerate: (nodeId: string) => void;
  onMediaNaturalSize: (nodeId: string, width: number, height: number) => void;
  canSelectTake?: boolean;
  onSelectTake?: (nodeId: string, takeId?: string) => void;
}

function resolveNodeTakes(node: ImageCanvasNode | VideoCanvasNode): CanvasMediaTake[] {
  if (Array.isArray(node.takes)) {
    const valid = node.takes.filter(take => take && typeof take.id === 'string' && typeof take.url === 'string' && take.url);
    if (valid.length > 0) return valid;
  }
  if (!node.url) return [];
  return [{
    id: node.activeTakeId || `take-legacy-${node.id}`,
    url: node.url,
    ...(node.assetId ? { assetId: node.assetId } : {}),
    filename: node.title,
    ...(node.generation ? { generation: node.generation } : {}),
    ...(node.naturalWidth && node.naturalHeight
      ? { naturalWidth: node.naturalWidth, naturalHeight: node.naturalHeight }
      : {}),
  }];
}

function resolveActiveTake(
  node: ImageCanvasNode | VideoCanvasNode,
  takes: CanvasMediaTake[],
): CanvasMediaTake | undefined {
  if (takes.length === 0) return undefined;
  return takes.find(take => take.id === node.activeTakeId)
    ?? takes.find(take => take.url === node.url)
    ?? takes[takes.length - 1];
}

function formatParamSummary(params: WorkflowParam[], values: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const p of params) {
    const val = values[p.id] ?? p.default;
    if (val === undefined || val === null || val === '') continue;
    if (Array.isArray(val)) {
      if (val.length > 0) parts.push(`${p.label}:${val.length}`);
    } else if (typeof val === 'boolean') {
      if (val) parts.push(p.label);
    } else {
      const text = String(val);
      parts.push(text.length > 10 ? `${text.slice(0, 10)}…` : text);
    }
    if (parts.length >= 2) break;
  }
  return parts.join(' · ');
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (typeof item === 'string') return [item];
    if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      return [(item as { name: string }).name];
    }
    return [];
  });
}

function CanvasNodeCard({
  node,
  selected,
  showResizeHandles,
  isConnectionTarget,
  isConnectionSource,
  hoveredInputId,
  references,
  providers,
  workflowSpec,
  providerWorkflows,
  customPlugin,
  loadingWorkflows,
  optimizingInputIds,
  onNodePointerDown,
  onStartResize,
  onStartConnect,
  onCompleteConnectSlot,
  onHoverConnectSlot,
  onChangeProvider,
  onChangeWorkflow,
  onOptimizePrompt,
  onCopyPrompt,
  onNodeAutoHeight,
  onNodeContextMenu,
  onUpdateNode,
  onPreview,
  onUnlinkEdge,
  onGenerate,
  onCancelGenerate,
  onMediaNaturalSize,
  canSelectTake = false,
  onSelectTake,
}: CanvasNodeCardProps) {
  const { t, i18n } = useTranslation();
  const articleRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if ((node.kind !== 'generator' && node.kind !== 'custom') || !onNodeAutoHeight) return;
    const el = articleRef.current;
    if (!el) return;
    const report = () => {
      const measured = Math.ceil(el.offsetHeight);
      if (measured > 0 && Math.abs(measured - node.height) > 1) {
        onNodeAutoHeight(node.id, measured);
      }
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [node.kind, node.id, node.height, onNodeAutoHeight]);

  const customHasOutput = node.kind === 'custom' && Boolean(customPlugin) && Boolean(node.result?.url);
  const hasOutputPort = node.kind === 'image' || node.kind === 'video' || node.kind === 'generator' || customHasOutput;
  const isMedia = node.kind === 'image' || node.kind === 'video';
  const mediaTakes = isMedia ? resolveNodeTakes(node) : [];
  const activeTake = isMedia ? resolveActiveTake(node, mediaTakes) : undefined;
  const activeTakeIndex = activeTake ? mediaTakes.findIndex(take => take.id === activeTake.id) : -1;
  const mediaUrl = activeTake?.url ?? (isMedia ? node.url : '');
  const isTakeGridView = isMedia && node.viewMode === 'grid' && mediaTakes.length > 0;

  const renderKindIcon = () => {
    switch (node.kind) {
      case 'image':
        return (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2" y="2.6" width="12" height="10.8" rx="2" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="5.6" cy="6.1" r="1.1" fill="currentColor" />
            <path d="m3 11.4 2.8-2.8 2.1 2.1 2-2 3.1 2.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        );
      case 'video':
        return (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="1.8" y="3.2" width="9.2" height="9.6" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
            <path d="m11 6.5 3.2-1.8v6.6L11 9.5" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
          </svg>
        );
      case 'text':
        return (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 3.5h10M8 3.5v9M5.8 12.5h4.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        );
      case 'custom':
        return customPlugin?.icon === 'frame' ? (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
            <path d="M5.2 2.5v11M10.8 2.5v11M2 6h12M2 10h12" stroke="currentColor" strokeWidth="1.1" />
            <rect x="6.8" y="6.8" width="2.4" height="2.4" rx="0.5" fill="currentColor" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2.2" y="2.2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
            <rect x="8.8" y="2.2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
            <rect x="2.2" y="8.8" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
            <rect x="8.8" y="8.8" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        );
      case 'generator':
        return (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 1.8 9.6 6.4 14.2 8l-4.6 1.6L8 14.2 6.4 9.6 1.8 8l4.6-1.6L8 1.8Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
          </svg>
        );
    }
  };

  const renderBadge = () => {
    if (node.kind === 'image' || node.kind === 'video') {
      if (node.pendingTaskId) return t('canvas.gen.generating');
      if (!mediaUrl) return t('canvas.media.emptyOutput');
      const w = node.naturalWidth ?? Math.round(node.width);
      const h = node.naturalHeight ?? Math.round(node.height);
      return `${w}×${h}`;
    }
    if (node.kind === 'generator') {
      if (node.status === 'queued') return t('canvas.gen.statusQueued');
      if (node.status === 'running') return `${Math.round(node.progress)}%`;
      if (node.error) return t('canvas.gen.failed');
      if (node.status === 'done') return t('canvas.gen.statusDone');
      return t('canvas.gen.statusIdle');
    }
    if (node.kind === 'custom') {
      if (node.status === 'running') {
        return localizeText(customPlugin?.runningLabel, i18n.language, t('canvas.custom.running'));
      }
      if (node.result?.naturalWidth && node.result?.naturalHeight) {
        return `${node.result.naturalWidth}×${node.result.naturalHeight}`;
      }
      if (node.error) return t('canvas.custom.failed');
      return t('canvas.custom.idle');
    }
    return t('canvas.kind.text');
  };

  const isGenerating = node.kind === 'generator' && (node.status === 'queued' || node.status === 'running');

  return (
    <article
      ref={articleRef}
      data-canvas-node-id={node.id}
      className={[
        'canvas-node',
        `is-${node.kind}`,
        node.kind === 'text' ? `tone-${node.tone}` : '',
        ((node.kind === 'generator' || node.kind === 'custom') && node.error && node.status !== 'running') ? 'is-error' : '',
        selected ? 'is-selected' : '',
        isConnectionTarget ? 'is-connect-target' : '',
        isConnectionSource ? 'is-connect-source' : '',
      ].filter(Boolean).join(' ')}
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        ...((node.kind === 'generator' || node.kind === 'custom') ? {} : { height: node.height }),
        zIndex: selected ? node.zIndex + 2000 : node.zIndex,
      }}
      onPointerDown={e => onNodePointerDown(e, node.id)}
      onContextMenu={e => {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onNodeContextMenu?.(e, node.id);
      }}
      onPointerEnter={() => {
        if (node.kind === 'generator') onHoverConnectSlot(node.id, null);
      }}
      onPointerLeave={() => {
        if (node.kind === 'generator') onHoverConnectSlot(null, null);
      }}
      onPointerUp={e => {
        if (node.kind === 'generator') onCompleteConnectSlot(e, node.id);
      }}
    >
      <header className="canvas-node-head">
        <span className="canvas-node-kind">
          {renderKindIcon()}
        </span>
        <span className="canvas-node-title" title={node.title}>
          {node.title}
        </span>
        {node.kind === 'text' && selected && (
          <div className="canvas-note-tones" onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}>
            {NOTE_TONES.map(tone => (
              <button
                key={tone}
                type="button"
                className={`canvas-tone-dot tone-${tone}${node.tone === tone ? ' is-active' : ''}`}
                aria-label={t(`canvas.note.tone.${tone}`)}
                title={t(`canvas.note.tone.${tone}`)}
                onClick={() => onUpdateNode(node.id, { tone }, true)}
              />
            ))}
          </div>
        )}
        {(node.kind === 'image' || node.kind === 'video') && !node.pendingTaskId && canSelectTake && onSelectTake && (
          <button
            type="button"
            className={`canvas-take-btn${node.selected ? ' is-selected-take' : ''}`}
            title={node.selected ? t('canvas.take.selectedHint') : t('canvas.take.selectHint')}
            aria-pressed={Boolean(node.selected)}
            onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
            onClick={e => {
              e.stopPropagation();
              onSelectTake(node.id);
            }}
          >
            {node.selected ? t('canvas.take.selected') : t('canvas.take.select')}
          </button>
        )}
        {(((node.kind === 'image' || node.kind === 'video') && !node.pendingTaskId && Boolean(node.url)) || (node.kind === 'custom' && Boolean(node.result?.url))) && (
          <button
            type="button"
            className="canvas-node-preview-btn"
            title={t('canvas.media.openPreview')}
            aria-label={t('canvas.media.openPreview')}
            onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
            onClick={e => {
              e.stopPropagation();
              onPreview(node);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        <span className="canvas-node-badge">{renderBadge()}</span>
      </header>

      <div className="canvas-node-body">
        {node.kind === 'image' && (
          node.pendingTaskId ? (
            <PendingMediaPreview taskId={node.pendingTaskId} />
          ) : isTakeGridView ? (
            <TakeGridView
              nodeId={node.id}
              kind="image"
              takes={mediaTakes}
              activeTakeId={activeTake?.id}
              onSelectTake={onSelectTake}
            />
          ) : !mediaUrl ? (
            <div className="canvas-media-empty">
              <span>{t('canvas.media.emptyOutput')}</span>
            </div>
          ) : (
            <div
              className="canvas-media-frame"
              onDoubleClick={e => {
                e.stopPropagation();
                onPreview(node);
              }}
              title={t('canvas.media.doubleClickPreview')}
            >
              <img
                src={mediaUrl}
                alt={node.title}
                draggable={false}
                onLoad={e => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0 && !node.naturalWidth) {
                    onMediaNaturalSize(node.id, img.naturalWidth, img.naturalHeight);
                  }
                }}
              />
            </div>
          )
        )}

        {node.kind === 'video' && (
          node.pendingTaskId ? (
            <PendingMediaPreview taskId={node.pendingTaskId} />
          ) : isTakeGridView ? (
            <TakeGridView
              nodeId={node.id}
              kind="video"
              takes={mediaTakes}
              activeTakeId={activeTake?.id}
              onSelectTake={onSelectTake}
            />
          ) : !mediaUrl ? (
            <div className="canvas-media-empty">
              <span>{t('canvas.media.emptyOutput')}</span>
            </div>
          ) : (
            <div
              className="canvas-media-frame"
              onDoubleClick={e => {
                e.stopPropagation();
                onPreview(node);
              }}
              title={t('canvas.media.doubleClickPreview')}
            >
              <VideoPreview
                src={mediaUrl}
                className="canvas-video-el"
                onMediaRatio={(w, h) => {
                  if (!node.naturalWidth) {
                    onMediaNaturalSize(node.id, w, h);
                  }
                }}
              />
            </div>
          )
        )}

        {isMedia && !node.pendingTaskId && mediaTakes.length > 1 && (
          <MediaTakeBar
            index={Math.max(0, activeTakeIndex)}
            total={mediaTakes.length}
            isGridView={node.viewMode === 'grid'}
            onPrev={() => {
              if (activeTakeIndex < 0) return;
              const prev = mediaTakes[(activeTakeIndex - 1 + mediaTakes.length) % mediaTakes.length]!;
              onSelectTake?.(node.id, prev.id);
            }}
            onNext={() => {
              if (activeTakeIndex < 0) return;
              const next = mediaTakes[(activeTakeIndex + 1) % mediaTakes.length]!;
              onSelectTake?.(node.id, next.id);
            }}
            onToggleView={() => onUpdateNode(
              node.id,
              { viewMode: node.viewMode === 'grid' ? 'single' : 'grid' },
              true,
            )}
          />
        )}

        {node.kind === 'text' && (
          <textarea
            className="canvas-note-textarea"
            value={node.content}
            placeholder={t('canvas.note.placeholder')}
            onChange={e => onUpdateNode(node.id, { content: e.target.value }, false)}
            onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
            onWheel={e => e.stopPropagation()}
            onKeyDown={e => e.stopPropagation()}
          />
        )}

        {node.kind === 'custom' && customPlugin && (
          <CustomNodeBody
            node={node}
            plugin={customPlugin}
            references={references}
            hoveredInputId={isConnectionTarget ? hoveredInputId : null}
            onUpdate={patch => onUpdateNode(node.id, patch, false)}
            onCompleteConnectSlot={(e, inputId) => onCompleteConnectSlot(e, node.id, inputId)}
            onHoverConnectSlot={inputId => onHoverConnectSlot(node.id, inputId)}
            onUnlinkEdge={onUnlinkEdge}
            onGenerate={() => onGenerate(node.id)}
          />
        )}

        {node.kind === 'generator' && (
          <GeneratorNodeBody
            node={node}
            references={references}
            providers={providers}
            workflowSpec={workflowSpec}
            providerWorkflows={providerWorkflows}
            loadingWorkflows={loadingWorkflows}
            hoveredInputId={isConnectionTarget ? hoveredInputId : null}
            isGenerating={isGenerating}
            optimizingInputIds={optimizingInputIds}
            onChangeProvider={providerId => onChangeProvider(node.id, providerId)}
            onChangeWorkflow={workflowId => onChangeWorkflow(node.id, workflowId)}
            onHoverConnectSlot={inputId => onHoverConnectSlot(node.id, inputId)}
            onCompleteConnectSlot={(e, inputId, portIndex) => onCompleteConnectSlot(e, node.id, inputId, portIndex)}
            onOptimizePrompt={(inputId, text, fieldLabel, isPrimary) => onOptimizePrompt(node.id, inputId, text, fieldLabel, isPrimary)}
            onCopyPrompt={onCopyPrompt}
            onUpdate={patch => onUpdateNode(node.id, patch, false)}
            onUnlinkEdge={onUnlinkEdge}
            onGenerate={() => onGenerate(node.id)}
            onCancelGenerate={() => onCancelGenerate(node.id)}
          />
        )}
      </div>

      {hasOutputPort && (
        <button
          type="button"
          className="canvas-port canvas-port--output"
          aria-label={t('canvas.port.outputAria')}
          title={t('canvas.port.outputHint')}
          onPointerDown={e => onStartConnect(e, node.id)}
        />
      )}

      {showResizeHandles && RESIZE_CORNERS.map(corner => (
        <button
          key={corner}
          type="button"
          className={`canvas-resize-handle is-${corner}`}
          aria-label={t('canvas.resizeAria')}
          onPointerDown={e => onStartResize(e, node.id, corner)}
        />
      ))}
    </article>
  );
}

function MediaTakeBar({
  index,
  total,
  isGridView,
  onPrev,
  onNext,
  onToggleView,
}: {
  index: number;
  total: number;
  isGridView: boolean;
  onPrev: () => void;
  onNext: () => void;
  onToggleView: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="canvas-take-bar"
      onPointerDown={e => {
        if (e.button !== 1) e.stopPropagation();
      }}
      onDoubleClick={e => e.stopPropagation()}
    >
      <button
        type="button"
        className="canvas-take-nav-btn"
        title={t('canvas.take.prev')}
        aria-label={t('canvas.take.prev')}
        onClick={e => { e.stopPropagation(); onPrev(); }}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M10 3.5 5.5 8 10 12.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <span className="canvas-take-counter">{index + 1}/{total}</span>
      <button
        type="button"
        className="canvas-take-nav-btn"
        title={t('canvas.take.next')}
        aria-label={t('canvas.take.next')}
        onClick={e => { e.stopPropagation(); onNext(); }}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        type="button"
        className={`canvas-take-nav-btn canvas-take-view-btn${isGridView ? ' is-active' : ''}`}
        title={isGridView ? t('canvas.take.singleView') : t('canvas.take.gridView')}
        aria-label={isGridView ? t('canvas.take.singleView') : t('canvas.take.gridView')}
        aria-pressed={isGridView}
        onClick={e => { e.stopPropagation(); onToggleView(); }}
      >
        {isGridView ? (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.4" />
            <path d="M2 10.5h12" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2" y="2.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
            <rect x="9" y="2.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
            <rect x="2" y="8.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
            <rect x="9" y="8.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
          </svg>
        )}
      </button>
    </div>
  );
}

function TakeGridView({
  nodeId,
  kind,
  takes,
  activeTakeId,
  onSelectTake,
}: {
  nodeId: string;
  kind: 'image' | 'video';
  takes: CanvasMediaTake[];
  activeTakeId?: string;
  onSelectTake?: (nodeId: string, takeId?: string) => void;
}) {
  return (
    <div
      className="canvas-take-grid"
      onWheel={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
    >
      {takes.map((take, index) => {
        const active = take.id === activeTakeId;
        return (
          <button
            key={take.id}
            type="button"
            className={`canvas-take-tile${active ? ' is-active' : ''}`}
            title={take.filename || `Take ${index + 1}`}
            aria-pressed={active}
            onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
            onClick={e => {
              e.stopPropagation();
              onSelectTake?.(nodeId, take.id);
            }}
          >
            {kind === 'video' ? (
              <video src={take.url} muted playsInline preload="metadata" />
            ) : (
              <img src={take.url} alt="" draggable={false} />
            )}
            <span className="canvas-take-tile-index">{index + 1}</span>
          </button>
        );
      })}
    </div>
  );
}

function PendingMediaPreview({ taskId }: { taskId: string }) {
  const { t } = useTranslation();
  return (
    <div className="canvas-media-frame canvas-media-pending" title={t('canvas.gen.generating')}>
      <span className="canvas-media-pending-hint">{t('canvas.gen.generating')}</span>
      <TaskPreview taskId={taskId} className="canvas-media-pending-preview" alt="" />
    </div>
  );
}

function CustomFieldRow({
  field,
  value,
  language,
  disabled,
  onChange,
}: {
  field: CanvasCustomNodePlugin['fields'][number];
  value: unknown;
  language: string;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  const [text, setText] = useState(value === undefined || value === null ? '' : String(value));

  useEffect(() => {
    setText(value === undefined || value === null ? '' : String(value));
  }, [value]);

  const label = localizeText(field.label, language, field.id);
  const description = localizeText(field.description, language);

  if (field.type === 'boolean') {
    return (
      <label className="canvas-custom-field-row is-boolean" title={description || label}>
        <input
          type="checkbox"
          checked={value === true}
          disabled={disabled}
          onChange={e => onChange(e.target.checked)}
        />
        <span className="canvas-custom-field-label">{label}</span>
      </label>
    );
  }

  if (field.type === 'select') {
    const options = (field.options ?? []).map(option =>
      typeof option === 'string'
        ? { value: option, label: option }
        : { value: option.value, label: localizeText(option.label, language, option.value) },
    );
    const current = value === undefined || value === null ? String(field.default ?? '') : String(value);
    return (
      <label className="canvas-custom-field-row" title={description || label}>
        <span className="canvas-custom-field-label">{label}</span>
        <select
          className="canvas-custom-field-input"
          value={current}
          disabled={disabled}
          onChange={e => onChange(e.target.value)}
        >
          {current && !options.some(option => option.value === current) && (
            <option value={current}>{current}</option>
          )}
          {options.map(option => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
    );
  }

  if (field.type === 'number') {
    return (
      <label className="canvas-custom-field-row" title={description || label}>
        <span className="canvas-custom-field-label">{label}</span>
        <input
          type="number"
          className="canvas-custom-field-input is-number"
          step={field.step ?? (field.integer ? 1 : 'any')}
          min={field.min}
          max={field.max}
          disabled={disabled}
          value={text}
          placeholder={localizeText(field.placeholder, language)}
          onChange={e => {
            const next = e.target.value;
            setText(next);
            if (next.trim() === '') return;
            const parsed = Number(next);
            if (Number.isFinite(parsed)) onChange(field.integer ? Math.trunc(parsed) : parsed);
          }}
          onBlur={() => {
            const parsed = Number(text);
            if (text.trim() === '' || !Number.isFinite(parsed)) {
              setText(value === undefined || value === null ? String(field.default ?? '') : String(value));
            } else {
              const normalized = field.integer ? Math.trunc(parsed) : parsed;
              setText(String(normalized));
              onChange(normalized);
            }
          }}
        />
      </label>
    );
  }

  return (
    <label className="canvas-custom-field-row is-text" title={description || label}>
      <span className="canvas-custom-field-label">{label}</span>
      <input
        type="text"
        className="canvas-custom-field-input"
        disabled={disabled}
        placeholder={localizeText(field.placeholder, language)}
        value={text}
        onChange={e => {
          setText(e.target.value);
          onChange(e.target.value);
        }}
      />
    </label>
  );
}

function CustomNodeBody({
  node,
  plugin,
  references,
  hoveredInputId,
  onUpdate,
  onCompleteConnectSlot,
  onHoverConnectSlot,
  onUnlinkEdge,
  onGenerate,
}: {
  node: CustomCanvasNode;
  plugin: CanvasCustomNodePlugin;
  references: ConnectedReferenceItem[];
  hoveredInputId?: string | null;
  onUpdate: (patch: Partial<CustomCanvasNode>) => void;
  onCompleteConnectSlot: (e: React.PointerEvent<HTMLElement>, inputId: string) => void;
  onHoverConnectSlot: (inputId: string | null) => void;
  onUnlinkEdge: (edgeId: string) => void;
  onGenerate: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const running = node.status === 'running';
  const resultUrl = typeof node.result?.url === 'string' ? node.result.url : '';
  const description = localizeText(plugin.description, language);

  const updateParam = (fieldId: string, value: unknown) => {
    onUpdate({ params: { ...(node.params ?? {}), [fieldId]: value } });
  };

  return (
    <div
      className="canvas-custom-body"
      onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
      onWheel={e => e.stopPropagation()}
      onKeyDown={e => e.stopPropagation()}
    >
      {plugin.inputs.map(input => {
        const matchedRefs = references.filter(
          ref => ref.targetInputId === input.id || (plugin.inputs.length === 1 && !ref.targetInputId),
        );
        const active = hoveredInputId === input.id || (plugin.inputs.length === 1 && Boolean(hoveredInputId));
        const label = localizeText(input.label, language, input.id);
        return (
          <div
            key={input.id}
            className={`canvas-custom-input-row${active ? ' is-active' : ''}${matchedRefs.length > 0 ? ' is-connected' : ''}`}
            onPointerEnter={() => onHoverConnectSlot(input.id)}
            onPointerLeave={() => onHoverConnectSlot(null)}
            onPointerUp={e => onCompleteConnectSlot(e, input.id)}
          >
            <button
              type="button"
              className={`canvas-slot-port${active ? ' is-active' : ''}${matchedRefs.length > 0 ? ' is-linked' : ''}`}
              aria-label={t('canvas.port.inputAria')}
              title={`${label} (${input.kind})`}
              onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
              onPointerUp={e => onCompleteConnectSlot(e, input.id)}
            />
            <span className="canvas-custom-field-label">
              {label}
              {input.required && <em className="canvas-gen-slot-req">*</em>}
              <small className="canvas-gen-slot-kind">
                {input.kind === 'video' ? t('canvas.kind.video') : t('canvas.kind.image')}
              </small>
            </span>
            {matchedRefs.length > 0 ? (
              <span className="canvas-gen-ref-chips">
                {matchedRefs.map(ref => (
                  <span key={ref.edgeId} className="canvas-gen-ref-chip" title={ref.node.title}>
                    <span className="canvas-gen-ref-label">{ref.node.title}</span>
                    <button
                      type="button"
                      className="canvas-gen-ref-remove"
                      aria-label={t('canvas.gen.unlinkRef')}
                      onClick={() => onUnlinkEdge(ref.edgeId)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </span>
            ) : (
              <span className="canvas-gen-slot-hint">{t('canvas.custom.dropHint')}</span>
            )}
          </div>
        );
      })}

      {plugin.fields.map(field => (
        <CustomFieldRow
          key={field.id}
          field={field}
          value={(node.params ?? {})[field.id] ?? field.default}
          language={language}
          disabled={running}
          onChange={value => updateParam(field.id, value)}
        />
      ))}

      <div className="canvas-custom-preview">
        {resultUrl ? (
          plugin.output.kind === 'video' ? (
            <VideoPreview src={resultUrl} className="canvas-video-el" />
          ) : (
            <img src={resultUrl} alt={node.title} draggable={false} />
          )
        ) : (
          <span className="canvas-custom-empty">
            {description || t('canvas.custom.emptyHint')}
          </span>
        )}
      </div>

      {node.error && !running && (
        <div className="canvas-gen-error" role="alert" title={node.error}>
          {node.error}
        </div>
      )}

      <div className="canvas-gen-footer">
        <Button
          type="button"
          variant="primary"
          size="sm"
          block
          disabled={running}
          onClick={onGenerate}
        >
          {running
            ? localizeText(plugin.runningLabel, language, t('canvas.custom.running'))
            : localizeText(plugin.actionLabel, language, t('canvas.custom.run'))}
        </Button>
      </div>
    </div>
  );
}

function GeneratorNodeBody({
  node,
  references,
  providers,
  workflowSpec,
  providerWorkflows,
  loadingWorkflows,
  hoveredInputId,
  isGenerating,
  optimizingInputIds,
  onChangeProvider,
  onChangeWorkflow,
  onHoverConnectSlot,
  onCompleteConnectSlot,
  onOptimizePrompt,
  onCopyPrompt,
  onUpdate,
  onUnlinkEdge,
  onGenerate,
  onCancelGenerate,
}: {
  node: GeneratorCanvasNode;
  references: ConnectedReferenceItem[];
  providers: ProviderRecord[];
  workflowSpec?: WorkflowSpec;
  providerWorkflows: WorkflowSpec[];
  loadingWorkflows?: boolean;
  hoveredInputId?: string | null;
  isGenerating: boolean;
  optimizingInputIds?: string[];
  onChangeProvider: (providerId: string) => void;
  onChangeWorkflow: (workflowId: string) => void;
  onHoverConnectSlot: (inputId: string | null) => void;
  onCompleteConnectSlot: (e: React.PointerEvent<HTMLElement>, inputId: string, portIndex?: number) => void;
  onOptimizePrompt: (inputId: string, text: string, fieldLabel?: string, isPrimary?: boolean) => void;
  onCopyPrompt?: () => void;
  onUpdate: (patch: Partial<GeneratorCanvasNode>) => void;
  onUnlinkEdge: (edgeId: string) => void;
  onGenerate: () => void;
  onCancelGenerate: () => void;
}) {
  const { t } = useTranslation();
  const schema = useMemo(() => extractWorkflowSchema(workflowSpec), [workflowSpec]);

  const providerList = providers.length > 0
    ? providers
    : [{ id: 'default', name: t('canvas.gen.defaultProvider'), baseUrl: '' }];
  const hasCurrentProvider = providerList.some(p => p.id === node.providerId);
  const currentProviderOptions = hasCurrentProvider
    ? providerList
    : [{ id: node.providerId, name: node.providerId, baseUrl: '' }, ...providerList];
  const currentProvider = currentProviderOptions.find(p => p.id === node.providerId);

  const workflowOptions = providerWorkflows.length > 0
    ? providerWorkflows.map(wf => {
        const prefix = isVideoWorkflow(wf) ? t('canvas.gen.videoPrefix') : t('canvas.gen.imagePrefix');
        return { id: wf.id, name: `${prefix} ${wf.name}` };
      })
    : FALLBACK_MODELS;
  const hasCurrentWorkflow = workflowOptions.some(w => w.id === node.workflowId);
  const currentWorkflowOptions = hasCurrentWorkflow
    ? workflowOptions
    : [{ id: node.workflowId, name: node.workflowId }, ...workflowOptions];

  const paramSummary = useMemo(
    () => formatParamSummary(schema.params, node.paramValues),
    [schema.params, node.paramValues],
  );

  const updateTextInput = (inputId: string, value: string, isPrimary: boolean) => {
    const nextTextInputs = { ...node.textInputs, [inputId]: value };
    onUpdate(isPrimary ? { textInputs: nextTextInputs, prompt: value } : { textInputs: nextTextInputs });
  };

  const updateParamValue = (paramId: string, value: unknown) => {
    onUpdate({ paramValues: { ...node.paramValues, [paramId]: value } });
  };

  const loraOverrides = useMemo(
    () => resolveLoraOverrides(schema.loraGroups, node.paramValues.lora_overrides),
    [schema.loraGroups, node.paramValues.lora_overrides],
  );
  const updateLoraOverride = (nodeId: string, rowKey: string, patch: { enabled?: boolean; strength?: number }) => {
    const next = loraOverrides.map(item =>
      item.node === nodeId && item.row === rowKey ? { ...item, ...patch } : item,
    );
    onUpdate({ paramValues: { ...node.paramValues, lora_overrides: next } });
  };
  const enabledLoraCount = loraOverrides.filter(item => item.enabled).length;
  const totalLoraCount = loraOverrides.length;

  const toggleParamsExpanded = () => {
    if (node.paramsExpanded) {
      onUpdate({ paramsExpanded: false, height: 260 });
    } else {
      onUpdate({ paramsExpanded: true });
    }
  };

  return (
    <div
      className="canvas-gen-body"
      onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
      onWheel={e => e.stopPropagation()}
      onKeyDown={e => e.stopPropagation()}
    >
      <div className="canvas-gen-provider-row">
        <select
          className="canvas-gen-select is-provider"
          value={node.providerId}
          aria-label={t('canvas.gen.providerAria')}
          title={currentProvider?.baseUrl || currentProvider?.name || node.providerId}
          onChange={e => onChangeProvider(e.target.value)}
        >
          {currentProviderOptions.map(provider => (
            <option key={provider.id} value={provider.id} title={provider.baseUrl}>
              {provider.name}
            </option>
          ))}
        </select>
        <select
          className="canvas-gen-select is-workflow"
          value={node.workflowId}
          aria-label={t('canvas.gen.modelAria')}
          disabled={loadingWorkflows}
          onChange={e => onChangeWorkflow(e.target.value)}
        >
          {loadingWorkflows ? (
            <option value={node.workflowId}>{t('canvas.gen.loadingWorkflows')}</option>
          ) : (
            currentWorkflowOptions.map(opt => (
              <option key={opt.id} value={opt.id}>{opt.name}</option>
            ))
          )}
        </select>
      </div>

      <div className="canvas-gen-slots">
        {schema.mediaInputs.length === 0 ? (
          <div className="canvas-gen-slots-empty">{t('canvas.gen.noMediaInputs')}</div>
        ) : (
          schema.mediaInputs.flatMap((input, idx) => {
            const matchedRefs = references.filter(
              ref => matchesMediaSlotId(ref.targetInputId, input.id, input.type) || (idx === 0 && !ref.targetInputId),
            );
            const isSlotHovered = hoveredInputId === input.id;
            const kindLabel = input.kind === 'video' ? t('canvas.kind.video') : t('canvas.kind.image');

            const renderRow = (portIndex: number, matched?: ConnectedReferenceItem) => {
              const rowClass = `canvas-gen-slot-row${isSlotHovered ? ' is-active' : ''}${matched ? ' is-connected' : ''}`;
              const rowKey = input.type === 'file_list' ? `${input.id}-${portIndex}` : input.id;
              const labelText = input.type === 'file_list' ? `${input.label} ${portIndex + 1}` : input.label;
              return (
                <div
                  key={rowKey}
                  className={rowClass}
                  onPointerEnter={() => onHoverConnectSlot(input.id)}
                  onPointerLeave={() => onHoverConnectSlot(null)}
                  onPointerUp={e => onCompleteConnectSlot(e, input.id, portIndex)}
                >
                  <button
                    type="button"
                    className={`canvas-slot-port${isSlotHovered ? ' is-active' : ''}${matched ? ' is-linked' : ''}`}
                    aria-label={t('canvas.port.inputAria')}
                    title={`${labelText} (${input.kind})`}
                    onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}
                    onPointerUp={e => onCompleteConnectSlot(e, input.id, portIndex)}
                  />
                  <span className="canvas-gen-slot-label" title={input.description || labelText}>
                    {labelText}
                    {input.required && (input.type !== 'file_list' || portIndex === 0) && (
                      <em className="canvas-gen-slot-req">*</em>
                    )}
                    <small className="canvas-gen-slot-kind">{kindLabel}</small>
                  </span>
                  {matched ? (
                    <span className="canvas-gen-ref-chips">
                      <span className="canvas-gen-ref-chip" title={`#${portIndex + 1} ${matched.node.title}`}>
                        {input.type === 'file_list' && (
                          <span className="canvas-gen-ref-order">{portIndex + 1}</span>
                        )}
                        {matched.node.kind === 'image' && (
                          <img src={matched.node.url} alt={matched.node.title} draggable={false} />
                        )}
                        <span className="canvas-gen-ref-label">{matched.node.title}</span>
                        <button
                          type="button"
                          className="canvas-gen-ref-remove"
                          aria-label={t('canvas.gen.unlinkRef')}
                          onClick={() => onUnlinkEdge(matched.edgeId)}
                        >
                          ×
                        </button>
                      </span>
                    </span>
                  ) : (
                    <span className="canvas-gen-slot-hint">
                      {input.type === 'file_list' ? t('canvas.gen.slotDropHintMulti') : t('canvas.gen.slotDropHint')}
                    </span>
                  )}
                </div>
              );
            };

            if (input.type === 'file_list') {
              const rows = matchedRefs.map((matched, portIndex) => renderRow(portIndex, matched));
              rows.push(renderRow(matchedRefs.length));
              return rows;
            }
            return [renderRow(0, matchedRefs[0])];
          })
        )}
      </div>

      <div className="canvas-gen-scroll">
        {schema.textInputs.length === 0 ? (
          <PromptTextareaWithActions
            inputId="prompt"
            value={node.prompt}
            nodeWidth={node.width}
            placeholder={t('canvas.gen.promptPlaceholder')}
            className="canvas-gen-prompt"
            optimizing={Boolean(optimizingInputIds?.includes('prompt'))}
            onChange={val => onUpdate({ prompt: val })}
            onOptimize={() => onOptimizePrompt('prompt', node.prompt, 'Prompt', true)}
            onCopy={onCopyPrompt}
          />
        ) : (
          schema.textInputs.map((input, idx) => {
            const isPrimary = idx === 0;
            const value = isPrimary
              ? (node.prompt || node.textInputs[input.id] || '')
              : (node.textInputs[input.id] ?? (typeof input.defaultValue === 'string' ? input.defaultValue : ''));
            return (
              <div key={input.id} className={`canvas-gen-text-field${isPrimary ? ' is-primary' : ''}`}>
                {schema.textInputs.length > 1 && (
                  <label className="canvas-gen-text-label">
                    {input.label}
                    {input.required && <em className="canvas-gen-slot-req">*</em>}
                  </label>
                )}
                <PromptTextareaWithActions
                  inputId={input.id}
                  value={value}
                  nodeWidth={node.width}
                  placeholder={input.description || input.label || t('canvas.gen.promptPlaceholder')}
                  className={`canvas-gen-prompt${isPrimary ? '' : ' is-secondary'}`}
                  optimizing={Boolean(optimizingInputIds?.includes(input.id))}
                  onChange={val => updateTextInput(input.id, val, isPrimary)}
                  onOptimize={() => onOptimizePrompt(input.id, value, input.label, isPrimary)}
                  onCopy={onCopyPrompt}
                />
              </div>
            );
          })
        )}

        {schema.isFallback ? (
          <div className="canvas-gen-fallback-row">
            <div className="canvas-gen-modes" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={node.mode === 'image'}
                className={`canvas-gen-mode-btn${node.mode === 'image' ? ' is-active' : ''}`}
                onClick={() => onUpdate({ mode: 'image' })}
              >
                {t('canvas.kind.image')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={node.mode === 'video'}
                className={`canvas-gen-mode-btn${node.mode === 'video' ? ' is-active' : ''}`}
                onClick={() => onUpdate({ mode: 'video' })}
              >
                {t('canvas.kind.video')}
              </button>
            </div>
            <select
              className="canvas-gen-select is-ratio"
              value={node.ratio}
              aria-label={t('canvas.gen.ratioAria')}
              onChange={e => onUpdate({ ratio: e.target.value })}
            >
              {RATIO_OPTIONS.map(ratio => (
                <option key={ratio} value={ratio}>{ratio}</option>
              ))}
            </select>
            <span className="canvas-gen-demo-tag">{t('canvas.gen.demoTag')}</span>
          </div>
        ) : schema.params.length > 0 ? (
          <div className="canvas-gen-params-section">
            <button
              type="button"
              className="canvas-gen-params-toggle"
              aria-expanded={Boolean(node.paramsExpanded)}
              onClick={toggleParamsExpanded}
            >
              <span className="canvas-gen-params-title">
                <span className={`canvas-gen-chevron${node.paramsExpanded ? ' is-open' : ''}`}>▸</span>
                {t('canvas.gen.paramsTitle', { count: schema.params.length })}
              </span>
              {!node.paramsExpanded && paramSummary && (
                <span className="canvas-gen-params-summary" title={paramSummary}>{paramSummary}</span>
              )}
              <span className={`canvas-gen-demo-tag${schema.isFallback ? '' : ' is-live'}`}>
                {schema.isFallback ? t('canvas.gen.demoTag') : t('canvas.gen.comfyTag')}
              </span>
            </button>

            {node.paramsExpanded && (
              <div className="canvas-gen-params-list">
                {schema.params.map(param => (
                  <GeneratorParamRow
                    key={param.id}
                    param={param}
                    value={node.paramValues[param.id] !== undefined ? node.paramValues[param.id] : param.default}
                    onChange={val => updateParamValue(param.id, val)}
                  />
                ))}
                {schema.loraGroups.length > 0 && (
                  <>
                    <div className="canvas-gen-lora-title">
                      {t('canvas.gen.lorasTitle')}（{enabledLoraCount}/{totalLoraCount}）
                    </div>
                    <div className="canvas-gen-lora-list">
                      {loraOverrides.map(item => (
                        <label key={`${item.node}:${item.row}`} className="canvas-gen-lora-row" title={item.name || item.row}>
                          <input
                            type="checkbox"
                            checked={item.enabled !== false}
                            onChange={e => updateLoraOverride(item.node, item.row, { enabled: e.target.checked })}
                          />
                          <span className="canvas-gen-lora-name">
                            {(item.name || item.row).split('/').pop()}
                          </span>
                          <input
                            type="number"
                            step="0.05"
                            disabled={item.enabled === false}
                            value={item.strength ?? 1}
                            onChange={e => {
                              const parsed = parseFloat(e.target.value);
                              if (Number.isFinite(parsed)) updateLoraOverride(item.node, item.row, { strength: parsed });
                            }}
                          />
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="canvas-gen-meta-row">
            <span className="canvas-gen-refs-empty">{t('canvas.gen.noParams')}</span>
            <span className={`canvas-gen-demo-tag${schema.isFallback ? '' : ' is-live'}`}>
              {schema.isFallback ? t('canvas.gen.demoTag') : t('canvas.gen.comfyTag')}
            </span>
          </div>
        )}
      </div>

      {node.error && !isGenerating && (
        <div className="canvas-gen-error" role="alert" title={node.error}>
          {node.error}
        </div>
      )}

      {isGenerating && (
        <div className="canvas-gen-progress-row">
          <div className="canvas-gen-progress" aria-label={t('canvas.gen.generating')}>
            <div className="canvas-gen-progress-fill" style={{ width: `${Math.max(4, Math.min(100, node.progress))}%` }} />
          </div>
          <span className="canvas-gen-progress-value">{Math.round(Math.max(0, Math.min(100, node.progress)))}%</span>
        </div>
      )}

      <div className="canvas-gen-footer">
        {isGenerating ? (
          <Button
            type="button"
            variant="raised"
            size="sm"
            block
            onClick={onCancelGenerate}
          >
            {t('canvas.gen.cancel')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="sm"
            block
            onClick={onGenerate}
          >
            {schema.isFallback ? t('canvas.gen.runMock') : t('canvas.gen.run')}
          </Button>
        )}
      </div>
    </div>
  );
}

function PromptTextareaWithActions({
  value,
  nodeWidth,
  placeholder,
  className,
  optimizing,
  onChange,
  onOptimize,
  onCopy,
}: {
  inputId: string;
  value: string;
  nodeWidth: number;
  placeholder: string;
  className: string;
  optimizing: boolean;
  onChange: (value: string) => void;
  onOptimize: () => void;
  onCopy?: () => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.max(84, Math.min(360, el.scrollHeight + 2));
    el.style.height = `${next}px`;
  }, [value, nodeWidth]);

  useEffect(() => () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
  }, []);

  const handleCopy = async () => {
    if (!value.trim()) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      onCopy?.();
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore clipboard permission failure */
    }
  };

  return (
    <div className="canvas-gen-prompt-wrap">
      <textarea
        ref={textareaRef}
        className={className}
        value={value}
        placeholder={placeholder}
        onChange={e => onChange(e.target.value)}
      />
      <div className="canvas-gen-prompt-actions" onPointerDown={e => { if (e.button !== 1) e.stopPropagation(); }}>
        <button
          type="button"
          className={`canvas-gen-prompt-btn is-optimize${optimizing ? ' is-loading' : ''}`}
          disabled={optimizing || !value.trim()}
          title={optimizing ? t('canvas.gen.optimizingPrompt') : t('canvas.gen.optimizePrompt')}
          aria-label={optimizing ? t('canvas.gen.optimizingPrompt') : t('canvas.gen.optimizePrompt')}
          onClick={onOptimize}
        >
          {optimizing ? (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.5" />
              <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 1.8 9.35 5.65 13.2 7l-3.85 1.35L8 12.2 6.65 8.35 2.8 7l3.85-1.35L8 1.8ZM12.8 10.6l.55 1.55 1.55.55-1.55.55-.55 1.55-.55-1.55-1.55-.55 1.55-.55.55-1.55Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className={`canvas-gen-prompt-btn is-copy${copied ? ' is-copied' : ''}`}
          disabled={!value.trim()}
          title={copied ? t('canvas.gen.copiedPrompt') : t('canvas.gen.copyPrompt')}
          aria-label={copied ? t('canvas.gen.copiedPrompt') : t('canvas.gen.copyPrompt')}
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m3.5 8.3 3 3 6-6.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="5.4" y="5.4" width="7.8" height="7.8" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
              <path d="M10.4 5.4V4.2a1.4 1.4 0 0 0-1.4-1.4H4.2a1.4 1.4 0 0 0-1.4 1.4V9a1.4 1.4 0 0 0 1.4 1.4h1.2" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}

function NumericParamInput({
  value,
  integer = false,
  min,
  max,
  step,
  onChange,
}: {
  value: unknown;
  integer?: boolean;
  min?: number;
  max?: number;
  step?: number | string;
  onChange: (value: unknown) => void;
}) {
  const [text, setText] = useState(value === undefined || value === null ? '' : String(value));

  useEffect(() => {
    setText(value === undefined || value === null ? '' : String(value));
  }, [value]);

  return (
    <input
      type="number"
      className="canvas-gen-param-input"
      min={min}
      max={max}
      step={step ?? (integer ? 1 : 'any')}
      value={text}
      onChange={e => {
        const raw = e.target.value;
        setText(raw);
        if (raw.trim() === '') return;
        const parsed = integer ? Number.parseInt(raw, 10) : Number.parseFloat(raw);
        if (Number.isFinite(parsed)) onChange(parsed);
      }}
      onBlur={() => {
        const raw = text.trim();
        if (raw === '' || !Number.isFinite(Number(raw))) {
          setText(value === undefined || value === null ? '' : String(value));
        }
      }}
    />
  );
}

function GeneratorParamRow({
  param,
  value,
  onChange,
}: {
  param: WorkflowParam;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const { t } = useTranslation();

  if (param.type === 'BOOLEAN') {
    return (
      <label className="canvas-gen-param-row is-boolean" title={param.description || param.label}>
        <span className="canvas-gen-param-label">{param.label}</span>
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={e => onChange(e.target.checked)}
        />
      </label>
    );
  }

  if (param.type === 'combo') {
    const options = param.options ?? [];
    if (param.multiple) {
      const selected = new Set(asStringArray(value));
      return (
        <div className="canvas-gen-param-row is-multi" title={param.description || param.label}>
          <span className="canvas-gen-param-label">{param.label}</span>
          <div className="canvas-gen-multi-pills">
            {options.length === 0 ? (
              <span className="canvas-gen-refs-empty">—</span>
            ) : (
              options.slice(0, 12).map(opt => {
                const active = selected.has(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    className={`canvas-gen-multi-pill${active ? ' is-active' : ''}`}
                    onClick={() => {
                      const next = new Set(selected);
                      if (active) next.delete(opt);
                      else next.add(opt);
                      onChange(Array.from(next));
                    }}
                  >
                    {opt}
                  </button>
                );
              })
            )}
          </div>
        </div>
      );
    }

    const strVal = typeof value === 'string' ? value : String(value ?? '');
    return (
      <div className="canvas-gen-param-row" title={param.description || param.label}>
        <span className="canvas-gen-param-label">{param.label}</span>
        <select
          className="canvas-gen-param-input"
          value={strVal}
          onChange={e => onChange(e.target.value)}
        >
          {strVal && !options.includes(strVal) && (
            <option value={strVal}>{strVal}</option>
          )}
          {options.map(opt => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
      </div>
    );
  }

  if (param.type === 'SEED') {
    return (
      <div className="canvas-gen-param-row" title={param.description || param.label}>
        <span className="canvas-gen-param-label">{param.label}</span>
        <div className="canvas-gen-seed-wrap">
          <NumericParamInput
            value={value}
            integer
            min={param.min}
            max={param.max}
            onChange={onChange}
          />
          <button
            type="button"
            className="canvas-gen-seed-btn"
            title={t('canvas.gen.randomSeed')}
            aria-label={t('canvas.gen.randomSeed')}
            onClick={() => onChange(Math.floor(Math.random() * 2147483647))}
          >
            ↻
          </button>
        </div>
      </div>
    );
  }

  if (param.type === 'INT' || param.type === 'FLOAT') {
    return (
      <div className="canvas-gen-param-row" title={param.description || param.label}>
        <span className="canvas-gen-param-label">{param.label}</span>
        <NumericParamInput
          value={value}
          integer={param.type === 'INT'}
          min={param.min}
          max={param.max}
          step={param.step ?? (param.type === 'FLOAT' ? 0.1 : 1)}
          onChange={onChange}
        />
      </div>
    );
  }

  return (
    <div className="canvas-gen-param-row" title={param.description || param.label}>
      <span className="canvas-gen-param-label">{param.label}</span>
      <input
        type="text"
        className="canvas-gen-param-input"
        value={typeof value === 'string' ? value : String(value ?? '')}
        onChange={e => onChange(e.target.value)}
      />
    </div>
  );
}

export default memo(CanvasNodeCard);
