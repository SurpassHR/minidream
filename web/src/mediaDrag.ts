import type { DragEvent } from 'react';
import type { LightboxImage } from './components/ImageLightbox';

export const CHAT_MEDIA_MIME = 'application/x-minidream-media';
export const CANVAS_ASSET_MIME = 'application/x-minidream-asset';

export interface DraggedMediaPayload {
  kind: 'image' | 'video';
  url: string;
  filename?: string;
  generation?: LightboxImage['generation'];
}

export function setMediaDragData(event: DragEvent, payload: DraggedMediaPayload): void {
  event.dataTransfer.setData(CHAT_MEDIA_MIME, JSON.stringify(payload));
  event.dataTransfer.effectAllowed = 'copy';
}

export function hasMediaDragData(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer.types ?? []);
  return types.includes(CHAT_MEDIA_MIME) || types.includes(CANVAS_ASSET_MIME);
}

export function getMediaDragData(event: DragEvent): DraggedMediaPayload | null {
  const raw = event.dataTransfer.getData(CHAT_MEDIA_MIME) || event.dataTransfer.getData(CANVAS_ASSET_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraggedMediaPayload> & { filename?: string; url?: string; kind?: string };
    const url = typeof parsed.url === 'string' ? parsed.url.trim() : '';
    if (!url) return null;
    return {
      kind: parsed.kind === 'video' ? 'video' : 'image',
      url,
      ...(typeof parsed.filename === 'string' && parsed.filename.trim() ? { filename: parsed.filename.trim() } : {}),
      ...(parsed.generation ? { generation: parsed.generation } : {}),
    };
  } catch {
    return null;
  }
}
