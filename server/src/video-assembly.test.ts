import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assembleVideoClips, checkFfmpegAvailable, extractVideoFrame, probeVideoClip } from './video-assembly.js';

const execFileAsync = promisify(execFile);

describe('video-assembly', () => {
  let dir: string;
  let hasFfmpeg = false;
  let clipSilentLandscape: string;
  let clipAudioPortrait: string;

  beforeAll(async () => {
    hasFfmpeg = await checkFfmpegAvailable();
    if (!hasFfmpeg) return;
    dir = mkdtempSync(path.join(tmpdir(), 'minidream-video-asm-'));
    clipSilentLandscape = path.join(dir, 'clip1.mp4');
    clipAudioPortrait = path.join(dir, 'clip2.mp4');

    // 片段 1：横屏 320x180，无音轨，0.5s
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=0.5:r=24',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      clipSilentLandscape,
    ]);

    // 片段 2：竖屏 180x320，带音频，0.5s
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=180x320:d=0.5:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      clipAudioPortrait,
    ]);
  });

  afterAll(() => {
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('assembles heterogeneous clips (silent + audio, different aspect ratios) into a valid MP4', async () => {
    if (!hasFfmpeg) return;
    const outPath = path.join(dir, 'final.mp4');
    const result = await assembleVideoClips([clipSilentLandscape, clipAudioPortrait], outPath, { fps: 24 });

    expect(existsSync(outPath)).toBe(true);
    expect(result.width).toBe(320);
    expect(result.height).toBe(180);

    const probed = await probeVideoClip(outPath);
    expect(probed.width).toBe(320);
    expect(probed.height).toBe(180);
    expect(probed.hasAudio).toBe(true);
    expect(probed.duration).toBeGreaterThan(0.8);
    expect(probed.fps).toBeGreaterThan(0);
    expect(probed.frameCount).toBeGreaterThan(0);
  });

  it('probes frame rate/count and extracts arbitrary frames by index or time', async () => {
    if (!hasFfmpeg) return;
    const info = await probeVideoClip(clipSilentLandscape);
    expect(info.fps).toBeGreaterThan(23);
    expect(info.fps).toBeLessThan(25);
    expect(info.frameCount).toBeGreaterThanOrEqual(12);

    const byFrame = await extractVideoFrame(clipSilentLandscape, { frame: 5, maxDimension: 160 });
    expect(byFrame.mimeType).toBe('image/jpeg');
    expect(byFrame.data.length).toBeGreaterThan(0);
    expect(byFrame.frame).toBe(5);
    expect(byFrame.width).toBe(160);
    expect(byFrame.height).toBe(90);
    expect(byFrame.info.frameCount).toBe(info.frameCount);

    const byTime = await extractVideoFrame(clipSilentLandscape, { time: 0.25, format: 'png' });
    expect(byTime.mimeType).toBe('image/png');
    expect(byTime.data.length).toBeGreaterThan(0);
    expect(byTime.frame).toBeGreaterThanOrEqual(5);

    const lastFrame = await extractVideoFrame(clipSilentLandscape, { frame: -1, maxDimension: 160 });
    expect(lastFrame.frame).toBe(info.frameCount - 1);
    expect(lastFrame.data.length).toBeGreaterThan(0);

    await expect(extractVideoFrame(clipSilentLandscape, { frame: 9999 })).rejects.toThrow('帧索引超出范围');
    await expect(extractVideoFrame(clipSilentLandscape, { frame: -2 })).rejects.toThrow('帧索引超出范围');
  });

  it('rejects empty clip list', async () => {
    await expect(assembleVideoClips([], '/tmp/unused.mp4')).rejects.toThrow('至少需要一个视频片段');
  });
});
