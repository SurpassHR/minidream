import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../Button';
import type { CanvasCustomNodePlugin } from '../../api';
import { localizeText } from './customNodes';
import {
  IconHand,
  IconImages,
  IconMousePointer,
  IconRedo,
  IconSparkles,
  IconType,
  IconUndo,
  IconUpload,
} from '../Icons';
import type { CanvasTool } from './canvasTypes';

interface CanvasToolbarProps {
  tool: CanvasTool;
  onChangeTool: (tool: CanvasTool) => void;
  onAddText: () => void;
  customPlugins?: CanvasCustomNodePlugin[];
  onAddCustomNode?: (pluginId: string) => void;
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
  customPlugins = [],
  onAddCustomNode,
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
  const { t, i18n } = useTranslation();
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
        <IconMousePointer size={15} strokeWidth={1.85} />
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
        <IconHand size={15} strokeWidth={1.8} />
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
        <IconType size={14} strokeWidth={1.9} />
        <span>{t('canvas.toolbar.addText')}</span>
      </Button>
      {customPlugins.map(plugin => {
        const title = localizeText(plugin.title, i18n.language, plugin.id);
        return (
          <Button
            key={plugin.id}
            type="button"
            variant="ghost"
            size="sm"
            className="canvas-tool-pill"
            onClick={() => onAddCustomNode?.(plugin.id)}
            title={localizeText(plugin.description, i18n.language, title)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="2.2" y="2.2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
              <rect x="8.8" y="2.2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
              <rect x="2.2" y="8.8" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
              <rect x="8.8" y="8.8" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
            </svg>
            <span>{title}</span>
          </Button>
        );
      })}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="canvas-tool-pill canvas-tool-pill--accent"
        onClick={onAddGenerator}
        title={t('canvas.toolbar.addGeneratorHint')}
      >
        <IconSparkles size={14} strokeWidth={1.85} />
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
        <IconImages size={14} strokeWidth={1.8} />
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
        <IconUpload size={15} strokeWidth={1.85} />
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
        <IconUndo size={15} strokeWidth={1.85} />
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
        <IconRedo size={15} strokeWidth={1.85} />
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
