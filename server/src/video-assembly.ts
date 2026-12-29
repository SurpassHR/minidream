import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface VideoClipInfo {
  width: number;
  height: number;
  duration: number;
  hasAudio: boolean;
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

function normalizeExecError(err: unknown): Error {
  const e = err as NodeJS.ErrnoException & { stderr?: string };
  if (e?.code === 'ENOENT') {
    return new Error('系统未安装 ffmpeg，无法导出拼接成片');
  }
  const stderr = typeof e?.stderr === 'string' ? e.stderr.trim().slice(-600) : '';
  return new Error(stderr ? `视频拼接失败: ${stderr}` : (e?.message || '视频拼接失败'));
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
    return {
      width: Number.isFinite(width) && width > 0 ? width : 1280,
      height: Number.isFinite(height) && height > 0 ? height : 720,
      duration,
      hasAudio,
    };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('文件不包含有效视频流')) throw err;
    throw normalizeExecError(err);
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
