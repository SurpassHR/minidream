import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../Button';
import type { CanvasTool } from './canvasTypes';

interface CanvasToolbarProps {
  tool: CanvasTool;
  onChangeTool: (tool: CanvasTool) => void;
  onAddText: () => void;
  onAddGenerator: () => void;
  assetsOpen: boolean;
  onToggleAssets: () => void;
  onUploadFiles: (files: FileList) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetDemo: () => void;
  embedded?: boolean;
}

export default function CanvasToolbar({
  tool,
  onChangeTool,
  onAddText,
  onAddGenerator,
  assetsOpen,
  onToggleAssets,
  onUploadFiles,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onResetDemo,
  embedded = false,
}: CanvasToolbarProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <div
      className="canvas-toolbar"
      role="toolbar"
      aria-label={t('canvas.toolbar.aria')}
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        selected={tool === 'select'}
        className="canvas-tool-btn"
        onClick={() => onChangeTool('select')}
        title={t('canvas.toolbar.selectHint')}
        aria-label={t('canvas.toolbar.select')}
        aria-pressed={tool === 'select'}
      >
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M4.2 2.8 14.3 9l-4.5 1.1L8.1 14.6 4.2 2.8Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        selected={tool === 'hand'}
        className="canvas-tool-btn"
        onClick={() => onChangeTool('hand')}
        title={t('canvas.toolbar.handHint')}
        aria-label={t('canvas.toolbar.hand')}
        aria-pressed={tool === 'hand'}
      >
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M6.5 9.5V4.4a1.1 1.1 0 1 1 2.2 0V8m0-4.4a1.1 1.1 0 1 1 2.2 0V8m0-3.2a1.1 1.1 0 1 1 2.2 0V9.6c0 3.3-2.1 5.6-5.2 5.6-2.1 0-3.7-1.1-4.8-3.1l-1.1-2a1.1 1.1 0 0 1 1.9-1.1l1 1.6V6.2a1.1 1.1 0 1 1 2.2 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Button>

      <span className="canvas-toolbar-sep" aria-hidden="true" />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="canvas-tool-pill"
        onClick={onAddText}
        title={t('canvas.toolbar.addTextHint')}
      >
        <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M3.5 4.2h11M9 4.2v9.6M6.5 13.8h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <span>{t('canvas.toolbar.addText')}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="canvas-tool-pill canvas-tool-pill--accent"
        onClick={onAddGenerator}
        title={t('canvas.toolbar.addGeneratorHint')}
      >
        <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 2.5 10.7 7.3 15.5 9l-4.8 1.7L9 15.5l-1.7-4.8L2.5 9l4.8-1.7L9 2.5Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
        </svg>
        <span>{t('canvas.toolbar.addGenerator')}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        selected={assetsOpen}
        className="canvas-tool-pill"
        onClick={onToggleAssets}
        title={t('canvas.toolbar.assetsHint')}
        aria-pressed={assetsOpen}
      >
        <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <rect x="2.5" y="3.2" width="13" height="11.6" rx="2.2" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="6.5" cy="7.2" r="1.2" stroke="currentColor" strokeWidth="1.2" />
          <path d="m3.5 12.8 3.2-3.2 2.4 2.4 2.3-2.3 3.1 3.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>{t('canvas.toolbar.assets')}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="canvas-tool-btn"
        onClick={() => fileInputRef.current?.click()}
        title={t('canvas.toolbar.uploadHint')}
        aria-label={t('canvas.toolbar.upload')}
      >
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 11.8V3.4m0 0L5.8 6.6M9 3.4l3.2 3.2M3.2 12.2v1.6a1.4 1.4 0 0 0 1.4 1.4h8.8a1.4 1.4 0 0 0 1.4-1.4v-1.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Button>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        onChange={e => {
          if (e.target.files && e.target.files.length > 0) {
            onUploadFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      <span className="canvas-toolbar-sep" aria-hidden="true" />

      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="canvas-tool-btn"
        disabled={!canUndo}
        onClick={onUndo}
        title={t('canvas.toolbar.undoHint')}
        aria-label={t('canvas.toolbar.undo')}
      >
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M6.4 4.2 3.2 7.4l3.2 3.2M3.6 7.4h7.2a3.8 3.8 0 0 1 0 7.6H8.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="canvas-tool-btn"
        disabled={!canRedo}
        onClick={onRedo}
        title={t('canvas.toolbar.redoHint')}
        aria-label={t('canvas.toolbar.redo')}
      >
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M11.6 4.2 14.8 7.4l-3.2 3.2M14.4 7.4H7.2a3.8 3.8 0 0 0 0 7.6h2.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Button>
      {!embedded && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="canvas-tool-btn"
          onClick={onResetDemo}
          title={t('canvas.toolbar.resetDemoHint')}
          aria-label={t('canvas.toolbar.resetDemo')}
        >
          <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M14.2 7.2A5.6 5.6 0 1 0 14.4 11m-.2-3.8V3.5m0 3.7h-3.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Button>
      )}
    </div>
  );
}
