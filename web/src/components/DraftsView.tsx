import Button from './Button';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { addDraftToAssets, deleteDraft, fetchDrafts, type DraftRecord } from '../api';
import { resolveMediaKind } from '../mediaKind';
import ImageLightbox, { type LightboxImage } from './ImageLightbox';
import MediaCard from './MediaCard';
import { type MediaTypeFilter } from './MediaFilterBar';
import LibraryHeader from './LibraryHeader';

export default function DraftsView() {
  const { t } = useTranslation();
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<MediaTypeFilter>('all');
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);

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

  const addToAssets = async (id: string) => {
    if (addingId) return;
    setAddingId(id);
    try {
      const result = await addDraftToAssets(id);
      setDrafts(previous => previous.map(draft => (draft.id === id ? result.draft : draft)));
    } catch {
      /* ignore */
    } finally {
      setAddingId(null);
    }
  };

  return (
    <section className="library-view">
      <LibraryHeader
        kicker={t('drafts.kicker')}
        title={t('drafts.title')}
        description={t('drafts.desc')}
        filter={filter}
        counts={counts}
        onFilterChange={setFilter}
        filterAriaLabel={t('drafts.filterAria')}
        filterLabels={{
          all: t('drafts.filter.all'),
          image: t('drafts.filter.image'),
          video: t('drafts.filter.video'),
        }}
        onRefresh={refresh}
        refreshLabel={t('drafts.refresh')}
      />

      {loading ? (
        <div key="drafts-loading" className="drafts-empty">{t('drafts.loading')}</div>
      ) : visible.length === 0 ? (
        <div key="drafts-empty" className="drafts-empty">
          <div className="drafts-empty-icon">□</div>
          <h2>{drafts.length === 0 ? t('drafts.emptyTitle') : t('drafts.emptyFilterTitle')}</h2>
          <p>{drafts.length === 0 ? t('drafts.emptyDesc') : t('drafts.emptyFilterDesc')}</p>
        </div>
      ) : (
        <div key="drafts-grid" className="media-grid">
          {visible.map(draft => {
            const kind = draft.kind;
            const url = `/api/drafts/${draft.id}/file`;
            const inAssets = draft.inAssets === true;
            return (
              <MediaCard
                key={draft.id}
                url={url}
                filename={draft.filename}
                kind={kind}
                createdAt={draft.createdAt}
                size={draft.size}
                onPreview={() => setLightbox({ url, alt: draft.filename, generation: draft.generation })}
                onDelete={() => void remove(draft.id)}
                deleteLabel={t('drafts.delete')}
                footer={(
                  <Button
                    className={`draft-add-asset${inAssets ? ' added' : ''}`}
                    disabled={inAssets || addingId === draft.id}
                    onClick={() => void addToAssets(draft.id)}
                  >
                    {inAssets ? (
                      <>
                        <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                          <path d="m2.5 7.2 3 3 6-6.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        {t('drafts.addedToAssets')}
                      </>
                    ) : (
                      <>
                        <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                          <path d="M7 11.5V2.5M3.5 6 7 2.5 10.5 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        {t('drafts.addToAssets')}
                      </>
                    )}
                  </Button>
                )}
              />
            );
          })}
        </div>
      )}

      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}
    </section>
  );
}
