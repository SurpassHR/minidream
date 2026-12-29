import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchDrafts, removeDraftFromAssets, type DraftRecord } from '../api';
import { resolveMediaKind } from '../mediaKind';
import ImageLightbox, { type LightboxImage } from './ImageLightbox';
import MediaCard from './MediaCard';
import { type MediaTypeFilter } from './MediaFilterBar';
import LibraryHeader from './LibraryHeader';

export default function AssetsView() {
  const { t } = useTranslation();
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<MediaTypeFilter>('all');
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);

  const refresh = () => {
    setLoading(true);
    fetchDrafts('assets')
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
      await removeDraftFromAssets(id);
      setDrafts(previous => previous.filter(draft => draft.id !== id));
    } catch {
      /* ignore */
    }
  };

  return (
    <section className="library-view">
      <LibraryHeader
        kicker={t('assetsView.kicker')}
        title={t('assetsView.title')}
        description={t('assetsView.desc')}
        filter={filter}
        counts={counts}
        onFilterChange={setFilter}
        filterAriaLabel={t('assetsView.filterAria')}
        filterLabels={{
          all: t('assetsView.filter.all'),
          image: t('assetsView.filter.image'),
          video: t('assetsView.filter.video'),
        }}
        onRefresh={refresh}
        refreshLabel={t('assetsView.refresh')}
      />

      {loading ? (
        <div key="assets-loading" className="assets-empty">{t('assetsView.loading')}</div>
      ) : visible.length === 0 ? (
        <div key="assets-empty" className="assets-empty">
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
        <div key="assets-grid" className="media-grid">
          {visible.map(asset => {
            const url = `/api/drafts/${asset.id}/file`;
            return (
              <MediaCard
                key={asset.id}
                url={url}
                filename={asset.filename}
                kind={asset.kind}
                createdAt={asset.createdAt}
                size={asset.size}
                onPreview={() => setLightbox({ url, alt: asset.filename, generation: asset.generation })}
                onDelete={() => void remove(asset.id)}
                deleteLabel={t('assetsView.remove')}
              />
            );
          })}
        </div>
      )}

      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}
    </section>
  );
}
