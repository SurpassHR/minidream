import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasCustomNodePlugin, ProviderRecord, WorkflowSpec } from '../../api';
import { localizeText } from './customNodes';
import { isVideoWorkflow } from './canvasWorkflowSchema';

interface QuickAddItem {
  id: string;
  group: 'workflow' | 'basic';
  badge: string;
  title: string;
  subtitle?: string;
  searchText: string;
  run: () => void;
}

interface CanvasQuickAddMenuProps {
  position: { x: number; y: number };
  viewWidth: number;
  viewHeight: number;
  providers: ProviderRecord[];
  workflowsByProvider: Record<string, WorkflowSpec[]>;
  customPlugins?: CanvasCustomNodePlugin[];
  onAddWorkflow: (providerId: string, workflowId: string) => void;
  onAddGenerator: () => void;
  onAddCustomNode?: (pluginId: string) => void;
  onAddText: () => void;
  onToggleAssets: () => void;
  onClose: () => void;
}

const MENU_W = 300;
const MENU_MAX_H = 380;

export default function CanvasQuickAddMenu({
  position,
  viewWidth,
  viewHeight,
  providers,
  workflowsByProvider,
  customPlugins = [],
  onAddWorkflow,
  onAddGenerator,
  onAddCustomNode,
  onAddText,
  onToggleAssets,
  onClose,
}: CanvasQuickAddMenuProps) {
  const { t, i18n } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const items = useMemo<QuickAddItem[]>(() => {
    const providerNameMap = new Map(providers.map(p => [p.id, p.name]));
    const list: QuickAddItem[] = [];

    for (const [providerId, specs] of Object.entries(workflowsByProvider)) {
      const providerLabel = providerNameMap.get(providerId) ?? providerId;
      for (const spec of specs) {
        list.push({
          id: `wf:${providerId}:${spec.id}`,
          group: 'workflow',
          badge: isVideoWorkflow(spec) ? t('canvas.gen.videoPrefix') : t('canvas.gen.imagePrefix'),
          title: spec.name,
          subtitle: providerLabel,
          searchText: `${spec.name} ${spec.id} ${spec.description ?? ''} ${providerLabel}`.toLowerCase(),
          run: () => {
            onAddWorkflow(providerId, spec.id);
            onClose();
          },
        });
      }
    }

    list.push(
      {
        id: 'basic:generator',
        group: 'basic',
        badge: 'AI',
        title: t('canvas.quickAdd.defaultGenerator'),
        subtitle: 'G',
        searchText: `generator ai 生成器 ${t('canvas.quickAdd.defaultGenerator')}`.toLowerCase(),
        run: () => {
          onAddGenerator();
          onClose();
        },
      },
      ...customPlugins.map(plugin => ({
        id: `custom:${plugin.id}`,
        group: 'basic' as const,
        badge: 'P',
        title: localizeText(plugin.title, i18n.language, plugin.id),
        subtitle: plugin.id,
        searchText: `${plugin.id} ${localizeText(plugin.title, i18n.language)} ${localizeText(plugin.description, i18n.language)} custom node 自定义节点`.toLowerCase(),
        run: () => {
          onAddCustomNode?.(plugin.id);
          onClose();
        },
      })),
      {
        id: 'basic:text',
        group: 'basic',
        badge: 'T',
        title: t('canvas.quickAdd.textNote'),
        subtitle: 'T',
        searchText: `text note 文本 便签 ${t('canvas.quickAdd.textNote')}`.toLowerCase(),
        run: () => {
          onAddText();
          onClose();
        },
      },
      {
        id: 'basic:assets',
        group: 'basic',
        badge: 'A',
        title: t('canvas.quickAdd.openAssets'),
        subtitle: 'A',
        searchText: `assets 资产 草稿 ${t('canvas.quickAdd.openAssets')}`.toLowerCase(),
        run: () => {
          onToggleAssets();
          onClose();
        },
      },
    );

    return list;
  }, [providers, workflowsByProvider, customPlugins, onAddWorkflow, onAddGenerator, onAddCustomNode, onAddText, onToggleAssets, onClose, t, i18n.language]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(item => item.searchText.includes(q));
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const clampedX = Math.max(8, Math.min(position.x, Math.max(8, viewWidth - MENU_W - 8)));
  const clampedY = Math.max(8, Math.min(position.y, Math.max(8, viewHeight - MENU_MAX_H - 8)));

  const workflowItems = filtered.filter(item => item.group === 'workflow');
  const basicItems = filtered.filter(item => item.group === 'basic');

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(idx => (filtered.length > 0 ? (idx + 1) % filtered.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(idx => (filtered.length > 0 ? (idx - 1 + filtered.length) % filtered.length : 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      filtered[activeIndex]?.run();
    }
  };

  let renderIndex = -1;

  return (
    <div
      className="canvas-quick-add"
      style={{ left: clampedX, top: clampedY, width: MENU_W, maxHeight: MENU_MAX_H }}
      role="dialog"
      aria-label={t('canvas.quickAdd.title')}
      onPointerDown={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onContextMenu={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <div className="canvas-quick-add-head">
        <input
          ref={inputRef}
          type="text"
          className="canvas-quick-add-input"
          value={query}
          placeholder={t('canvas.quickAdd.placeholder')}
          onChange={e => setQuery(e.target.value)}
        />
      </div>
      <div className="canvas-quick-add-list">
        {filtered.length === 0 ? (
          <div className="canvas-quick-add-empty">{t('canvas.quickAdd.empty')}</div>
        ) : (
          <>
            {workflowItems.length > 0 && (
              <>
                <div className="canvas-quick-add-group">{t('canvas.quickAdd.groupWorkflows')}</div>
                {workflowItems.map(item => {
                  const idx = ++renderIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`canvas-quick-add-item${idx === activeIndex ? ' is-active' : ''}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={item.run}
                    >
                      <span className="canvas-quick-add-badge">{item.badge}</span>
                      <span className="canvas-quick-add-title">{item.title}</span>
                      {item.subtitle && <span className="canvas-quick-add-sub">{item.subtitle}</span>}
                    </button>
                  );
                })}
              </>
            )}
            {basicItems.length > 0 && (
              <>
                <div className="canvas-quick-add-group">{t('canvas.quickAdd.groupBasic')}</div>
                {basicItems.map(item => {
                  const idx = ++renderIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`canvas-quick-add-item${idx === activeIndex ? ' is-active' : ''}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={item.run}
                    >
                      <span className="canvas-quick-add-badge is-basic">{item.badge}</span>
                      <span className="canvas-quick-add-title">{item.title}</span>
                      {item.subtitle && <span className="canvas-quick-add-sub">{item.subtitle}</span>}
                    </button>
                  );
                })}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
