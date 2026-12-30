import Button from './Button';
import { useTranslation } from 'react-i18next';
import { VideoPreview } from './VideoPreview';
import { setMediaDragData } from '../mediaDrag';
import { IconTrash } from './Icons';

export interface MediaCardProps {
  url: string;
  filename: string;
  kind: string;
  createdAt: number;
  size?: number;
  onPreview?: () => void;
  onDelete?: () => void;
  deleteLabel?: string;
  /** 卡片底部附加操作，例如“添加到资产” */
  footer?: React.ReactNode;
}

export function formatMediaDate(value: number): string {
  return new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}

export function formatMediaSize(bytes?: number): string {
  if (!Number.isFinite(bytes) || (bytes ?? 0) <= 0) return '';
  if ((bytes as number) < 1024 * 1024) return `${Math.max(1, Math.round((bytes as number) / 1024))} KB`;
  return `${((bytes as number) / (1024 * 1024)).toFixed(1)} MB`;
}

export default function MediaCard({
  url,
  filename,
  kind,
  createdAt,
  size,
  onPreview,
  onDelete,
  deleteLabel,
  footer,
}: MediaCardProps) {
  const { t } = useTranslation();
  const sizeText = formatMediaSize(size);
  return (
    <article className={`asset-card ${kind}`}>
      <div className="asset-media">
        {kind === 'video' ? (
          <VideoPreview className="asset-video" src={url} />
        ) : (
          <button
            type="button"
            className="asset-image-button"
            onClick={onPreview}
            aria-label={t('assetsView.previewAria', { name: filename })}
          >
            <img
              src={url}
              alt={filename}
              loading="lazy"
              draggable
              onDragStart={event => setMediaDragData(event, { kind: 'image', url, filename })}
            />
          </button>
        )}
        <span className="asset-kind-badge">{kind === 'video' ? t('common.kindVideo') : t('common.kindImage')}</span>
        {onDelete && (
          <Button
            className="asset-delete"
            onClick={onDelete}
            title={deleteLabel}
            aria-label={deleteLabel}
          >
            <IconTrash size={14} strokeWidth={1.8} />
          </Button>
        )}
      </div>
      <div className="asset-card-body">
        <div className="asset-name" title={filename}>{filename}</div>
        <div className="asset-meta">
          <span>{formatMediaDate(createdAt)}</span>
          {sizeText && <span>{sizeText}</span>}
        </div>
      </div>
      {footer}
    </article>
  );
}
