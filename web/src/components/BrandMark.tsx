export default function BrandMark({
  size = 24,
  plain = false,
  className = '',
}: {
  size?: number;
  plain?: boolean;
  className?: string;
}) {
  const glyph = (
    <svg width={plain ? size : Math.round(size * 0.68)} height={plain ? size : Math.round(size * 0.68)} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <path
        d="M32 7.5c2.7 13.6 6.5 17.4 20.1 20.1v.8C38.5 31.1 34.7 34.9 32 48.5h-.8C28.5 34.9 24.7 31.1 11.1 28.4v-.8C24.7 24.9 28.5 21.1 31.2 7.5H32Z"
        fill="currentColor"
      />
      <path
        d="M49.5 11.5c.8 4.2 2 5.4 6.2 6.2v.6c-4.2.8-5.4 2-6.2 6.2h-.6c-.8-4.2-2-5.4-6.2-6.2v-.6c4.2-.8 5.4-2 6.2-6.2h.6Z"
        fill="currentColor"
        opacity=".72"
      />
    </svg>
  );

  if (plain) {
    return <span className={`brand-glyph ${className}`} aria-hidden="true">{glyph}</span>;
  }

  return (
    <span
      className={`brand-mark ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(6, Math.round(size * 0.29)),
      }}
      aria-hidden="true"
    >
      {glyph}
    </span>
  );
}
