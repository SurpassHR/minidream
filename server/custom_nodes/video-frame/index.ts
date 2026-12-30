import type { CustomNodeRunContext, CustomNodeRunResult } from '../../src/canvas-nodes.js';

export default async function run(ctx: CustomNodeRunContext): Promise<CustomNodeRunResult> {
  const video = ctx.inputs.video?.[0];
  if (!video?.filePath) {
    throw new Error(`抽帧节点「${ctx.node.title || ctx.node.id}」尚未连接有效的视频节点`);
  }
  const rawFrame = Number(ctx.params.frame ?? 0);
  if (!Number.isInteger(rawFrame) || (rawFrame !== -1 && rawFrame < 0)) {
    throw new Error('帧数必须为 0 及以上的整数，或 -1（表示最后一帧）');
  }
  const extracted = await ctx.extractVideoFrame(video.filePath, {
    frame: rawFrame,
    format: 'jpeg',
    maxDimension: 1920,
  });
  const saved = await ctx.saveImage({
    data: extracted.data,
    mime: extracted.mimeType,
    sourceName: `frame-${video.node.id}-${extracted.frame}.jpg`,
    prompt: `视频抽帧：${video.node.title || video.node.id} · 第 ${extracted.frame} 帧`,
    params: {
      sourceNodeId: video.node.id,
      sourceTitle: video.node.title,
      frame: extracted.frame,
      time: extracted.time,
      fps: extracted.info.fps,
      frameCount: extracted.info.frameCount,
    },
  });
  return {
    params: { frame: rawFrame },
    result: {
      url: saved.url,
      assetId: saved.assetId,
      naturalWidth: extracted.width,
      naturalHeight: extracted.height,
      meta: { frame: extracted.frame, time: extracted.time },
    },
    meta: { frame: extracted.frame },
  };
}
