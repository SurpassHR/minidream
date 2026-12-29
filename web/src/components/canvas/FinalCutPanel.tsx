import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  addDraftToAssets,
  exportCanvasVideo,
  openDraftLocation,
  type CanvasFinalCutRecord,
  type CanvasWorkflowMeta,
} from '../../api';
import Button from '../Button';
import VideoLightbox from '../VideoLightbox';
import type { CanvasEdge, CanvasNode, VideoCanvasNode } from './canvasTypes';
import { inferNodeStage } from './WorkflowStageBar';

interface ShotGroup {
  id: string;
  title: string;
  takes: VideoCanvasNode[];
  activeTake: VideoCanvasNode;
}

interface FinalCutPanelProps {
  canvasId: string | null;
  canvasTitle: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  workflow?: CanvasWorkflowMeta;
  onSelectTake: (nodeId: string) => void;
  onUpdateShotOrder: (shotOrder: string[]) => void;
  onFinalCutExported?: (finalCut: CanvasFinalCutRecord) => void;
  onOpenWorkflow: () => void;
}

export default function FinalCutPanel({
  canvasId,
  canvasTitle,
  nodes,
  edges,
  workflow,
  onSelectTake,
  onUpdateShotOrder,
  onFinalCutExported,
  onOpenWorkflow,
}: FinalCutPanelProps) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [playingIdx, setPlayingIdx] = useState(0);
  const [isSequencePlaying, setIsSequencePlaying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [assetAddedId, setAssetAddedId] = useState<string | null>(null);
  const [lightboxVideo, setLightboxVideo] = useState<{ src: string; name: string } | null>(null);

  const shotGroups = useMemo<ShotGroup[]>(() => {
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const outputsByGen = new Map<string, VideoCanvasNode[]>();
    const claimedVideoIds = new Set<string>();

    for (const edge of edges) {
      if (edge.kind !== 'output') continue;
      const target = nodeMap.get(edge.targetId);
      if (!target || target.kind !== 'video') continue;
      const list = outputsByGen.get(edge.sourceId) ?? [];
      list.push(target);
      outputsByGen.set(edge.sourceId, list);
      claimedVideoIds.add(target.id);
    }

    const groups: Array<ShotGroup & { sortY: number }> = [];
    for (const node of nodes) {
      if (node.kind !== 'generator') continue;
      const stage = inferNodeStage(node);
      const takes = outputsByGen.get(node.id) ?? [];
      if (takes.length === 0 && stage !== 'video' && node.mode !== 'video') continue;
      if (takes.length === 0) continue;
      const activeTake = takes.find(v => v.selected === true) ?? takes[takes.length - 1]!;
      groups.push({
        id: node.id,
        title: node.title,
        takes,
        activeTake,
        sortY: node.y,
      });
    }

    for (const node of nodes) {
      if (node.kind !== 'video' || claimedVideoIds.has(node.id)) continue;
      groups.push({
        id: node.id,
        title: node.title,
        takes: [node],
        activeTake: node,
        sortY: node.y,
      });
    }

    const savedOrder = workflow?.shotOrder ?? [];
    const orderIndex = new Map<string, number>();
    savedOrder.forEach((id, idx) => orderIndex.set(id, idx));

    const getOrderKey = (g: ShotGroup) => {
      if (orderIndex.has(g.activeTake.id)) return orderIndex.get(g.activeTake.id)!;
      for (const take of g.takes) {
        if (orderIndex.has(take.id)) return orderIndex.get(take.id)!;
      }
      if (orderIndex.has(g.id)) return orderIndex.get(g.id)!;
      return Number.MAX_SAFE_INTEGER;
    };

    groups.sort((a, b) => {
      const ka = getOrderKey(a);
      const kb = getOrderKey(b);
      if (ka !== kb) return ka - kb;
      return a.sortY - b.sortY;
    });

    return groups.map(({ sortY: _sortY, ...rest }) => rest);
  }, [nodes, edges, workflow?.shotOrder]);

  const includedGroups = useMemo(
    () => shotGroups.filter(g => !excludedIds.has(g.id)),
    [shotGroups, excludedIds],
  );

  useEffect(() => {
    if (playingIdx >= includedGroups.length) {
      setPlayingIdx(0);
    }
  }, [includedGroups.length, playingIdx]);

  const activeClip = includedGroups[playingIdx]?.activeTake ?? null;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !activeClip) return;
    if (isSequencePlaying) {
      el.currentTime = 0;
      void el.play().catch(() => setIsSequencePlaying(false));
    }
  }, [activeClip?.id, isSequencePlaying]);

  const handleToggleInclude = (groupId: string) => {
    setExcludedIds(prev => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= shotGroups.length) return;
    const reordered = [...shotGroups];
    const [moved] = reordered.splice(index, 1);
    if (!moved) return;
    reordered.splice(targetIdx, 0, moved);
    onUpdateShotOrder(reordered.map(g => g.activeTake.id));
  };

  const handleToggleSequencePlay = () => {
    if (includedGroups.length === 0) return;
    const el = videoRef.current;
    if (isSequencePlaying) {
      el?.pause();
      setIsSequencePlaying(false);
    } else {
      if (!el) return;
      setIsSequencePlaying(true);
      void el.play().catch(() => setIsSequencePlaying(false));
    }
  };

  const handleVideoEnded = () => {
    if (!isSequencePlaying) return;
    if (playingIdx + 1 < includedGroups.length) {
      setPlayingIdx(playingIdx + 1);
    } else {
      setIsSequencePlaying(false);
      setPlayingIdx(0);
    }
  };

  const handleExport = async () => {
    if (!canvasId || includedGroups.length === 0 || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const clipIds = includedGroups.map(g => g.activeTake.id);
      const res = await exportCanvasVideo(canvasId, clipIds, canvasTitle);
      onFinalCutExported?.(res.finalCut);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : t('finalCut.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const handleAddToAssets = async (draftId: string) => {
    try {
      await addDraftToAssets(draftId);
      setAssetAddedId(draftId);
    } catch {
      /* ignore */
    }
  };

  if (!canvasId || shotGroups.length === 0) {
    return (
      <div className="final-cut-empty">
        <div className="final-cut-empty-icon" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10 9.5v5l4.5-2.5L10 9.5Z" fill="currentColor" />
          </svg>
        </div>
        <p className="final-cut-empty-title">{t('finalCut.emptyTitle')}</p>
        <p className="final-cut-empty-desc">{t('finalCut.emptyDesc')}</p>
        <Button type="button" variant="raised" size="sm" onClick={onOpenWorkflow}>
          {t('finalCut.backToWorkflow')}
        </Button>
      </div>
    );
  }

  const finalCut = workflow?.finalCut;

  return (
    <div className="final-cut-panel">
      <div className="final-cut-player-card">
        <div className="final-cut-player-wrap">
          {activeClip ? (
            <video
              ref={videoRef}
              key={activeClip.url}
              src={activeClip.url}
              controls
              playsInline
              className="final-cut-video"
              onEnded={handleVideoEnded}
              onPause={() => setIsSequencePlaying(false)}
            />
          ) : (
            <div className="final-cut-player-placeholder">{t('finalCut.noClipSelected')}</div>
          )}
        </div>
        <div className="final-cut-player-controls">
          <Button
            type="button"
            variant="raised"
            size="sm"
            disabled={includedGroups.length === 0}
            onClick={handleToggleSequencePlay}
          >
            {isSequencePlaying ? t('finalCut.pauseSequence') : t('finalCut.playSequence')}
          </Button>
          <span className="final-cut-clip-indicator">
            {includedGroups.length > 0
              ? t('finalCut.clipProgress', {
                  current: playingIdx + 1,
                  total: includedGroups.length,
                })
              : t('finalCut.noneIncluded')}
          </span>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={includedGroups.length === 0 || exporting}
            onClick={() => void handleExport()}
          >
            {exporting ? t('finalCut.exporting') : t('finalCut.exportBtn')}
          </Button>
        </div>
        {includedGroups.length > 0 && (
          <div className="final-cut-segments" role="tablist" aria-label={t('finalCut.segmentsAria')}>
            {includedGroups.map((group, idx) => (
              <button
                key={group.id}
                type="button"
                role="tab"
                aria-selected={idx === playingIdx}
                className={`final-cut-segment${idx === playingIdx ? ' is-active' : ''}`}
                onClick={() => setPlayingIdx(idx)}
                title={group.title}
              >
                {t('finalCut.shotLabel', { index: idx + 1 })}
              </button>
            ))}
          </div>
        )}
        {exportError && (
          <div className="final-cut-error" role="alert">
            {exportError}
          </div>
        )}
      </div>

      <div className="final-cut-list-head">
        <span>{t('finalCut.shotsTitle')}</span>
        <span className="final-cut-list-count">{includedGroups.length}/{shotGroups.length}</span>
      </div>

      <div className="final-cut-list">
        {shotGroups.map((group, idx) => {
          const included = !excludedIds.has(group.id);
          const includedPos = includedGroups.findIndex(g => g.id === group.id);
          const isPlaying = included && includedPos === playingIdx;
          return (
            <div
              key={group.id}
              className={`final-cut-item${included ? '' : ' is-excluded'}${isPlaying ? ' is-active' : ''}`}
            >
              <label className="final-cut-check">
                <input
                  type="checkbox"
                  checked={included}
                  onChange={() => handleToggleInclude(group.id)}
                />
              </label>
              <div className="final-cut-item-main">
                <div className="final-cut-item-title">
                  <span className="final-cut-item-idx">#{idx + 1}</span>
                  <span title={group.title}>{group.title}</span>
                </div>
                {group.takes.length > 1 && (
                  <div className="final-cut-takes">
                    {group.takes.map((take, tIdx) => {
                      const active = take.id === group.activeTake.id;
                      return (
                        <button
                          key={take.id}
                          type="button"
                          className={`final-cut-take-chip${active ? ' is-active' : ''}`}
                          onClick={() => onSelectTake(take.id)}
                        >
                          {t('finalCut.takeLabel', { index: tIdx + 1 })}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="final-cut-item-actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={idx === 0}
                  onClick={() => handleMove(idx, -1)}
                  title={t('finalCut.moveUp')}
                  aria-label={t('finalCut.moveUp')}
                >
                  ↑
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={idx === shotGroups.length - 1}
                  onClick={() => handleMove(idx, 1)}
                  title={t('finalCut.moveDown')}
                  aria-label={t('finalCut.moveDown')}
                >
                  ↓
                </Button>
                {included && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (includedPos >= 0) {
                        setPlayingIdx(includedPos);
                        setIsSequencePlaying(true);
                      }
                    }}
                  >
                    {t('finalCut.preview')}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {finalCut && (
        <div className="final-cut-result-card">
          <div className="final-cut-result-head">
            <span className="final-cut-result-badge">{t('finalCut.latestOutput')}</span>
            <span className="final-cut-result-meta">
              {t('finalCut.clipCountMeta', { count: finalCut.clipNodeIds.length })}
            </span>
          </div>
          <video
            src={finalCut.url}
            controls
            playsInline
            className="final-cut-result-video"
          />
          <div className="final-cut-result-actions">
            <Button
              type="button"
              variant="raised"
              size="sm"
              onClick={() => setLightboxVideo({ src: finalCut.url, name: canvasTitle })}
            >
              {t('finalCut.fullscreen')}
            </Button>
            <a
              className="final-cut-download-link"
              href={finalCut.url}
              download={`${canvasTitle || 'final-cut'}.mp4`}
            >
              {t('finalCut.download')}
            </a>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={assetAddedId === finalCut.draftId}
              onClick={() => void handleAddToAssets(finalCut.draftId)}
            >
              {assetAddedId === finalCut.draftId ? t('finalCut.addedToAssets') : t('finalCut.addToAssets')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void openDraftLocation(finalCut.draftId).catch(() => undefined)}
            >
              {t('chat.openLocation')}
            </Button>
          </div>
        </div>
      )}

      {lightboxVideo && createPortal(
        <VideoLightbox
          src={lightboxVideo.src}
          name={lightboxVideo.name}
          onClose={() => setLightboxVideo(null)}
        />,
        document.body,
      )}
    </div>
  );
}
