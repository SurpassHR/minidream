import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assembleVideoClips, checkFfmpegAvailable, probeVideoClip } from './video-assembly.js';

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
  });

  it('rejects empty clip list', async () => {
    await expect(assembleVideoClips([], '/tmp/unused.mp4')).rejects.toThrow('至少需要一个视频片段');
  });
});
