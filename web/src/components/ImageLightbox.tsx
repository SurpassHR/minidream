import Button from './Button';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';

export interface LightboxImage {
  url: string;
  alt: string;
  generation?: {
    taskId?: string;
    workflowId?: string;
    prompt?: string;
    params?: Record<string, unknown>;
    ratio?: string;
    size?: number;
    createdAt?: number;
  };
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 12;
const ZOOM_STEP = 1.18;
const FIT_PADDING = 40;

/**
 * 图片灯箱：
 * - 顶部标题栏 + 中央舞台 + 右侧生成信息面板 + 底部悬浮缩放工具条
 * - 滚轮/按钮缩放，拖拽平移，双击适配，Esc 关闭
 */
export default function ImageLightbox({
  image,
  onClose,
}: {
  image: LightboxImage;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [baseScale, setBaseScale] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [fitted, setFitted] = useState(false);
  const [infoOpen, setInfoOpen] = useState(Boolean(image.generation));
  const [copied, setCopied] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef({ mx: 0, my: 0, ox: 0, oy: 0 });
  const dragMovedRef = useRef(false);

  useEffect(() => {
    setBaseScale(1);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setNaturalSize(null);
    setFitted(false);
    setInfoOpen(Boolean(image.generation));
    setCopied(false);
  }, [image.url, image.generation]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const fitImage = useCallback(() => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img || !img.naturalWidth || !img.naturalHeight) return;
    setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
    const scale = Math.min(
      (stage.clientWidth - FIT_PADDING * 2) / img.naturalWidth,
      (stage.clientHeight - FIT_PADDING * 2) / img.naturalHeight,
      1,
    );
    setBaseScale(scale);
    setZoom(1);
    setOffset({
      x: (stage.clientWidth - img.naturalWidth * scale) / 2,
      y: (stage.clientHeight - img.naturalHeight * scale) / 2,
    });
    setFitted(true);
  }, []);

  // 面板开合/窗口尺寸变化后重新适配，避免图片被面板遮挡
  useEffect(() => {
    const id = window.requestAnimationFrame(fitImage);
    return () => window.cancelAnimationFrame(id);
  }, [infoOpen, fitImage]);

  useEffect(() => {
    const onResize = () => fitImage();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fitImage]);

  // 缓存图片可能不触发 onLoad：布局完成后立即适配，避免以原始尺寸闪现
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) fitImage();
  }, [image.url, fitImage]);

  const zoomBy = useCallback(
    (factor: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const cx = stage.clientWidth / 2;
      const cy = stage.clientHeight / 2;
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor));
      const k = next / zoom;
      setOffset(prev => ({
        x: cx - (cx - prev.x) * k,
        y: cy - (cy - prev.y) * k,
      }));
      setZoom(next);
    },
    [zoom],
  );

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const stage = stageRef.current;
      const img = imgRef.current;
      if (!stage || !img) return;
      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor));
      const k = next / zoom;
      setOffset(prev => ({
        x: cx - (cx - prev.x) * k,
        y: cy - (cy - prev.y) * k,
      }));
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom]);

  const onMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    setDragging(true);
    dragMovedRef.current = false;
    dragStartRef.current = { mx: e.clientX, my: e.clientY, ox: offset.x, oy: offset.y };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!dragging) return;
    const { mx, my, ox, oy } = dragStartRef.current;
    const dx = e.clientX - mx;
    const dy = e.clientY - my;
    if (Math.abs(dx) + Math.abs(dy) > 4) dragMovedRef.current = true;
    setOffset({ x: ox + dx, y: oy + dy });
  };

  const endDrag = () => setDragging(false);

  const formatValue = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  };

  const copyPrompt = async () => {
    const prompt = image.generation?.prompt;
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const handleStageClick = () => {
    if (dragMovedRef.current) {
      dragMovedRef.current = false;
      return;
    }
    onClose();
  };

  const params = image.generation?.params
    ? Object.entries(image.generation.params).filter(([, value]) => value !== undefined && value !== null)
    : [];

  return (
    <div
      className={`lightbox lightbox-v2${dragging ? ' dragging' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={t('lightbox.ariaLabel')}
    >
      <header className="lightbox-topbar" onClick={e => e.stopPropagation()}>
        <div className="lightbox-heading">
          <span className="lightbox-heading-eyebrow">{t('lightbox.preview')}</span>
          <span className="lightbox-heading-title" title={image.alt}>{image.alt || t('lightbox.ariaLabel')}</span>
        </div>
        <div className="lightbox-topbar-actions">
          {naturalSize && (
            <span className="lightbox-heading-meta">{naturalSize.w} × {naturalSize.h}</span>
          )}
          {image.generation && (
            <Button
              className={`lightbox-info-toggle${infoOpen ? ' active' : ''}`}
              onClick={() => setInfoOpen(open => !open)}
              title={t('lightbox.infoToggle')}
              aria-label={t('lightbox.infoToggle')}
              aria-pressed={infoOpen}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.3" />
                <path d="M8 7.2v3.6M8 5.1h.01" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
              <span>{t('lightbox.infoTitle')}</span>
            </Button>
          )}
          <Button
            className="lightbox-close-btn"
            aria-label={t('lightbox.closeAria')}
            title={t('lightbox.closeAria')}
            onClick={onClose}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m3.5 3.5 9 9m0-9-9 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </Button>
        </div>
      </header>

      <div className={`lightbox-body${infoOpen && image.generation ? ' with-info' : ''}`}>
        <div
          ref={stageRef}
          className="lightbox-stage"
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={endDrag}
          onMouseLeave={endDrag}
          onClick={handleStageClick}
          onDoubleClick={e => {
            e.stopPropagation();
            fitImage();
          }}
        >
          <img
            ref={imgRef}
            className="lightbox-img"
            src={image.url}
            alt={image.alt}
            draggable={false}
            onLoad={fitImage}
            onClick={e => e.stopPropagation()}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${baseScale * zoom})`,
              opacity: fitted ? 1 : 0,
            }}
          />
          <div className="lightbox-stage-hint">{t('lightbox.hint')}</div>
        </div>

        {infoOpen && image.generation && (
          <aside className="lightbox-info" onClick={e => e.stopPropagation()}>
            <div className="lightbox-info-head">
              <div>
                <div className="lightbox-info-eyebrow">{t('lightbox.infoTitle')}</div>
                {image.generation.workflowId && (
                  <div className="lightbox-info-workflow">{image.generation.workflowId}</div>
                )}
              </div>
              <Button
                className="lightbox-info-close"
                aria-label={t('lightbox.infoClose')}
                title={t('lightbox.infoClose')}
                onClick={() => setInfoOpen(false)}
              >
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="m3 3 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              </Button>
            </div>

            <section className="lightbox-info-section">
              <div className="lightbox-info-section-head">
                <span className="lightbox-info-label">{t('lightbox.prompt')}</span>
                {image.generation.prompt && (
                  <Button className="lightbox-copy" onClick={() => void copyPrompt()}>
                    {copied ? t('lightbox.copied') : t('lightbox.copyPrompt')}
                  </Button>
                )}
              </div>
              <pre className="lightbox-prompt"><code>{image.generation.prompt || t('lightbox.notRecorded')}</code></pre>
            </section>

            <dl className="lightbox-info-list">
              {image.generation.workflowId && (
                <div><dt>{t('lightbox.workflow')}</dt><dd>{image.generation.workflowId}</dd></div>
              )}
              {naturalSize && (
                <div><dt>{t('lightbox.resolution')}</dt><dd>{naturalSize.w} × {naturalSize.h} px</dd></div>
              )}
              {image.generation.ratio && (
                <div><dt>{t('lightbox.ratio')}</dt><dd>{image.generation.ratio}</dd></div>
              )}
              {image.generation.size !== undefined && (
                <div><dt>{t('lightbox.size')}</dt><dd>{image.generation.size} MP</dd></div>
              )}
              {image.generation.createdAt && (
                <div>
                  <dt>{t('lightbox.createdAt')}</dt>
                  <dd>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(image.generation.createdAt)}</dd>
                </div>
              )}
            </dl>

            {params.length > 0 && (
              <section className="lightbox-info-section">
                <div className="lightbox-info-label">{t('lightbox.params')}</div>
                <dl className="lightbox-params">
                  {params.map(([key, value]) => (
                    <div key={key}><dt>{key}</dt><dd>{formatValue(value)}</dd></div>
                  ))}
                </dl>
              </section>
            )}
          </aside>
        )}
      </div>

      <footer className="lightbox-toolbar" onClick={e => e.stopPropagation()}>
        <div className="lightbox-zoom-group">
          <Button
            className="lightbox-tool-btn"
            aria-label={t('lightbox.zoomOut')}
            title={t('lightbox.zoomOut')}
            onClick={() => zoomBy(1 / ZOOM_STEP)}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </Button>
          <span className="lightbox-zoom">{Math.round(zoom * 100)}%</span>
          <Button
            className="lightbox-tool-btn"
            aria-label={t('lightbox.zoomIn')}
            title={t('lightbox.zoomIn')}
            onClick={() => zoomBy(ZOOM_STEP)}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3.5 8h9M8 3.5v9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </Button>
          <span className="lightbox-toolbar-divider" />
          <Button
            className="lightbox-tool-btn"
            aria-label={t('lightbox.fit')}
            title={t('lightbox.fit')}
            onClick={fitImage}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Button>
        </div>
        {naturalSize && (
          <span className="lightbox-size">{naturalSize.w} × {naturalSize.h} px</span>
        )}
      </footer>
    </div>
  );
}
