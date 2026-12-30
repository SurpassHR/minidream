import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionAsset } from '../../sessionAssets';
import type { WorkflowSpec } from '../../api';
import CanvasView from './CanvasView';

export interface CanvasTabItem {
  id: string;
  title: string;
}

interface CanvasWorkspaceProps {
  workflows: WorkflowSpec[];
  tabs: CanvasTabItem[];
  activeCanvasId: string;
  onSelectTab: (id: string) => void;
  onCreateTab: () => void;
  onCloseTab: (id: string) => void;
  onRenameTab: (id: string, title: string) => void;
  onCanvasSynced?: (summary: { id: string; title: string; updatedAt: number; nodeCount: number }) => void;
  onCanvasDeleted?: (id: string) => void;
  onAddNodeToContext?: (asset: SessionAsset) => void;
}

export default function CanvasWorkspace({
  workflows,
  tabs,
  activeCanvasId,
  onSelectTab,
  onCreateTab,
  onCloseTab,
  onRenameTab,
  onCanvasSynced,
  onCanvasDeleted,
  onAddNodeToContext,
}: CanvasWorkspaceProps) {
  const { t } = useTranslation();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingId]);

  const startRename = (tab: CanvasTabItem) => {
    setEditingId(tab.id);
    setDraftTitle(tab.title);
  };

  const commitRename = (tab: CanvasTabItem) => {
    const trimmed = draftTitle.trim();
    setEditingId(null);
    if (trimmed && trimmed !== tab.title) {
      onRenameTab(tab.id, trimmed);
    }
  };

  return (
    <div className="canvas-workspace">
      <div className="canvas-tabs-bar" role="tablist" aria-label={t('canvas.tabs.aria')}>
        <div
          ref={scrollRef}
          className="canvas-tabs-scroll"
          onWheel={e => {
            const el = scrollRef.current;
            if (!el || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
            if (el.scrollWidth > el.clientWidth) {
              el.scrollLeft += e.deltaY;
            }
          }}
        >
          {tabs.map(tab => {
            const isActive = tab.id === activeCanvasId;
            const isEditing = editingId === tab.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                className={`canvas-tab${isActive ? ' is-active' : ''}`}
                title={isEditing ? undefined : `${tab.title} · ${t('canvas.tabs.renameHint')}`}
                onClick={() => onSelectTab(tab.id)}
                onDoubleClick={() => startRename(tab)}
                onAuxClick={e => {
                  if (e.button === 1 && tabs.length > 1) {
                    e.preventDefault();
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }
                }}
                onKeyDown={e => {
                  if (isEditing) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTab(tab.id);
                  }
                }}
              >
                {isEditing ? (
                  <input
                    ref={inputRef}
                    type="text"
                    className="canvas-tab-rename-input"
                    value={draftTitle}
                    aria-label={t('canvas.switcher.rename')}
                    onClick={e => e.stopPropagation()}
                    onDoubleClick={e => e.stopPropagation()}
                    onChange={e => setDraftTitle(e.target.value)}
                    onBlur={() => commitRename(tab)}
                    onKeyDown={e => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitRename(tab);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setEditingId(null);
                      }
                    }}
                  />
                ) : (
                  <span className="canvas-tab-title">{tab.title}</span>
                )}
                {tabs.length > 1 && (
                  <button
                    type="button"
                    className="canvas-tab-close"
                    title={t('canvas.tabs.close')}
                    aria-label={t('canvas.tabs.close')}
                    onClick={e => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="canvas-tab-add"
          title={t('canvas.switcher.newCanvas')}
          aria-label={t('canvas.switcher.newCanvas')}
          onClick={onCreateTab}
        >
          +
        </button>
      </div>
      <div className="canvas-panes">
        {tabs.map(tab => {
          const isActive = tab.id === activeCanvasId;
          return (
            <div key={tab.id} className={`canvas-pane${isActive ? ' is-active' : ''}`}>
              <CanvasView
                workflows={workflows}
                canvasId={tab.id}
                canvasTitle={tab.title}
                isActive={isActive}
                onCanvasSynced={onCanvasSynced}
                onCanvasDeleted={onCanvasDeleted}
                onAddNodeToContext={onAddNodeToContext}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
