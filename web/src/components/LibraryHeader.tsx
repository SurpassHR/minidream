import Button from './Button';
import MediaFilterBar, { type MediaTypeFilter } from './MediaFilterBar';
import { IconRefresh } from './Icons';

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
          <IconRefresh size={15} strokeWidth={1.8} />
        </Button>
      </div>
    </header>
  );
}
