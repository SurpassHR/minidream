import Button from './Button';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { uploadImageAsset, uploadVideoAsset, type GenerateData, type WorkflowInput, type WorkflowSpec } from '../api';
import { computeResolution } from '../resolution';
import { findMentionedSessionAssets, insertAssetMention, nextSessionAssetName, type SessionAsset } from '../sessionAssets';
import ImageLightbox from './ImageLightbox';
import VideoLightbox from './VideoLightbox';
import { MentionText } from '../mentionText';
import { getMediaDragData, hasMediaDragData } from '../mediaDrag';
import { IconArrowUp, IconAspectRatio, IconCheck, IconChevronDown, IconPlus, IconSparkles } from './Icons';

type PanelId = 'preference' | 'model' | null;
const COMPOSER_WORKFLOW_KEY = 'minidream.composerWorkflowId';

function readStoredWorkflowId(): string {
  try {
    return localStorage.getItem(COMPOSER_WORKFLOW_KEY) ?? '';
  } catch {
    return '';
  }
}

export interface ComposerHandle {
  focus: () => void;
  restoreAssets: (assets: SessionAsset[], text: string) => void;
  addAsset: (asset: SessionAsset) => void;
}

export interface ComposerSubmitOpts {
  workflowId?: string;
  params?: Record<string, unknown>;
  images?: { name?: string; dataUrl: string; slotId?: string; slotLabel?: string }[];
  videos?: { name?: string; dataUrl: string; slotId?: string; slotLabel?: string }[];
  /** 生成比例（如 16:9 / 智能） */
  ratio?: string;
  /** 生成尺寸（MP，如 1 / 1.5 / 8） */
  size?: number;
  assets?: SessionAsset[];
}

interface SlotMediaItem {
  id: string;
  kind: 'image' | 'video';
  name: string;
  filename: string;
  url: string;
  dataUrl: string;
  slotId: string;
  slotLabel: string;
}

function slotMinRequired(slot: WorkflowInput): number {
  return Math.max(slot.required ? 1 : 0, typeof slot.min === 'number' && slot.min > 0 ? slot.min : 0);
}

function slotMaxCap(slot: WorkflowInput): number {
  return slot.type === 'file_list'
    ? (typeof slot.max === 'number' && slot.max > 0 ? slot.max : Infinity)
    : 1;
}

/** 尺寸显示：1 → 1MP，1.5 → 1.5MP */
function formatSize(v: number): string {
  const n = Math.round(v * 100) / 100;
  return Number.isInteger(n) ? String(n) : String(n);
}

const Composer = forwardRef<ComposerHandle, {
  composer: GenerateData['composer'];
  workflows?: WorkflowSpec[];
  value: string;
  onChange: (v: string) => void;
  onSubmit: (opts: ComposerSubmitOpts) => void;
  sessionId?: string | null;
  sessionAssets: SessionAsset[];
  onAssetUploaded?: (asset: SessionAsset) => void;
  onStop?: () => void;
  disabled?: boolean;
}>(function Composer({ composer, workflows = [], value, onChange, onSubmit,
  sessionId,
  sessionAssets, onAssetUploaded, onStop, disabled }, ref) {
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  const [openPanel, setOpenPanel] = useState<PanelId>(null);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>(readStoredWorkflowId);
  const [modelQuery, setModelQuery] = useState('');
  const [slotMedia, setSlotMedia] = useState<Record<string, SlotMediaItem[]>>({});
  const [uploadingSlotId, setUploadingSlotId] = useState<string | null>(null);
  const [dragOverSlotId, setDragOverSlotId] = useState<string | null>(null);
  const [slotAttemptedSubmit, setSlotAttemptedSubmit] = useState(false);
  const [ratio, setRatio] = useState(composer.preferences.ratios[0] ?? '智能');
  const sizeCfg = composer.preferences.sizes ?? { min: 0.5, max: 10, step: 0.5, default: 1 };
  const [size, setSize] = useState(sizeCfg.default);
  /** @ 提及弹窗：query 为 @ 后已输入的内容，index 为当前选中项 */
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const [previewAsset, setPreviewAsset] = useState<SessionAsset | null>(null);
  const [draggingImage, setDraggingImage] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const composingRef = useRef(false);
  const uploadedAssetsRef = useRef<SessionAsset[]>([]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const unifiedSlotInputRef = useRef<HTMLInputElement>(null);

  const selectedWorkflow = selectedWorkflowId
    ? workflows.find(w => w.id === selectedWorkflowId) ?? null
    : null;
  const mediaSlots: WorkflowInput[] = selectedWorkflow
    ? selectedWorkflow.inputs.filter(i => !i.hidden && (i.kind === 'image' || i.kind === 'video'))
    : [];
  const missingRequiredSlots = mediaSlots.filter(
    slot => (slotMedia[slot.id]?.length ?? 0) < slotMinRequired(slot),
  );
  const allSlotItems = mediaSlots.flatMap(slot => slotMedia[slot.id] ?? []);
  const availableSlots = mediaSlots.filter(slot => (slotMedia[slot.id]?.length ?? 0) < slotMaxCap(slot));
  const hasSlotCapacity = availableSlots.length > 0;
  const totalMaxCapacity = mediaSlots.reduce((sum, slot) => sum + slotMaxCap(slot), 0);
  const totalRemaining = availableSlots.reduce(
    (sum, slot) => sum + (slotMaxCap(slot) - (slotMedia[slot.id]?.length ?? 0)),
    0,
  );
  const acceptsImage = availableSlots.some(slot => slot.kind === 'image');
  const acceptsVideo = availableSlots.some(slot => slot.kind === 'video');
  const unifiedAccept = acceptsImage && acceptsVideo
    ? 'image/*,video/*'
    : acceptsVideo
      ? 'video/*'
      : 'image/*';
  const unifiedSlotLabel = mediaSlots.length === 1
    ? mediaSlots[0]!.label
    : acceptsImage && acceptsVideo
      ? t('composer.slotMediaRef')
      : acceptsVideo
        ? t('composer.slotVideoRef')
        : t('composer.slotImageRef');
  const unifiedSlotTitle = mediaSlots
    .map(slot => `${slot.label}${slotMinRequired(slot) > 0 ? ` (${t('composer.slotRequiredBadge')})` : ''}`)
    .join(' / ');

  const addAndMentionAsset = (asset: SessionAsset) => {
    if (!asset.url) return;
    const allAssets = [...sessionAssets, ...uploadedAssetsRef.current];
    const existing = allAssets.find(item => item.url === asset.url && item.kind === asset.kind);
    const named: SessionAsset = existing ?? {
      ...asset,
      name: nextSessionAssetName(asset.kind, allAssets),
    };
    if (!existing) {
      uploadedAssetsRef.current = [...uploadedAssetsRef.current, named];
      onAssetUploaded?.(named);
    }
    const textarea = taRef.current;
    const currentText = textarea?.value ?? value;
    const caret = textarea?.selectionStart ?? currentText.length;
    const inserted = insertAssetMention(currentText, caret, named.name);
    onChange(inserted.text);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(inserted.caret, inserted.caret);
    });
  };

  useImperativeHandle(ref, () => ({
    focus: () => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      const len = ta.value.length;
      ta.setSelectionRange(len, len);
    },
    restoreAssets: (assets: SessionAsset[], text: string) => {
      if (assets.length === 0) return;
      const seenUploaded = new Set(uploadedAssetsRef.current.map(a => a.url));
      const mergedUploaded = [...uploadedAssetsRef.current];
      for (const asset of assets) {
        if (!asset.url || seenUploaded.has(asset.url)) continue;
        seenUploaded.add(asset.url);
        mergedUploaded.push(asset);
      }
      uploadedAssetsRef.current = mergedUploaded;

      if (mediaSlots.length === 0) return;
      const toRestore = assets.filter(asset => {
        if (!asset.url) return false;
        const escapedName = asset.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const mentionedInline = new RegExp(`@${escapedName}(?![\\w])`, 'i').test(text);
        return !mentionedInline;
      });
      if (toRestore.length === 0) return;

      setSlotMedia(prev => {
        const counts: Record<string, number> = {};
        const existingUrls = new Set<string>();
        for (const slot of mediaSlots) {
          const list = prev[slot.id] ?? [];
          counts[slot.id] = list.length;
          for (const item of list) existingUrls.add(item.url);
        }
        let next: Record<string, SlotMediaItem[]> | null = null;
        for (const asset of toRestore) {
          if (existingUrls.has(asset.url)) continue;
          const openSameKind = mediaSlots.filter(
            slot => slot.kind === asset.kind && (counts[slot.id] ?? 0) < slotMaxCap(slot),
          );
          if (openSameKind.length === 0) continue;
          const target =
            openSameKind.find(slot => (counts[slot.id] ?? 0) < slotMinRequired(slot)) ??
            openSameKind[0]!;
          const item: SlotMediaItem = {
            id: `${target.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: asset.kind,
            name: asset.name,
            filename: asset.filename ?? asset.name,
            url: asset.url,
            dataUrl: asset.url.startsWith('data:') ? asset.url : '',
            slotId: target.id,
            slotLabel: target.label,
          };
          if (!next) next = { ...prev };
          const isList = target.type === 'file_list';
          next[target.id] = isList ? [...(next[target.id] ?? []), item] : [item];
          counts[target.id] = (counts[target.id] ?? 0) + 1;
          existingUrls.add(asset.url);
        }
        return next ?? prev;
      });
    },
    addAsset: (asset: SessionAsset) => {
      addAndMentionAsset(asset);
    },
  }));

  useEffect(() => {
    uploadedAssetsRef.current = [];
    setSlotMedia({});
    setSlotAttemptedSubmit(false);
    setUploadError(null);
  }, [sessionId]);

  useEffect(() => {
    setSlotAttemptedSubmit(false);
    setSlotMedia(prev => {
      if (Object.keys(prev).length === 0) return prev;
      const next: Record<string, SlotMediaItem[]> = {};
      for (const slot of mediaSlots) {
        const existing = (prev[slot.id] ?? []).filter(item => item.kind === slot.kind);
        if (existing.length > 0) next[slot.id] = existing;
      }
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedWorkflowId]);

  useEffect(() => {
    if (workflows.length > 0 && selectedWorkflowId && !workflows.some(w => w.id === selectedWorkflowId)) {
      setSelectedWorkflowId('');
    }
  }, [workflows, selectedWorkflowId]);

  useEffect(() => {
    try {
      if (selectedWorkflowId) localStorage.setItem(COMPOSER_WORKFLOW_KEY, selectedWorkflowId);
      else localStorage.removeItem(COMPOSER_WORKFLOW_KEY);
    } catch {
      /* ignore unavailable storage */
    }
  }, [selectedWorkflowId]);

  useEffect(() => {
    if (openPanel !== 'model') {
      setModelQuery('');
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPanel(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openPanel]);

  useLayoutEffect(() => {
    const textarea = taRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(220, Math.max(40, textarea.scrollHeight))}px`;
  }, [value]);

  const canSend =
    value.trim().length > 0 &&
    !disabled &&
    !uploadingSlotId &&
    missingRequiredSlots.length === 0;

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

  const uploadFilesToAvailableSlots = async (files: File[]) => {
    if (disabled || files.length === 0 || availableSlots.length === 0) return;

    const counts: Record<string, number> = {};
    for (const slot of mediaSlots) {
      counts[slot.id] = slotMedia[slot.id]?.length ?? 0;
    }

    const planned: Array<{ file: File; slot: WorkflowInput; kind: 'image' | 'video' }> = [];
    for (const file of files) {
      const kind: 'image' | 'video' | null = file.type.startsWith('video/')
        ? 'video'
        : file.type.startsWith('image/')
          ? 'image'
          : null;
      if (!kind) continue;

      const openSameKind = mediaSlots.filter(
        slot => slot.kind === kind && (counts[slot.id] ?? 0) < slotMaxCap(slot),
      );
      if (openSameKind.length === 0) continue;

      // 优先填满未满足必填要求的同类型槽位，再填其余未满槽位
      const target =
        openSameKind.find(slot => (counts[slot.id] ?? 0) < slotMinRequired(slot)) ??
        openSameKind[0]!;
      counts[target.id] = (counts[target.id] ?? 0) + 1;
      planned.push({ file, slot: target, kind });
    }

    if (planned.length === 0) {
      setUploadError(
        acceptsImage && acceptsVideo
          ? t('composer.slotInvalidTypeMedia')
          : acceptsVideo
            ? t('composer.slotInvalidTypeVideo')
            : t('composer.slotInvalidTypeImage'),
      );
      return;
    }

    setUploadingSlotId('__unified__');
    setUploadError(null);
    try {
      const addedBySlot: Record<string, SlotMediaItem[]> = {};
      const addedFlat: SlotMediaItem[] = [];
      for (const { file, slot, kind } of planned) {
        const dataUrl = await fileToDataUrl(file);
        const allAssets: SessionAsset[] = [
          ...sessionAssets,
          ...uploadedAssetsRef.current,
          ...allSlotItems.map(it => ({
            kind: it.kind,
            name: it.name,
            filename: it.filename,
            url: it.url,
          })),
          ...addedFlat.map(it => ({
            kind: it.kind,
            name: it.name,
            filename: it.filename,
            url: it.url,
          })),
        ];
        const name = nextSessionAssetName(kind, allAssets);
        const uploaded = kind === 'video'
          ? await uploadVideoAsset(dataUrl, name)
          : await uploadImageAsset(dataUrl, name);
        const asset: SessionAsset = { ...uploaded, name };
        uploadedAssetsRef.current = [...uploadedAssetsRef.current, asset];
        onAssetUploaded?.(asset);
        const item: SlotMediaItem = {
          id: `${slot.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind,
          name,
          filename: uploaded.filename,
          url: uploaded.url,
          dataUrl,
          slotId: slot.id,
          slotLabel: slot.label,
        };
        addedFlat.push(item);
        addedBySlot[slot.id] = [...(addedBySlot[slot.id] ?? []), item];
      }
      setSlotMedia(prev => {
        const next: Record<string, SlotMediaItem[]> = { ...prev };
        for (const [slotId, items] of Object.entries(addedBySlot)) {
          const slotDef = mediaSlots.find(s => s.id === slotId);
          const isList = slotDef?.type === 'file_list';
          next[slotId] = isList ? [...(next[slotId] ?? []), ...items] : items.slice(-1);
        }
        return next;
      });
    } catch {
      setUploadError(t('composer.uploadFailed'));
    } finally {
      setUploadingSlotId(null);
    }
  };

  const removeSlotItem = (slotId: string, itemId: string) => {
    setSlotMedia(prev => {
      const nextList = (prev[slotId] ?? []).filter(item => item.id !== itemId);
      if (nextList.length === 0) {
        const { [slotId]: _removed, ...rest } = prev;
        return rest;
      }
      return { ...prev, [slotId]: nextList };
    });
  };

  const submit = async () => {
    if (missingRequiredSlots.length > 0) {
      setSlotAttemptedSubmit(true);
      return;
    }
    if (!canSend) return;
    const slotImages: Array<{ name?: string; dataUrl: string; slotId?: string; slotLabel?: string }> = [];
    const slotVideos: Array<{ name?: string; dataUrl: string; slotId?: string; slotLabel?: string }> = [];
    const usedNames = new Set<string>();
    for (const slot of mediaSlots) {
      for (const item of slotMedia[slot.id] ?? []) {
        const dataUrl = item.dataUrl || await fetchAssetDataUrl({
          kind: item.kind,
          url: item.url,
          name: item.name,
          filename: item.filename,
        });
        if (!dataUrl) continue;
        usedNames.add(item.name);
        const payload = {
          name: item.name,
          dataUrl,
          slotId: item.slotId,
          slotLabel: item.slotLabel,
        };
        if (item.kind === 'video') slotVideos.push(payload);
        else slotImages.push(payload);
      }
    }
    const mentioned = findMentionedSessionAssets(value, sessionAssets)
      .filter(asset => !usedNames.has(asset.name));
    const uploaded = await Promise.all(mentioned.map(async asset => ({
      asset,
      dataUrl: await fetchAssetDataUrl(asset),
    })));
    onSubmit({
      ...(selectedWorkflowId ? { workflowId: selectedWorkflowId } : {}),
      images: [
        ...slotImages,
        ...uploaded
          .filter(item => item.asset.kind === 'image' && item.dataUrl)
          .map(item => ({ name: item.asset.name, dataUrl: item.dataUrl! })),
      ],
      videos: [
        ...slotVideos,
        ...uploaded
          .filter(item => item.asset.kind === 'video' && item.dataUrl)
          .map(item => ({ name: item.asset.name, dataUrl: item.dataUrl! })),
      ],
      assets: [...uploadedAssetsRef.current],
      ratio,
      size,
    });
    uploadedAssetsRef.current = [];
    setSlotMedia({});
    setSlotAttemptedSubmit(false);
  };

  const toggle = (p: Exclude<PanelId, null>) => {
    setOpenPanel(openPanel === p ? null : p);
  };

  const normalizedModelQuery = modelQuery.trim().toLowerCase();
  const filteredWorkflows = normalizedModelQuery
    ? workflows.filter(w =>
        w.name.toLowerCase().includes(normalizedModelQuery) ||
        w.id.toLowerCase().includes(normalizedModelQuery) ||
        (w.description ?? '').toLowerCase().includes(normalizedModelQuery),
      )
    : workflows;
  const modelKindLabel = (kind?: WorkflowSpec['kind']) => {
    if (kind === 'image') return t('composer.modelKindImage');
    if (kind === 'video') return t('composer.modelKindVideo');
    return t('composer.modelKindOther');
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
    <div
      className="composer"
      onDragOver={event => {
        if (!hasMediaDragData(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDraggingImage(true);
      }}
      onDragLeave={event => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDraggingImage(false);
      }}
      onDrop={event => {
        const payload = getMediaDragData(event);
        if (!payload) return;
        event.preventDefault();
        event.stopPropagation();
        setDraggingImage(false);
        if (disabled) return;
        setUploadError(null);
        addAndMentionAsset({
          kind: payload.kind,
          url: payload.url,
          name: '',
          ...(payload.filename ? { filename: payload.filename } : {}),
          ...(payload.generation ? { generation: payload.generation as SessionAsset['generation'] } : {}),
        });
      }}
    >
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
            <IconAspectRatio size={15} strokeWidth={1.75} />
            {ratioLabel(ratio)} · {formatSize(size)}MP
            <IconChevronDown size={12} strokeWidth={2} />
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
        <div className={`composer-body-row${mediaSlots.length > 0 ? ' has-slots' : ''}`}>
          {mediaSlots.length > 0 && (
            <div className="composer-slots" aria-label={t('composer.slotUploadHint')}>
              <input
                ref={unifiedSlotInputRef}
                type="file"
                accept={unifiedAccept}
                multiple={totalRemaining > 1}
                hidden
                onChange={e => {
                  const picked = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  if (picked.length > 0) void uploadFilesToAvailableSlots(picked);
                }}
              />
              {allSlotItems.map(item => (
                <div key={item.id} className="composer-slot-card is-filled">
                  <button
                    type="button"
                    className="composer-slot-preview-btn"
                    title={`${item.slotLabel} · ${item.name}`}
                    onClick={() => setPreviewAsset({
                      kind: item.kind,
                      name: item.name,
                      filename: item.filename,
                      url: item.url,
                    })}
                  >
                    {item.kind === 'video' ? (
                      <video src={item.url} muted playsInline preload="metadata" />
                    ) : (
                      <img src={item.url} alt={item.name} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="composer-slot-remove"
                    title={t('composer.slotRemove')}
                    aria-label={t('composer.slotRemove')}
                    onClick={() => removeSlotItem(item.slotId, item.id)}
                  >
                    ×
                  </button>
                  <span className="composer-slot-tag" title={item.slotLabel}>{item.slotLabel}</span>
                </div>
              ))}
              {hasSlotCapacity && (
                <button
                  type="button"
                  className={[
                    'composer-slot-card',
                    'is-empty',
                    missingRequiredSlots.length > 0 ? 'is-required' : '',
                    missingRequiredSlots.length > 0 && (slotAttemptedSubmit || value.trim().length > 0) ? 'is-missing' : '',
                    dragOverSlotId === '__unified__' ? 'is-drag-over' : '',
                    uploadingSlotId === '__unified__' ? 'is-uploading' : '',
                  ].filter(Boolean).join(' ')}
                  title={unifiedSlotTitle}
                  aria-label={`${unifiedSlotLabel} ${t('composer.slotUploadHint')}`}
                  disabled={Boolean(uploadingSlotId)}
                  onClick={() => unifiedSlotInputRef.current?.click()}
                  onDragOver={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverSlotId('__unified__');
                  }}
                  onDragLeave={() => {
                    setDragOverSlotId(curr => (curr === '__unified__' ? null : curr));
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverSlotId(null);
                    const payload = getMediaDragData(e);
                    if (payload) {
                      if (!disabled) {
                        setUploadError(null);
                        addAndMentionAsset({
                          kind: payload.kind,
                          url: payload.url,
                          name: '',
                          ...(payload.filename ? { filename: payload.filename } : {}),
                          ...(payload.generation ? { generation: payload.generation as SessionAsset['generation'] } : {}),
                        });
                      }
                      return;
                    }
                    const dropped = Array.from(e.dataTransfer.files ?? []);
                    if (dropped.length > 0) void uploadFilesToAvailableSlots(dropped);
                  }}
                >
                  <span className="composer-slot-plus" aria-hidden="true">
                    {uploadingSlotId === '__unified__' ? '…' : '+'}
                  </span>
                  <span className="composer-slot-name">
                    {(missingRequiredSlots.length > 0 ? '* ' : '') +
                      unifiedSlotLabel +
                      (Number.isFinite(totalMaxCapacity) && totalMaxCapacity > 1
                        ? ` ${allSlotItems.length}/${totalMaxCapacity}`
                        : '')}
                  </span>
                </button>
              )}
            </div>
          )}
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
          className={`composer-rich-input${draggingImage ? ' is-dragging-image' : ''}`}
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
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            window.setTimeout(() => {
              composingRef.current = false;
            }, 0);
          }}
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
            if (e.nativeEvent.isComposing || composingRef.current || e.keyCode === 229) {
              return;
            }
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
              void submit();
            }
          }}
          />
        </div>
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
            <IconPlus size={16} strokeWidth={1.85} />
          </Button>
          <div className="composer-model-wrap">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={`composer-model${openPanel === 'model' ? ' open' : ''}${selectedWorkflow ? ' is-custom' : ''}`}
              onClick={() => toggle('model')}
              aria-expanded={openPanel === 'model'}
              aria-haspopup="listbox"
              title={selectedWorkflow ? `${selectedWorkflow.name} (${selectedWorkflow.id})` : t('composer.selectModelTitle')}
            >
              <IconSparkles className="composer-model-icon" size={14} strokeWidth={1.85} />
              <span className="composer-model-label">{selectedWorkflow ? selectedWorkflow.name : t('composer.autoRoute')}</span>
              <IconChevronDown className="composer-model-caret" size={11} strokeWidth={2} />
            </Button>
            {openPanel === 'model' && (
              <div className="composer-panel composer-model-panel" role="listbox" aria-label={t('composer.modelPanelTitle')}>
                <div className="panel-title">{t('composer.modelPanelTitle')}</div>
                {workflows.length > 6 && (
                  <input
                    type="search"
                    className="composer-model-search"
                    placeholder={t('composer.modelSearchPlaceholder')}
                    value={modelQuery}
                    autoFocus
                    onChange={e => setModelQuery(e.target.value)}
                  />
                )}
                <div className="composer-model-list">
                  <button
                    type="button"
                    role="option"
                    aria-selected={!selectedWorkflowId}
                    className={`composer-model-option${!selectedWorkflowId ? ' is-selected' : ''}`}
                    onClick={() => {
                      setSelectedWorkflowId('');
                      setOpenPanel(null);
                    }}
                  >
                    <div className="composer-model-option-main">
                      <span className="composer-model-option-name">{t('composer.autoRoute')}</span>
                      <span className="composer-model-option-desc">{t('composer.autoRouteHint')}</span>
                    </div>
                    {!selectedWorkflowId && (
                      <IconCheck className="composer-model-check" size={14} strokeWidth={2.1} />
                    )}
                  </button>
                  {workflows.length === 0 ? (
                    <div className="composer-model-empty">{t('composer.noModels')}</div>
                  ) : filteredWorkflows.length === 0 ? (
                    <div className="composer-model-empty">{t('composer.noModels')}</div>
                  ) : (
                    filteredWorkflows.map(wf => {
                      const active = wf.id === selectedWorkflowId;
                      return (
                        <button
                          key={wf.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={`composer-model-option${active ? ' is-selected' : ''}`}
                          onClick={() => {
                            setSelectedWorkflowId(wf.id);
                            setOpenPanel(null);
                          }}
                        >
                          <div className="composer-model-option-main">
                            <div className="composer-model-option-top">
                              <span className="composer-model-option-name">{wf.name}</span>
                              <span className={`composer-model-kind is-${wf.kind ?? 'other'}`}>{modelKindLabel(wf.kind)}</span>
                            </div>
                            <span className="composer-model-option-desc" title={wf.description || wf.id}>
                              {wf.description || wf.id}
                            </span>
                          </div>
                          {active && (
                            <IconCheck className="composer-model-check" size={14} strokeWidth={2.1} />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="composer-actions">
          {missingRequiredSlots.length > 0 && (
            <span className="composer-slot-warning" role="status">
              {t('composer.slotMissingWarning', {
                labels: missingRequiredSlots.map(s => s.label).join('、'),
              })}
            </span>
          )}
          {disabled ? (
            <Button
              className="composer-stop"
              onClick={onStop}
              title={t('composer.stopTitle')}
              aria-label={t('composer.stopTitle')}
            >
              <span className="composer-stop-icon" />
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
              <IconArrowUp size={16} strokeWidth={2.2} />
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
