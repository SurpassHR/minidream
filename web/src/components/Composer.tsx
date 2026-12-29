import Button from './Button';
import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { uploadImageAsset, type GenerateData } from '../api';
import { computeResolution } from '../resolution';
import { findMentionedSessionAssets, insertAssetMention, nextSessionAssetName, type SessionAsset } from '../sessionAssets';
import ImageLightbox from './ImageLightbox';
import VideoLightbox from './VideoLightbox';
import { MentionText } from '../mentionText';

type PanelId = 'preference' | null;

export interface ComposerHandle {
  focus: () => void;
}

export interface ComposerSubmitOpts {
  workflowId?: string;
  params?: Record<string, unknown>;
  images?: { name?: string; dataUrl: string }[];
  videos?: { name?: string; dataUrl: string }[];
  /** 生成比例（如 16:9 / 智能） */
  ratio?: string;
  /** 生成尺寸（MP，如 1 / 1.5 / 8） */
  size?: number;
  assets?: SessionAsset[];
}

/** 尺寸显示：1 → 1MP，1.5 → 1.5MP */
function formatSize(v: number): string {
  const n = Math.round(v * 100) / 100;
  return Number.isInteger(n) ? String(n) : String(n);
}

const Composer = forwardRef<ComposerHandle, {
  composer: GenerateData['composer'];
  value: string;
  onChange: (v: string) => void;
  onSubmit: (opts: ComposerSubmitOpts) => void;
  sessionId?: string | null;
  sessionAssets: SessionAsset[];
  onAssetUploaded?: (asset: SessionAsset) => void;
  onStop?: () => void;
  disabled?: boolean;
}>(function Composer({ composer, value, onChange,  onSubmit,
  sessionId,
  sessionAssets, onAssetUploaded, onStop, disabled }, ref) {
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  const [openPanel, setOpenPanel] = useState<PanelId>(null);
  const [ratio, setRatio] = useState(composer.preferences.ratios[0] ?? '智能');
  const sizeCfg = composer.preferences.sizes ?? { min: 0.5, max: 10, step: 0.5, default: 1 };
  const [size, setSize] = useState(sizeCfg.default);
  /** @ 提及弹窗：query 为 @ 后已输入的内容，index 为当前选中项 */
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const [previewAsset, setPreviewAsset] = useState<SessionAsset | null>(null);
  const [draggingImage, setDraggingImage] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // 输入法组合态：用不透明高亮层盖住浏览器给组合文本涂的系统高亮背景
  const [composing, setComposing] = useState(false);
  const uploadedAssetsRef = useRef<SessionAsset[]>([]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    uploadedAssetsRef.current = [];
    setUploadError(null);
  }, [sessionId]);

  useLayoutEffect(() => {
    const textarea = taRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(220, Math.max(40, textarea.scrollHeight))}px`;
  }, [value]);

  const canSend = value.trim().length > 0 && !disabled;

  const clampSize = (v: number) => Math.min(sizeCfg.max, Math.max(sizeCfg.min, v));
  // 当前比例+尺寸对应的像素预览（智能比例 → null）
  const preview = computeResolution(ratio, size);
  const sizeProgress = Math.max(0, Math.min(100, ((size - sizeCfg.min) / Math.max(0.0001, sizeCfg.max - sizeCfg.min)) * 100));
  // 「智能」是传给服务端的原始值，仅展示时翻译；计算仍用原始值
  const ratioLabel = (r: string) => (r === '智能' ? t('composer.ratioSmart') : r);

  const fetchAssetDataUrl = async (asset: SessionAsset): Promise<string | null> => {
    if (asset.url.startsWith('data:')) return asset.url;
    try {
      const response = await fetch(asset.url);
      if (!response.ok) return null;
      const blob = await response.blob();
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  };

  const fileToDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });

  const uploadImages = async (files: File[]) => {
    if (disabled || files.length === 0) return;
    const imageFiles = files.filter(file => file.type.startsWith('image/'));
    if (imageFiles.length === 0) return;
    setUploadError(null);
    for (const file of imageFiles) {
      try {
        const allAssets = [...sessionAssets, ...uploadedAssetsRef.current];
        const name = nextSessionAssetName('image', allAssets);
        const uploaded = await uploadImageAsset(await fileToDataUrl(file), name);
        const asset: SessionAsset = { ...uploaded, name };
        uploadedAssetsRef.current = [...uploadedAssetsRef.current, asset];
        onAssetUploaded?.(asset);
        const textarea = taRef.current;
        if (textarea) {
          const caret = textarea.selectionStart ?? value.length;
          const inserted = insertAssetMention(textarea.value, caret, name);
          onChange(inserted.text);
          requestAnimationFrame(() => {
            textarea.focus();
            textarea.setSelectionRange(inserted.caret, inserted.caret);
          });
        } else {
          const inserted = insertAssetMention(value, value.length, name);
          onChange(inserted.text);
        }
      } catch {
        setUploadError(t('composer.uploadFailed'));
      }
    }
  };

  const handleFilePick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) void uploadImages(files);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
    const itemFiles = files.length > 0
      ? files
      : Array.from(event.clipboardData.items)
          .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
          .map(item => item.getAsFile())
          .filter((file): file is File => file !== null);
    if (itemFiles.length === 0) return;
    event.preventDefault();
    void uploadImages(itemFiles);
  };

  const submit = async () => {
    if (!canSend) return;
    const mentioned = findMentionedSessionAssets(value, sessionAssets);
    const uploaded = await Promise.all(mentioned.map(async asset => ({
      asset,
      dataUrl: await fetchAssetDataUrl(asset),
    })));
    onSubmit({
      images: uploaded
        .filter(item => item.asset.kind === 'image' && item.dataUrl)
        .map(item => ({ name: item.asset.name, dataUrl: item.dataUrl! })),
      videos: uploaded
        .filter(item => item.asset.kind === 'video' && item.dataUrl)
        .map(item => ({ name: item.asset.name, dataUrl: item.dataUrl! })),
      assets: [...uploadedAssetsRef.current],
      ratio,
      size,
    });
    uploadedAssetsRef.current = [];
  };

  const toggle = (p: Exclude<PanelId, null>) => {
    setOpenPanel(openPanel === p ? null : p);
  };

  const filteredAssets = mention
    ? sessionAssets.filter(asset => asset.name.toLowerCase().includes(mention.query.toLowerCase()))
    : [];

  // 输入变化时检测光标前的 @，打开/更新提及弹窗
  const onInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const text = e.target.value;
    onChange(text);
    const pos = e.target.selectionStart ?? text.length;
    const match = /@([^\s@]*)$/.exec(text.slice(0, pos));
    if (match && sessionAssets.length > 0) {
      const query = match[1] ?? '';
      if (sessionAssets.some(asset => asset.name.toLowerCase().includes(query.toLowerCase()))) {
        setMention({ query, index: 0 });
        return;
      }
    }
    setMention(null);
  };

  // 把选中的 @素材名 插入文本（替换已输入的 @ 前缀与部分内容）
  const insertMention = (index: number) => {
    const ta = taRef.current;
    const item = filteredAssets[index];
    if (!ta || !item) {
      setMention(null);
      return;
    }
    const text = value;
    const pos = ta.selectionStart ?? text.length;
    const match = /@([^\s@]*)$/.exec(text.slice(0, pos));
    if (!match) {
      setMention(null);
      return;
    }
    const partial = match[1] ?? '';
    const mentionText = item.name;
    const insertAt = pos - partial.length - 1; // '@' 所在位置
    // 引用作为一个不可拆分的行内 token：后面补普通空格，让光标落在代码块外。
    const suffix = text.slice(pos);
    const separator = suffix.length === 0 || !/^\s/.test(suffix) ? ' ' : '';
    const next = text.slice(0, insertAt) + '@' + mentionText + separator + suffix;
    onChange(next);
    setMention(null);
    requestAnimationFrame(() => {
      ta.focus();
      const newPos = insertAt + 1 + mentionText.length + separator.length;
      ta.setSelectionRange(newPos, newPos);
    });
  };

  return (
    <div className="composer">
      {openPanel && <div className="composer-mask" onClick={() => setOpenPanel(null)} />}

      <div className="composer-toolbar">
        <div className="composer-mode-wrap">
          <Button
            variant="ghost"
            size="sm"
            className={`composer-mode${openPanel === 'preference' ? ' open' : ''}`}
            onClick={() => toggle('preference')}
            title={t('composer.ratioSizeTitle')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              <rect x="8.5" y="8.5" width="7" height="7" rx="1.2" stroke="currentColor" strokeWidth="1.2" opacity=".55" />
            </svg>
            {ratioLabel(ratio)} · {formatSize(size)}MP
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Button>
          <div className="composer-toolbar-spacer" />
          {openPanel === 'preference' && (
            <div className="composer-panel pref-panel">
              <div className="panel-title">{t('composer.ratio')}</div>
              <div className="pref-ratios">
                {composer.preferences.ratios.map(r => (
                  <Button
                    key={r}
                    variant="raised"
                    size="sm"
                    selected={ratio === r}
                    className="pref-ratio"
                    onClick={() => setRatio(r)}
                  >
                    {ratioLabel(r)}
                  </Button>
                ))}
              </div>

              <div className="panel-title">{t('composer.size')}</div>
              <div className="pref-size">
                <div className="pref-size-row">
                  <Button
                    variant="raised"
                    size="icon"
                    className="pref-size-btn"
                    onClick={() => setSize(prev => clampSize(Math.round((prev - sizeCfg.step) / sizeCfg.step) * sizeCfg.step))}
                    aria-label={t('composer.decreaseSize')}
                  >
                    −
                  </Button>
                  <div className="pref-size-input-wrap">
                    <input
                      className="pref-size-input"
                      type="number"
                      min={sizeCfg.min}
                      max={sizeCfg.max}
                      step={sizeCfg.step}
                      value={size}
                      onChange={e => {
                        const v = parseFloat(e.target.value);
                        setSize(Number.isFinite(v) ? clampSize(v) : sizeCfg.default);
                      }}
                    />
                    <span className="pref-size-unit">MP</span>
                  </div>
                  <Button
                    variant="raised"
                    size="icon"
                    className="pref-size-btn"
                    onClick={() => setSize(prev => clampSize(Math.round((prev + sizeCfg.step) / sizeCfg.step) * sizeCfg.step))}
                    aria-label={t('composer.increaseSize')}
                  >
                    +
                  </Button>
                </div>
                <div className="pref-size-slider">
                  <input
                    className="pref-size-range"
                    type="range"
                    min={sizeCfg.min}
                    max={sizeCfg.max}
                    step={sizeCfg.step}
                    value={size}
                    style={{ '--range-progress': `${sizeProgress}%` } as React.CSSProperties}
                    onChange={e => setSize(clampSize(parseFloat(e.target.value)))}
                  />
                  <div className="pref-size-ticks" aria-hidden="true">
                    {Array.from({ length: 11 }, (_, index) => (
                      <span key={index} className={index === 0 || index === 5 || index === 10 ? 'major' : ''} />
                    ))}
                  </div>
                </div>
                <div className="pref-size-scale">
                  <span>{formatSize(sizeCfg.min)}MP</span>
                  <span>{formatSize(sizeCfg.max)}MP</span>
                </div>
                <div className="pref-size-preview">
                  {preview ? (
                    <>
                      <span className="pref-size-preview-px">{preview.width} × {preview.height} px</span>
                      {preview.capped && (
                        <span className="pref-size-preview-hint">{t('composer.cappedHint')}</span>
                      )}
                    </>
                  ) : (
                    <span className="pref-size-preview-hint">{t('composer.smartRatioHint')}</span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="composer-toolbar-spacer" />
      </div>

      <div className="composer-card">
        <div className="composer-input-wrap">
        {mention && filteredAssets.length > 0 && (
          <div className="mention-popup">
            {filteredAssets.map((asset, i) => (
              <Button
                key={`${asset.kind}:${asset.url}`}
                type="button"
                className={`mention-item${i === mention.index ? ' active' : ''}`}
                onMouseDown={e => e.preventDefault()}
                onClick={() => insertMention(i)}
              >
                {asset.kind === 'image' ? (
                  <img src={asset.url} alt={asset.name} />
                ) : (
                  <video src={asset.url} muted playsInline preload="metadata" />
                )}
                <span className="mention-name">{asset.name}</span>
                <span className="mention-tag">{asset.kind === 'image' ? t('composer.mentionImage') : t('composer.mentionVideo')}</span>
              </Button>
            ))}
          </div>
        )}
        {uploadError && <div className="composer-drop-error">{uploadError}</div>}
        <div
          className={`composer-rich-input${draggingImage ? ' is-dragging-image' : ''}${composing ? ' is-composing' : ''}`}
          onDragEnter={event => {
            if (Array.from(event.dataTransfer.items).some(item => item.kind === 'file' && item.type.startsWith('image/'))) setDraggingImage(true);
          }}
          onDragOver={event => {
            if (Array.from(event.dataTransfer.items).some(item => item.kind === 'file' && item.type.startsWith('image/'))) event.preventDefault();
          }}
          onDragLeave={event => {
            if (event.currentTarget === event.target) setDraggingImage(false);
          }}
          onDrop={event => {
            const files = Array.from(event.dataTransfer.files).filter(file => file.type.startsWith('image/'));
            if (files.length === 0) return;
            event.preventDefault();
            setDraggingImage(false);
            void uploadImages(files);
          }}
        >
          <div
            ref={highlightRef}
            className="composer-input-highlight"
            aria-hidden="true"
          >
            <MentionText
              value={value}
              assets={sessionAssets}
              onOpen={setPreviewAsset}
              tokenClassName="composer-mention-token"
            />
          </div>
          <textarea
            ref={taRef}
            className="composer-input composer-input-editor"
          rows={1}
          placeholder={t('composer.placeholder')}
          value={value}
          onChange={onInputChange}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onPaste={handlePaste}
          onScroll={event => {
            if (highlightRef.current) {
              highlightRef.current.scrollTop = event.currentTarget.scrollTop;
              highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            window.setTimeout(() => setMention(null), 120);
          }}
          onKeyDown={e => {
            // 阻止光标进入已识别的 @素材 token，并让 Backspace/Delete 一次删除整个引用。
            const caret = e.currentTarget.selectionStart ?? 0;
            const selectionEnd = e.currentTarget.selectionEnd ?? caret;
            if (caret === selectionEnd) {
              const tokenPattern = /@(image\d+|video\d+)(?![\w])/gi;
              let tokenMatch: RegExpExecArray | null;
              while ((tokenMatch = tokenPattern.exec(value))) {
                const start = tokenMatch.index;
                const end = start + tokenMatch[0].length;
                if (e.key === 'ArrowLeft' && caret > start && caret <= end) {
                  e.preventDefault();
                  e.currentTarget.setSelectionRange(start, start);
                  return;
                }
                if (e.key === 'ArrowRight' && caret >= start && caret < end) {
                  e.preventDefault();
                  e.currentTarget.setSelectionRange(end, end);
                  return;
                }
                if (e.key === 'Backspace' && caret === end) {
                  e.preventDefault();
                  onChange(value.slice(0, start) + value.slice(end));
                  requestAnimationFrame(() => {
                    taRef.current?.focus();
                    taRef.current?.setSelectionRange(start, start);
                  });
                  return;
                }
                if (e.key === 'Delete' && caret === start) {
                  e.preventDefault();
                  onChange(value.slice(0, start) + value.slice(end));
                  requestAnimationFrame(() => {
                    taRef.current?.focus();
                    taRef.current?.setSelectionRange(start, start);
                  });
                  return;
                }
              }
            }
            if (mention) {
              const count = filteredAssets.length;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMention(m => (m ? { ...m, index: (m.index + 1) % count } : m));
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMention(m => (m ? { ...m, index: (m.index - 1 + count) % count } : m));
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                insertMention(mention.index);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setMention(null);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          />
        </div>
      </div>

      <div className="composer-bottom">
        <div className="composer-actions-left">
          <input
            ref={fileInputRef}
            className="composer-file-input"
            type="file"
            accept="image/*"
            multiple
            onChange={handleFilePick}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="composer-plus-btn"
            onClick={() => fileInputRef.current?.click()}
            title={t('composer.addContext')}
            aria-label={t('composer.addContext')}
          >
            <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M9 3.5v11M3.5 9h11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </Button>
          <div className="composer-model" title={t('composer.autoRouteHint')}>
            <svg className="composer-model-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="composer-spark-gradient" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#8fc0ff" />
                  <stop offset="1" stopColor="#3a7cf0" />
                </linearGradient>
              </defs>
              <path d="M12 2.2c1.1 5.5 2.7 7.1 8.2 8.2v1.2c-5.5 1.1-7.1 2.7-8.2 8.2h-1.2c-1.1-5.5-2.7-7.1-8.2-8.2v-1.2c5.5-1.1 7.1-2.7 8.2-8.2h1.2Z" fill="url(#composer-spark-gradient)" />
              <path d="M18.6 3.4c.4 2 1 2.6 3 3v.5c-2 .4-2.6 1-3 3h-.5c-.4-2-1-2.6-3-3v-.5c2-.4 2.6-1 3-3h.5Z" fill="#6aa4ff" />
            </svg>
            <span>{t('composer.autoRoute')}</span>
          </div>
        </div>

        <div className="composer-actions">
          {disabled ? (
            <Button
              className="composer-stop"
              onClick={onStop}
              title={t('composer.stopTitle')}
              aria-label={t('composer.stopTitle')}
            >
              <span className="composer-stop-icon" />
              {t('composer.stop')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="icon"
              className={`composer-send${canSend ? ' enabled' : ''}`}
              disabled={!canSend}
              onClick={submit}
              title={t('common.send')}
              aria-label={t('common.send')}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Button>
          )}
        </div>
      </div>
      </div>
      {previewAsset && createPortal(
        previewAsset.kind === 'image' ? (
          <ImageLightbox
            image={{ url: previewAsset.url, alt: previewAsset.name, generation: previewAsset.generation }}
            onClose={() => setPreviewAsset(null)}
          />
        ) : (
          <VideoLightbox
            src={previewAsset.url}
            name={previewAsset.name}
            generation={previewAsset.generation}
            onClose={() => setPreviewAsset(null)}
          />
        ),
        document.body,
      )}
    </div>
  );
});

export default Composer;
