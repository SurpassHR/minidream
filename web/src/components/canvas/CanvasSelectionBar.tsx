import { useTranslation } from 'react-i18next';
import Button from '../Button';
import type { AlignAction, CanvasNode } from './canvasTypes';

interface CanvasSelectionBarProps {
  selectedNodes: CanvasNode[];
  onPreview: (node: CanvasNode) => void;
  onReferenceToGenerator: (node: CanvasNode) => void;
  onAlign: (action: AlignAction) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export default function CanvasSelectionBar({
  selectedNodes,
  onPreview,
  onReferenceToGenerator,
  onAlign,
  onDuplicate,
  onDelete,
}: CanvasSelectionBarProps) {
  const { t } = useTranslation();
  if (selectedNodes.length === 0) return null;

  const isSingle = selectedNodes.length === 1;
  const single = isSingle ? selectedNodes[0]! : null;
  const isMedia = single && (
    ((single.kind === 'image' || single.kind === 'video') && !single.pendingTaskId && Boolean(single.url)) ||
    (single.kind === 'custom' && Boolean(single.result?.url))
  );
  const canDistribute = selectedNodes.length >= 3;

  return (
    <div
      className="canvas-selection-bar"
      role="toolbar"
      aria-label={t('canvas.selection.aria')}
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
    >
      <span className="canvas-selection-count">
        {t('canvas.selection.count', { count: selectedNodes.length })}
      </span>
      <span className="canvas-toolbar-sep" aria-hidden="true" />

      {isSingle && isMedia && single && (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="canvas-sel-btn"
            onClick={() => onPreview(single)}
          >
            {t('canvas.selection.preview')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="canvas-sel-btn canvas-sel-btn--accent"
            onClick={() => onReferenceToGenerator(single)}
          >
            {t('canvas.selection.referenceToGen')}
          </Button>
          <span className="canvas-toolbar-sep" aria-hidden="true" />
        </>
      )}

      {!isSingle && (
        <>
          <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('left')} title={t('canvas.selection.alignLeft')} aria-label={t('canvas.selection.alignLeft')}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2.5 2v12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><rect x="4.5" y="4" width="8" height="2.8" rx="0.8" fill="currentColor" /><rect x="4.5" y="9.2" width="5.2" height="2.8" rx="0.8" fill="currentColor" /></svg>
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('centerH')} title={t('canvas.selection.alignCenterH')} aria-label={t('canvas.selection.alignCenterH')}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M8 2v12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><rect x="3.5" y="4" width="9" height="2.8" rx="0.8" fill="currentColor" /><rect x="5" y="9.2" width="6" height="2.8" rx="0.8" fill="currentColor" /></svg>
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('right')} title={t('canvas.selection.alignRight')} aria-label={t('canvas.selection.alignRight')}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M13.5 2v12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><rect x="3.5" y="4" width="8" height="2.8" rx="0.8" fill="currentColor" /><rect x="6.3" y="9.2" width="5.2" height="2.8" rx="0.8" fill="currentColor" /></svg>
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('top')} title={t('canvas.selection.alignTop')} aria-label={t('canvas.selection.alignTop')}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2 2.5h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><rect x="4" y="4.5" width="2.8" height="8" rx="0.8" fill="currentColor" /><rect x="9.2" y="4.5" width="2.8" height="5.2" rx="0.8" fill="currentColor" /></svg>
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('centerV')} title={t('canvas.selection.alignCenterV')} aria-label={t('canvas.selection.alignCenterV')}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2 8h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><rect x="4" y="3.5" width="2.8" height="9" rx="0.8" fill="currentColor" /><rect x="9.2" y="5" width="2.8" height="6" rx="0.8" fill="currentColor" /></svg>
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('bottom')} title={t('canvas.selection.alignBottom')} aria-label={t('canvas.selection.alignBottom')}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2 13.5h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><rect x="4" y="3.5" width="2.8" height="8" rx="0.8" fill="currentColor" /><rect x="9.2" y="6.3" width="2.8" height="5.2" rx="0.8" fill="currentColor" /></svg>
          </Button>
          {canDistribute && (
            <>
              <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('distributeH')} title={t('canvas.selection.distributeH')} aria-label={t('canvas.selection.distributeH')}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2.5 2.5v11M13.5 2.5v11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /><rect x="6.5" y="4.5" width="3" height="7" rx="0.8" fill="currentColor" /></svg>
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" className="canvas-sel-icon" onClick={() => onAlign('distributeV')} title={t('canvas.selection.distributeV')} aria-label={t('canvas.selection.distributeV')}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2.5 2.5h11M2.5 13.5h11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /><rect x="4.5" y="6.5" width="7" height="3" rx="0.8" fill="currentColor" /></svg>
              </Button>
            </>
          )}
          <span className="canvas-toolbar-sep" aria-hidden="true" />
        </>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="canvas-sel-btn"
        onClick={onDuplicate}
        title={t('canvas.selection.duplicateHint')}
      >
        {t('canvas.selection.duplicate')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="canvas-sel-btn canvas-sel-btn--danger"
        onClick={onDelete}
        title={t('canvas.selection.deleteHint')}
      >
        {t('canvas.selection.delete')}
      </Button>
    </div>
  );
}
