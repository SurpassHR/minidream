import Button from './Button';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { deleteDraft, fetchDrafts, type DraftRecord } from '../api';
import { resolveMediaKind } from '../mediaKind';
import ImageLightbox, { type LightboxImage } from './ImageLightbox';
import { VideoPreview } from './VideoPreview';

type AssetFilter = 'all' | 'image' | 'video';

function formatDate(value: number): string {
  return new Intl.DateTimeFormat(i18n.language, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function AssetsView() {
  const { t } = useTranslation();
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);

  const refresh = () => {
    setLoading(true);
    fetchDrafts()
      .then(result => setDrafts(result.drafts))
      .catch(() => undefined)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    refresh();
  }, []);

  const withKind = useMemo(() => drafts.map(draft => ({
    ...draft,
    kind: resolveMediaKind(draft.kind, draft.filename),
  })), [drafts]);
  const counts = useMemo(() => ({
    all: withKind.length,
    image: withKind.filter(item => item.kind === 'image').length,
    video: withKind.filter(item => item.kind === 'video').length,
  }), [withKind]);
  const visible = filter === 'all' ? withKind : withKind.filter(item => item.kind === filter);

  const remove = async (id: string) => {
    try {
      await deleteDraft(id);
      setDrafts(previous => previous.filter(draft => draft.id !== id));
    } catch {
      /* ignore */
    }
  };

  return (
    <section className="assets-view">
      <header className="assets-header">
        <div>
          <span className="assets-kicker">{t('assetsView.kicker')}</span>
          <h1>{t('assetsView.title')}</h1>
          <p>{t('assetsView.desc')}</p>
        </div>
        <div className="assets-header-actions">
          <div className="assets-filters" role="tablist" aria-label={t('assetsView.filterAria')}>
            {(['all', 'image', 'video'] as const).map(kind => (
              <button
                key={kind}
                type="button"
                role="tab"
                aria-selected={filter === kind}
                className={`assets-filter${filter === kind ? ' active' : ''}`}
                onClick={() => setFilter(kind)}
              >
                {t(`assetsView.filter.${kind}` as 'assetsView.filter.all')}
                <span className="assets-filter-count">{counts[kind]}</span>
              </button>
            ))}
          </div>
          <Button
            variant="raised"
            size="icon"
            className="assets-refresh"
            onClick={refresh}
            title={t('assetsView.refresh')}
            aria-label={t('assetsView.refresh')}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Button>
        </div>
      </header>

      {loading ? (
        <div className="assets-empty">{t('assetsView.loading')}</div>
      ) : visible.length === 0 ? (
        <div className="assets-empty">
          <div className="assets-empty-icon">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="8.5" cy="9.5" r="1.6" stroke="currentColor" strokeWidth="1.3" />
              <path d="m4 17 5-5 3.5 3.5L15 13l5 5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <h2>{drafts.length === 0 ? t('assetsView.emptyTitle') : t('assetsView.emptyFilterTitle')}</h2>
          <p>{drafts.length === 0 ? t('assetsView.emptyDesc') : t('assetsView.emptyFilterDesc')}</p>
        </div>
      ) : (
        <div className="assets-grid">
          {visible.map(asset => {
            const url = `/api/drafts/${asset.id}/file`;
            return (
              <article className={`asset-card ${asset.kind}`} key={asset.id}>
                <div className="asset-media">
                  {asset.kind === 'video' ? (
                    <VideoPreview className="asset-video" src={url} />
                  ) : (
                    <button
                      type="button"
                      className="asset-image-button"
                      onClick={() => setLightbox({ url, alt: asset.filename, generation: asset.generation })}
                      aria-label={t('assetsView.previewAria', { name: asset.filename })}
                    >
                      <img src={url} alt={asset.filename} loading="lazy" />
                    </button>
                  )}
                  <span className="asset-kind-badge">{asset.kind === 'video' ? t('common.kindVideo') : t('common.kindImage')}</span>
                  <Button
                    className="asset-delete"
                    onClick={() => void remove(asset.id)}
                    title={t('assetsView.delete')}
                    aria-label={t('assetsView.delete')}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path d="M3 4.5h8M6 2.5h2M4.5 4.5l.5 7h4l.5-7M6 6.5v3M8 6.5v3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                  </Button>
                </div>
                <div className="asset-card-body">
                  <div className="asset-name" title={asset.filename}>{asset.filename}</div>
                  <div className="asset-meta">
                    <span>{formatDate(asset.createdAt)}</span>
                    <span>{formatSize(asset.size)}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}
    </section>
  );
}
