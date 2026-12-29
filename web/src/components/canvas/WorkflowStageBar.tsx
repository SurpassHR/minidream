import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ShortVideoStage } from '../../api';
import Button from '../Button';
import type { CanvasEdge, CanvasNode, CanvasStageColumn } from './canvasTypes';

const STAGE_SEQUENCE: ShortVideoStage[] = ['concept', 'script', 'asset', 'video', 'assembly'];

export function inferNodeStage(node: CanvasNode): CanvasStageColumn {
  if (node.stage) return node.stage;
  if (node.kind === 'text') return 'script';
  if (node.x >= 1220) return 'video';
  if (node.x >= 740) return 'scene';
  return 'asset';
}

interface WorkflowStageBarProps {
  stage: ShortVideoStage;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  onFocusStage: (stage: ShortVideoStage) => void;
  onRunStage?: (stage: 'asset' | 'video') => void;
  onAdvanceStage?: (nextStage: ShortVideoStage) => void;
  disabled?: boolean;
}

export default function WorkflowStageBar({
  stage,
  nodes,
  edges,
  onFocusStage,
  onRunStage,
  onAdvanceStage,
  disabled = false,
}: WorkflowStageBarProps) {
  const { t } = useTranslation();

  const stats = useMemo(() => {
    const outputsByGen = new Map<string, CanvasNode[]>();
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    for (const edge of edges) {
      if (edge.kind !== 'output') continue;
      const target = nodeMap.get(edge.targetId);
      if (!target || (target.kind !== 'image' && target.kind !== 'video')) continue;
      const list = outputsByGen.get(edge.sourceId) ?? [];
      list.push(target);
      outputsByGen.set(edge.sourceId, list);
    }

    let scriptCount = 0;
    let assetTotal = 0;
    let assetDone = 0;
    let assetIdle = 0;
    let videoTotal = 0;
    let videoDone = 0;
    let videoIdle = 0;
    let videoClipCount = 0;

    for (const node of nodes) {
      if (node.kind === 'text') {
        scriptCount += 1;
      } else if (node.kind === 'video') {
        videoClipCount += 1;
      } else if (node.kind === 'generator') {
        const s = inferNodeStage(node);
        const outs = outputsByGen.get(node.id) ?? [];
        if (s === 'video' || node.mode === 'video') {
          videoTotal += 1;
          if (outs.some(o => o.kind === 'video')) videoDone += 1;
          if (node.status === 'idle') videoIdle += 1;
        } else {
          assetTotal += 1;
          if (outs.some(o => o.kind === 'image')) assetDone += 1;
          if (node.status === 'idle') assetIdle += 1;
        }
      }
    }

    return {
      scriptCount,
      assetTotal,
      assetDone,
      assetIdle,
      videoTotal,
      videoDone,
      videoIdle,
      videoClipCount,
    };
  }, [nodes, edges]);

  const currentIdx = STAGE_SEQUENCE.indexOf(stage);

  const stageCountLabel = (s: ShortVideoStage): string | null => {
    if (s === 'script' && stats.scriptCount > 0) return String(stats.scriptCount);
    if (s === 'asset' && stats.assetTotal > 0) return `${stats.assetDone}/${stats.assetTotal}`;
    if (s === 'video' && stats.videoTotal > 0) return `${stats.videoDone}/${stats.videoTotal}`;
    if (s === 'assembly' && stats.videoClipCount > 0) return String(stats.videoClipCount);
    return null;
  };

  const runnableCount = stage === 'asset' ? stats.assetIdle : stage === 'video' ? stats.videoIdle : 0;

  let advanceAction: { nextStage: ShortVideoStage; label: string } | null = null;
  if (stage === 'script') {
    advanceAction = { nextStage: 'asset', label: t('workflowStage.advanceToAsset') };
  } else if (stage === 'asset' && stats.assetDone > 0) {
    advanceAction = { nextStage: 'video', label: t('workflowStage.advanceToVideo') };
  } else if (stage === 'video' && stats.videoDone > 0) {
    advanceAction = { nextStage: 'assembly', label: t('workflowStage.advanceToAssembly') };
  }

  return (
    <div className="workflow-stage-bar" role="region" aria-label={t('workflowStage.aria')}>
      <div className="workflow-stage-steps" role="list">
        {STAGE_SEQUENCE.map((item, idx) => {
          const isCurrent = item === stage;
          const isDone = idx < currentIdx;
          const count = stageCountLabel(item);
          return (
            <button
              key={item}
              type="button"
              role="listitem"
              className={`workflow-stage-pill${isCurrent ? ' is-active' : ''}${isDone ? ' is-done' : ''}`}
              onClick={() => onFocusStage(item)}
              aria-current={isCurrent ? 'step' : undefined}
            >
              <span className="workflow-stage-index">{idx + 1}</span>
              <span className="workflow-stage-label">{t(`workflowStage.labels.${item}`)}</span>
              {count && <span className="workflow-stage-count">{count}</span>}
            </button>
          );
        })}
      </div>

      <div className="workflow-stage-actions">
        {runnableCount > 0 && (stage === 'asset' || stage === 'video') && onRunStage && (
          <Button
            type="button"
            variant="raised"
            size="sm"
            disabled={disabled}
            onClick={() => onRunStage(stage)}
          >
            {t('workflowStage.runStage', { count: runnableCount })}
          </Button>
        )}
        {advanceAction && onAdvanceStage && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={disabled}
            onClick={() => onAdvanceStage(advanceAction.nextStage)}
          >
            {advanceAction.label}
          </Button>
        )}
      </div>
    </div>
  );
}
