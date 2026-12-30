import { describe, expect, it } from 'vitest';
import {
  defaultCustomNodeParams,
  executeCustomNodePlugin,
  getCustomNodeManifest,
  listCustomNodeManifests,
  sanitizeCustomNodeParams,
} from './canvas-nodes.js';

describe('canvas-nodes custom_nodes registry', () => {
  it('discovers the video-frame plugin from custom_nodes/<dir>/manifest.json', () => {
    const manifests = listCustomNodeManifests();
    const frame = getCustomNodeManifest('video-frame');
    expect(manifests.some(item => item.id === 'video-frame')).toBe(true);
    expect(frame).toBeDefined();
    expect(frame?.inputs).toEqual([
      expect.objectContaining({ id: 'video', kind: 'video', required: true }),
    ]);
    expect(frame?.fields).toEqual([
      expect.objectContaining({ id: 'frame', type: 'number', default: 0, integer: true }),
    ]);
    expect(frame?.output.kind).toBe('image');
  });

  it('normalizes params from manifest defaults and clamps numeric fields', () => {
    const frame = getCustomNodeManifest('video-frame')!;
    expect(defaultCustomNodeParams(frame)).toEqual({ frame: 0 });
    expect(defaultCustomNodeParams(frame, { frame: -1 })).toEqual({ frame: -1 });
    expect(defaultCustomNodeParams(frame, { frame: 12.8 })).toEqual({ frame: 12 });
    expect(sanitizeCustomNodeParams(frame, { frame: 'bad' }, { frame: 3 })).toEqual({ frame: 3 });
    expect(defaultCustomNodeParams(frame, { frame: -9 }).frame).toBe(-1);
  });

  it('rejects adding nodes with unknown plugin ids', async () => {
    const { addCanvasNodes } = await import('./canvas-ops.js');
    expect(() => addCanvasNodes([], [{ kind: 'custom', pluginId: 'not-installed' }])).toThrow(/未知自定义节点/);
  });

  it('loads and runs custom_nodes/video-frame/index.ts with mocked media services', async () => {
    const manifest = getCustomNodeManifest('video-frame')!;
    const saved: Array<{ sourceName: string; mime: string }> = [];
    const result = await executeCustomNodePlugin(manifest, {
      pluginId: manifest.id,
      node: { id: 'custom-1', title: '抽帧' },
      params: { frame: -1 },
      inputs: {
        video: [{
          node: { id: 'vid-1', title: '镜头视频' },
          kind: 'video',
          filePath: '/tmp/fake.mp4',
          title: '镜头视频',
        }],
      },
      extractVideoFrame: async (_filePath, options) => {
        expect(options?.frame).toBe(-1);
        return {
          data: Buffer.from('frame'),
          mimeType: 'image/jpeg',
          width: 1080,
          height: 1920,
          frame: 47,
          time: 1.5,
          info: { width: 1080, height: 1920, duration: 2, fps: 24, frameCount: 48, hasAudio: false },
        };
      },
      saveImage: async input => {
        saved.push({ sourceName: input.sourceName, mime: input.mime });
        return { url: '/api/drafts/frame-file/file', assetId: 'frame-file' };
      },
    });
    expect(saved).toEqual([{ sourceName: 'frame-vid-1-47.jpg', mime: 'image/jpeg' }]);
    expect(result.result).toMatchObject({
      url: '/api/drafts/frame-file/file',
      assetId: 'frame-file',
      naturalWidth: 1080,
      naturalHeight: 1920,
    });
    expect(result.meta).toEqual({ frame: 47 });
  });
});
