import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchDrafts, type DraftRecord } from '../../api';
import { resolveMediaKind } from '../../mediaKind';
import Button from '../Button';
import { IconClose, IconRefresh } from '../Icons';
import { setMediaDragData } from '../../mediaDrag';
import type { AssetDragPayload } from './canvasTypes';

export const CANVAS_ASSET_MIME = 'application/x-minidream-asset';

interface CanvasAssetsDrawerProps {
  open: boolean;
  onClose: () => void;
  onAddAsset: (payload: AssetDragPayload) => void;
}

export default function CanvasAssetsDrawer({
  open,
  onClose,
  onAddAsset,
}: CanvasAssetsDrawerProps) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<'assets' | 'all'>('assets');
  const [filter, setFilter] = useState<'all' | 'image' | 'video'>('all');
  const [items, setItems] = useState<DraftRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback((targetScope: 'assets' | 'all') => {
    setLoading(true);
    fetchDrafts(targetScope)
      .then(result => setItems(result.drafts))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (open) load(scope);
  }, [open, scope, load]);

  const mediaItems = useMemo(() => {
    return items
      .map(draft => ({
        draft,
        kind: resolveMediaKind(draft.kind, draft.filename),
      }))
      .filter(entry => entry.kind === 'image' || entry.kind === 'video')
      .filter(entry => filter === 'all' || entry.kind === filter);
  }, [items, filter]);

  if (!open) return null;

  return (
    <aside
      className="canvas-assets-drawer"
      aria-label={t('canvas.drawer.title')}
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
    >
      <div className="canvas-drawer-head">
        <h3>{t('canvas.drawer.title')}</h3>
        <div className="canvas-drawer-actions">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => load(scope)}
            title={t('canvas.drawer.refresh')}
            aria-label={t('canvas.drawer.refresh')}
          >
            <IconRefresh size={13} strokeWidth={1.9} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={t('canvas.drawer.close')}
          >
            <IconClose size={13} strokeWidth={1.9} />
          </Button>
        </div>
      </div>

      <div className="canvas-drawer-tabs">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          selected={scope === 'assets'}
          className="canvas-drawer-tab"
          onClick={() => setScope('assets')}
        >
          {t('canvas.drawer.scopeAssets')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          selected={scope === 'all'}
          className="canvas-drawer-tab"
          onClick={() => setScope('all')}
        >
          {t('canvas.drawer.scopeDrafts')}
        </Button>
      </div>

      <div className="canvas-drawer-filters">
        {(['all', 'image', 'video'] as const).map(key => (
          <Button
            key={key}
            type="button"
            variant="ghost"
            size="xs"
            selected={filter === key}
            className="canvas-drawer-filter"
            onClick={() => setFilter(key)}
          >
            {t(`canvas.drawer.filter.${key}`)}
          </Button>
        ))}
      </div>

      <p className="canvas-drawer-hint">{t('canvas.drawer.dragHint')}</p>

      <div className="canvas-drawer-body">
        {loading ? (
          <div className="canvas-drawer-empty">{t('common.loading')}</div>
        ) : mediaItems.length === 0 ? (
          <div className="canvas-drawer-empty">{t('canvas.drawer.empty')}</div>
        ) : (
          <div className="canvas-drawer-grid">
            {mediaItems.map(({ draft, kind }) => {
              const payload: AssetDragPayload = {
                id: draft.id,
                kind: kind === 'video' ? 'video' : 'image',
                url: `/api/drafts/${draft.id}/file`,
                filename: draft.filename,
                generation: draft.generation,
              };
              return (
                <button
                  key={draft.id}
                  type="button"
                  className="canvas-asset-tile"
                  draggable
                  title={draft.filename}
                  onClick={() => onAddAsset(payload)}
                  onDragStart={e => {
                    e.dataTransfer.setData(CANVAS_ASSET_MIME, JSON.stringify(payload));
                    e.dataTransfer.effectAllowed = 'copy';
                    setMediaDragData(e, {
                      kind: payload.kind,
                      url: payload.url,
                      filename: payload.filename,
                      ...(payload.generation ? { generation: payload.generation } : {}),
                    });
                  }}
                >
                  {payload.kind === 'video' ? (
                    <video src={payload.url} muted playsInline preload="metadata" />
                  ) : (
                    <img src={payload.url} alt={draft.filename} loading="lazy" draggable={false} />
                  )}
                  <span className="canvas-asset-badge">
                    {payload.kind === 'video' ? t('canvas.kind.video') : t('canvas.kind.image')}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
