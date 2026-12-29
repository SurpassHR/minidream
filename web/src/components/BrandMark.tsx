import { useId } from 'react';

export default function BrandMark({
  size = 24,
  plain = false,
  className = '',
}: {
  size?: number;
  plain?: boolean;
  className?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const prismId = `md-prism-${uid}`;
  const sparkId = `md-spark-${uid}`;
  const iconSize = plain ? size : Math.round(size * 0.78);

  const glyph = (
    <svg
      width={iconSize}
      height={iconSize}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      {plain && (
        <defs>
          <linearGradient id={prismId} x1="8" y1="54" x2="56" y2="10" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1e40af" />
            <stop offset="52%" stopColor="#2563eb" />
            <stop offset="100%" stopColor="#06b6d4" />
          </linearGradient>
          <linearGradient id={sparkId} x1="24" y1="8" x2="40" y2="26" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#67e8f9" />
            <stop offset="100%" stopColor="#3b82f6" />
          </linearGradient>
        </defs>
      )}
      <path
        d="M11 49V23.5c0-2.6 3.1-3.9 4.9-2.1L32 37.5l16.1-16.1c1.8-1.8 4.9-.5 4.9 2.1V49a4 4 0 0 1-4 4h-4.5a3 3 0 0 1-3-3V35.2l-7.2 7.2a3.2 3.2 0 0 1-4.6 0l-7.2-7.2V50a3 3 0 0 1-3 3H15a4 4 0 0 1-4-4Z"
        fill={plain ? `url(#${prismId})` : '#ffffff'}
      />
      <path
        d="M32 37.5 48.1 21.4c1.8-1.8 4.9-.5 4.9 2.1V49a4 4 0 0 1-4 4h-4.5a3 3 0 0 1-3-3V35.2L32 44.7v-7.2Z"
        fill={plain ? '#06b6d4' : '#e0f2fe'}
        fillOpacity={plain ? 0.34 : 0.42}
      />
      <path
        d="M32 7.5c1.1 5.6 2.8 7.3 8.4 8.4-5.6 1.1-7.3 2.8-8.4 8.4-1.1-5.6-2.8-7.3-8.4-8.4 5.6-1.1 7.3-2.8 8.4-8.4Z"
        fill={plain ? `url(#${sparkId})` : '#ffffff'}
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
        borderRadius: Math.max(7, Math.round(size * 0.3)),
      }}
      aria-hidden="true"
    >
      {glyph}
    </span>
  );
}
