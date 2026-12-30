import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface VideoClipInfo {
  width: number;
  height: number;
  duration: number;
  fps: number;
  frameCount: number;
  hasAudio: boolean;
}

export interface ExtractVideoFrameOptions {
  /** 目标帧索引（从 0 开始）；与 time 二选一，frame 优先 */
  frame?: number;
  /** 目标时间点（秒）；与 frame 二选一 */
  time?: number;
  /** 输出图片最大边长，默认 960；不会放大 */
  maxDimension?: number;
  format?: 'jpeg' | 'png';
}

export interface ExtractedVideoFrame {
  data: Buffer;
  mimeType: string;
  width: number;
  height: number;
  frame: number;
  time: number;
  info: VideoClipInfo;
}

export interface AssembleOptions {
  width?: number;
  height?: number;
  fps?: number;
}

function toEvenDimension(value: number, fallback: number): number {
  const safe = Number.isFinite(value) && value >= 2 ? Math.floor(value) : fallback;
  return safe % 2 === 0 ? safe : safe - 1;
}

function normalizeExecError(err: unknown, action = '视频处理失败'): Error {
  const e = err as NodeJS.ErrnoException & { stderr?: string };
  if (e?.code === 'ENOENT') {
    return new Error('系统未安装 ffmpeg / ffprobe，无法处理视频');
  }
  const stderr = typeof e?.stderr === 'string' ? e.stderr.trim().slice(-600) : '';
  return new Error(stderr ? `${action}: ${stderr}` : (e?.message || action));
}

function parseFrameRate(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const trimmed = raw.trim();
  if (trimmed.includes('/')) {
    const [numRaw, denRaw] = trimmed.split('/');
    const num = Number(numRaw);
    const den = Number(denRaw);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return num / den;
    }
    return 0;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export async function checkFfmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5_000 });
    await execFileAsync('ffprobe', ['-version'], { timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

export async function probeVideoClip(filePath: string): Promise<VideoClipInfo> {
  if (!existsSync(filePath)) {
    throw new Error(`视频片段不存在: ${filePath}`);
  }
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-print_format', 'json',
        '-show_streams',
        '-show_format',
        filePath,
      ],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        duration?: string;
        nb_frames?: string;
        avg_frame_rate?: string;
        r_frame_rate?: string;
      }>;
      format?: { duration?: string };
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find(s => s.codec_type === 'video');
    if (!videoStream) {
      throw new Error(`文件不包含有效视频流: ${filePath}`);
    }
    const hasAudio = streams.some(s => s.codec_type === 'audio');
    const rawDuration = Number(videoStream.duration ?? parsed.format?.duration ?? 0);
    const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 1;
    const width = Number(videoStream.width ?? 0);
    const height = Number(videoStream.height ?? 0);
    const fps = parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate);
    const safeFps = fps > 0 ? fps : 24;
    const rawFrameCount = Number(videoStream.nb_frames);
    const frameCount = Number.isFinite(rawFrameCount) && rawFrameCount > 0
      ? Math.round(rawFrameCount)
      : Math.max(1, Math.round(duration * safeFps));
    return {
      width: Number.isFinite(width) && width > 0 ? width : 1280,
      height: Number.isFinite(height) && height > 0 ? height : 720,
      duration,
      fps: safeFps,
      frameCount,
      hasAudio,
    };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('文件不包含有效视频流')) throw err;
    throw normalizeExecError(err, '视频探测失败');
  }
}

/**
 * 从本地视频抽取任意一帧（按帧索引或时间），返回图片 Buffer 与对应元信息。
 */
export async function extractVideoFrame(
  filePath: string,
  options: ExtractVideoFrameOptions = {},
): Promise<ExtractedVideoFrame> {
  const info = await probeVideoClip(filePath);
  const fps = info.fps > 0 ? info.fps : 24;
  const lastFrame = Math.max(0, info.frameCount - 1);
  let frameIndex: number;
  let seekTime: number | undefined;
  if (typeof options.frame === 'number' && Number.isFinite(options.frame)) {
    frameIndex = Math.trunc(options.frame);
    if (frameIndex === -1) {
      frameIndex = lastFrame;
    } else if (frameIndex < 0 || frameIndex > lastFrame) {
      throw new Error(`帧索引超出范围：${frameIndex}（有效范围 0 ~ ${lastFrame}，-1 表示最后一帧）`);
    }
  } else if (typeof options.time === 'number' && Number.isFinite(options.time)) {
    if (options.time < 0 || options.time > info.duration + 0.001) {
      throw new Error(`时间超出范围：${options.time}s（有效范围 0 ~ ${info.duration}s）`);
    }
    seekTime = Math.max(0, Math.min(options.time, Math.max(0, info.duration - 0.001)));
    frameIndex = Math.min(lastFrame, Math.max(0, Math.round(seekTime * fps)));
  } else {
    frameIndex = 0;
  }

  const format = options.format === 'png' ? 'png' : 'jpeg';
  const ext = format === 'png' ? 'png' : 'jpg';
  const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
  const maxDim = typeof options.maxDimension === 'number' && Number.isFinite(options.maxDimension) && options.maxDimension > 0
    ? options.maxDimension
    : 960;
  const scale = Math.min(1, maxDim / Math.max(info.width, info.height, 1));
  const outW = Math.max(2, Math.round(info.width * scale));
  const outH = Math.max(2, Math.round(info.height * scale));

  const outFile = path.join(os.tmpdir(), `minidream-frame-${randomUUID()}.${ext}`);
  const args: string[] = ['-y', '-v', 'error'];
  const vfParts: string[] = [];
  if (seekTime !== undefined) {
    args.push('-ss', seekTime.toFixed(3));
  }
  args.push('-i', filePath);
  if (seekTime === undefined) {
    vfParts.push(`select=eq(n\\,${frameIndex})`);
  }
  if (outW !== info.width || outH !== info.height) {
    vfParts.push(`scale=${outW}:${outH}`);
  }
  if (vfParts.length > 0) {
    args.push('-vf', vfParts.join(','));
  }
  args.push('-frames:v', '1');
  if (format === 'png') args.push('-vcodec', 'png');
  else args.push('-q:v', '3');
  args.push(outFile);

  try {
    await execFileAsync('ffmpeg', args, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
    const data = readFileSync(outFile);
    if (data.length === 0) throw new Error('抽帧失败：输出为空');
    return {
      data,
      mimeType,
      width: outW,
      height: outH,
      frame: frameIndex,
      time: seekTime ?? (frameIndex / fps),
      info,
    };
  } catch (err) {
    throw normalizeExecError(err, '视频抽帧失败');
  } finally {
    rmSync(outFile, { force: true });
  }
}

/**
 * 将多段异构视频片段标准化为统一偶数分辨率/帧率/双声道音频后拼接导出为 MP4。
 */
export async function assembleVideoClips(
  clipPaths: string[],
  outputPath: string,
  options: AssembleOptions = {},
): Promise<{ width: number; height: number; fps: number; duration: number }> {
  if (!Array.isArray(clipPaths) || clipPaths.length === 0) {
    throw new Error('至少需要一个视频片段才能导出成片');
  }

  const infos: VideoClipInfo[] = [];
  for (const clipPath of clipPaths) {
    infos.push(await probeVideoClip(clipPath));
  }

  const first = infos[0]!;
  const targetW = toEvenDimension(options.width ?? first.width, 1280);
  const targetH = toEvenDimension(options.height ?? first.height, 720);
  const fps = Number.isFinite(options.fps) && (options.fps as number) > 0
    ? Math.round(options.fps as number)
    : 24;

  const args: string[] = ['-y'];
  for (const clipPath of clipPaths) {
    args.push('-i', clipPath);
  }

  let nextInputIdx = clipPaths.length;
  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  for (let i = 0; i < infos.length; i++) {
    const info = infos[i]!;
    filterParts.push(
      `[${i}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,` +
      `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fps},format=yuv420p[v${i}]`,
    );
    if (info.hasAudio) {
      filterParts.push(
        `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`,
      );
    } else {
      const safeDur = Math.max(0.1, info.duration);
      args.push(
        '-f', 'lavfi',
        '-t', safeDur.toFixed(3),
        '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
      );
      filterParts.push(
        `[${nextInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`,
      );
      nextInputIdx += 1;
    }
    concatInputs.push(`[v${i}][a${i}]`);
  }

  filterParts.push(`${concatInputs.join('')}concat=n=${infos.length}:v=1:a=1[outv][outa]`);

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[outv]',
    '-map', '[outa]',
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    outputPath,
  );

  try {
    await execFileAsync('ffmpeg', args, { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  } catch (err) {
    throw normalizeExecError(err);
  }

  const totalDuration = infos.reduce((sum, info) => sum + info.duration, 0);
  return { width: targetW, height: targetH, fps, duration: totalDuration };
}
