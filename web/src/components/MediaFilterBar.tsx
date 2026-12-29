export type MediaTypeFilter = 'all' | 'image' | 'video';

export default function MediaFilterBar({
  value,
  counts,
  onChange,
  ariaLabel,
  labels,
}: {
  value: MediaTypeFilter;
  counts: Record<MediaTypeFilter, number>;
  onChange: (value: MediaTypeFilter) => void;
  ariaLabel: string;
  labels: Record<MediaTypeFilter, string>;
}) {
  return (
    <div className="assets-filters" role="tablist" aria-label={ariaLabel}>
      {(['all', 'image', 'video'] as const).map(kind => (
        <button
          key={kind}
          type="button"
          role="tab"
          aria-selected={value === kind}
          className={`assets-filter${value === kind ? ' active' : ''}`}
          onClick={() => onChange(kind)}
        >
          {labels[kind]}
          <span className="assets-filter-count">{counts[kind]}</span>
        </button>
      ))}
    </div>
  );
}
