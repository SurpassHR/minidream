import { useEffect, useRef, useState } from 'react';

const DEFAULT_POLL_INTERVAL = 900;

export function taskPreviewUrl(taskId: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/preview`;
}

/**
 * 轮询网关任务的最新 latent 预览帧；无预览（404）时不渲染任何内容。
 * 使用 Blob URL 避免浏览器缓存旧帧，并在任务结束/卸载时释放。
 */
export default function TaskPreview({
  taskId,
  className,
  alt,
  pollIntervalMs = DEFAULT_POLL_INTERVAL,
}: {
  taskId?: string;
  className?: string;
  alt?: string;
  pollIntervalMs?: number;
}) {
  const [src, setSrc] = useState<string>();
  const objectUrlRef = useRef<string | undefined>(undefined);
  const intervalRef = useRef(pollIntervalMs);
  intervalRef.current = pollIntervalMs;

  useEffect(() => {
    setSrc(undefined);
    if (!taskId) return;
    let disposed = false;
    let timer: number | undefined;
    let controller: AbortController | undefined;

    const cleanupObjectUrl = () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = undefined;
      }
    };

    const poll = async () => {
      if (disposed) return;
      controller = new AbortController();
      try {
        const res = await fetch(`${taskPreviewUrl(taskId)}?t=${Date.now()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!disposed && res.ok) {
          const blob = await res.blob();
          if (!disposed && blob.size > 0) {
            const url = URL.createObjectURL(blob);
            cleanupObjectUrl();
            objectUrlRef.current = url;
            setSrc(url);
          }
        }
      } catch {
        /* 任务结束/404/网络中断时静默等待下次轮询 */
      } finally {
        if (!disposed) {
          timer = window.setTimeout(poll, Math.max(200, intervalRef.current));
        }
      }
    };

    void poll();
    return () => {
      disposed = true;
      controller?.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      cleanupObjectUrl();
    };
  }, [taskId]);

  if (!src) return null;
  return (
    <img
      className={className ? `task-preview ${className}` : 'task-preview'}
      src={src}
      alt={alt ?? ''}
      draggable={false}
    />
  );
}
