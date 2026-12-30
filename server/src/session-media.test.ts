import { describe, expect, it } from 'vitest';
import { extractSessionMediaAssets, findSessionMediaAsset } from './session-media.js';

describe('session-media resolver', () => {
  const messages = [
    {
      role: 'user',
      content: '参考 @image1',
      assets: [{ kind: 'image', url: '/api/chat-media/chat-user.png', name: 'image1', filename: 'chat-user.png' }],
    },
    {
      role: 'assistant',
      content: '',
      tasks: [{
        id: 'task-1',
        outputs: [
          { kind: 'image', url: '/api/drafts/d1/file', filename: 'd1.png' },
          { kind: 'video', url: '/api/drafts/v1/file', filename: 'v1.mp4' },
        ],
      }],
    },
  ];

  it('extracts session media in client-compatible imageN/videoN order', () => {
    expect(extractSessionMediaAssets(messages)).toEqual([
      { kind: 'image', name: 'image1', url: '/api/chat-media/chat-user.png', filename: 'chat-user.png' },
      { kind: 'image', name: 'image2', url: '/api/drafts/d1/file', filename: 'd1.png' },
      { kind: 'video', name: 'video1', url: '/api/drafts/v1/file', filename: 'v1.mp4' },
    ]);
  });

  it('finds assets by imageN, filename, URL or with @ prefix', () => {
    expect(findSessionMediaAsset(messages, '@image2')?.url).toBe('/api/drafts/d1/file');
    expect(findSessionMediaAsset(messages, 'chat-user.png')?.name).toBe('image1');
    expect(findSessionMediaAsset(messages, '/api/drafts/v1/file')?.kind).toBe('video');
    expect(findSessionMediaAsset(messages, 'image9')).toBeUndefined();
  });
});
