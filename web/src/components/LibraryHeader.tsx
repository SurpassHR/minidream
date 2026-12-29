import Button from './Button';
import MediaFilterBar, { type MediaTypeFilter } from './MediaFilterBar';

export default function LibraryHeader({
  kicker,
  title,
  description,
  filter,
  counts,
  onFilterChange,
  filterAriaLabel,
  filterLabels,
  onRefresh,
  refreshLabel,
}: {
  kicker: string;
  title: string;
  description: string;
  filter: MediaTypeFilter;
  counts: Record<MediaTypeFilter, number>;
  onFilterChange: (value: MediaTypeFilter) => void;
  filterAriaLabel: string;
  filterLabels: Record<MediaTypeFilter, string>;
  onRefresh: () => void;
  refreshLabel: string;
}) {
  return (
    <header className="library-header">
      <div className="library-header-copy">
        <span className="library-kicker">{kicker}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <div className="library-header-actions">
        <MediaFilterBar
          value={filter}
          counts={counts}
          onChange={onFilterChange}
          ariaLabel={filterAriaLabel}
          labels={filterLabels}
        />
        <Button
          variant="raised"
          size="icon"
          className="library-refresh"
          onClick={onRefresh}
          title={refreshLabel}
          aria-label={refreshLabel}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Button>
      </div>
    </header>
  );
}
