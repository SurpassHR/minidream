import Button from './Button';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import type { LightboxImage } from './ImageLightbox';

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 视频查看器：
 * - 中央舞台按视频真实宽高比同时约束宽高，竖屏/横屏都不产生超大黑边
 * - 顶部标题与操作栏 + 右侧生成信息面板
 * - Esc / 点击背景关闭
 */
export default function VideoLightbox({
  src,
  name,
  generation,
  onClose,
}: {
  src: string;
  name: string;
  generation?: LightboxImage['generation'];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [infoOpen, setInfoOpen] = useState(Boolean(generation));
  const [copied, setCopied] = useState(false);
  const [copiedTimer, setCopiedTimer] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [canvasSize, setCanvasSize] = useState({ w: 0, h: 0 });
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    setInfoOpen(Boolean(generation));
    setCopied(false);
    setNaturalSize(null);
    setLoadError(false);
  }, [src, generation]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => () => {
    if (copiedTimer !== null) window.clearTimeout(copiedTimer);
  }, [copiedTimer]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setCanvasSize({ w: Math.max(0, Math.floor(rect.width)), h: Math.max(0, Math.floor(rect.height)) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const useNaturalRatio = Boolean(naturalSize && naturalSize.w > 0 && naturalSize.h > 0);
  const videoStyle = useMemo<CSSProperties>(() => {
    if (!useNaturalRatio || !naturalSize || canvasSize.w <= 0 || canvasSize.h <= 0) {
      return { maxWidth: '100%', maxHeight: '100%' };
    }
    const ratio = naturalSize.w / naturalSize.h;
    let width = canvasSize.w;
    let height = width / ratio;
    if (height > canvasSize.h) {
      height = canvasSize.h;
      width = height * ratio;
    }
    return {
      width: `${Math.max(1, Math.round(width))}px`,
      height: `${Math.max(1, Math.round(height))}px`,
    };
  }, [canvasSize.h, canvasSize.w, naturalSize, useNaturalRatio]);

  const copyPrompt = useCallback(async () => {
    if (!generation?.prompt) return;
    try {
      await navigator.clipboard.writeText(generation.prompt);
      setCopied(true);
      if (copiedTimer !== null) window.clearTimeout(copiedTimer);
      const timer = window.setTimeout(() => {
        setCopied(false);
        setCopiedTimer(null);
      }, 1600);
      setCopiedTimer(timer);
    } catch {
      setCopied(false);
    }
  }, [copiedTimer, generation?.prompt]);

  return (
    <div
      className="video-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={t('assets.videoPreviewAria', { name })}
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header className="video-viewer-topbar" onMouseDown={event => event.stopPropagation()}>
        <div className="video-viewer-title" title={name}>{name}</div>
        <div className="video-viewer-actions">
          {generation && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={`video-viewer-icon-btn${infoOpen ? ' is-active' : ''}`}
              aria-label={t('lightbox.infoToggle')}
              title={t('lightbox.infoToggle')}
              onClick={() => setInfoOpen(open => !open)}
            >
              i
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="video-viewer-icon-btn is-close"
            aria-label={t('assets.closeVideoPreview')}
            title={t('assets.closeVideoPreview')}
            onClick={onClose}
          >
            ×
          </Button>
        </div>
      </header>

      <div className="video-viewer-stage">
        <div className="video-viewer-canvas" ref={canvasRef}>
          <video
            ref={videoRef}
            className="video-viewer-player"
            src={src}
            style={videoStyle}
            controls
            playsInline
            preload="auto"
            onLoadedMetadata={event => {
              const video = event.currentTarget;
              if (video.videoWidth > 0 && video.videoHeight > 0) {
                setNaturalSize({ w: video.videoWidth, h: video.videoHeight });
                setLoadError(false);
              }
            }}
            onLoadedData={event => {
              const video = event.currentTarget;
              if (!naturalSize && video.videoWidth > 0 && video.videoHeight > 0) {
                setNaturalSize({ w: video.videoWidth, h: video.videoHeight });
              }
              setLoadError(false);
            }}
            onError={() => setLoadError(true)}
          />
          {loadError && <div className="video-viewer-error">{t('assets.videoLoadError')}</div>}
        </div>
      </div>

      {infoOpen && generation && (
        <aside className="video-viewer-info" onMouseDown={event => event.stopPropagation()}>
          <div className="lightbox-info-head">
            <strong>{t('lightbox.infoTitle')}</strong>
            <Button
              className="lightbox-info-close"
              aria-label={t('lightbox.infoClose')}
              title={t('lightbox.infoClose')}
              onClick={() => setInfoOpen(false)}
            >
              ×
            </Button>
          </div>
          <div className="lightbox-info-section">
            <div className="lightbox-info-label">{t('lightbox.prompt')}</div>
            <pre className="lightbox-prompt"><code>{generation.prompt || t('lightbox.notRecorded')}</code></pre>
            {generation.prompt && (
              <Button className="lightbox-copy" onClick={() => void copyPrompt()}>
                {copied ? t('lightbox.copied') : t('lightbox.copyPrompt')}
              </Button>
            )}
          </div>
          <dl className="lightbox-info-list">
            {generation.workflowId && (
              <div><dt>{t('lightbox.workflow')}</dt><dd>{generation.workflowId}</dd></div>
            )}
            {naturalSize && (
              <div><dt>{t('lightbox.resolution')}</dt><dd>{naturalSize.w} × {naturalSize.h} px</dd></div>
            )}
            {generation.ratio && (
              <div><dt>{t('lightbox.ratio')}</dt><dd>{generation.ratio}</dd></div>
            )}
            {generation.size !== undefined && (
              <div><dt>{t('lightbox.size')}</dt><dd>{generation.size} MP</dd></div>
            )}
            {generation.createdAt && (
              <div>
                <dt>{t('lightbox.createdAt')}</dt>
                <dd>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(generation.createdAt)}</dd>
              </div>
            )}
          </dl>
          {generation.params && Object.keys(generation.params).length > 0 && (
            <div className="lightbox-info-section">
              <div className="lightbox-info-label">{t('lightbox.params')}</div>
              <dl className="lightbox-params">
                {Object.entries(generation.params)
                  .filter(([, value]) => value !== undefined && value !== null)
                  .map(([key, value]) => (
                    <div key={key}><dt>{key}</dt><dd>{formatValue(value)}</dd></div>
                  ))}
              </dl>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
