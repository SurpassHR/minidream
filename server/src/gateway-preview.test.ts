import { createServer, type RequestListener } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { configureGateway, fetchGatewayTaskPreview } from './gateway.js';

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

function listen(handler: RequestListener): Promise<string> {
  return new Promise(resolve => {
    const server = createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

describe('fetchGatewayTaskPreview', () => {
  it('returns image bytes with auth and maps gateway 404 to null', async () => {
    const base = await listen((req, res) => {
      const path = req.url ? new URL(req.url, 'http://localhost').pathname : '';
      if (path === '/api/v1/tasks/tsk-1/preview') {
        expect(req.headers.authorization).toBe('Bearer secret');
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.from('preview-bytes'));
        return;
      }
      if (path === '/api/v1/tasks/tsk-missing/preview') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'preview not found' }));
        return;
      }
      res.writeHead(500).end();
    });
    configureGateway({ baseUrl: base, apiKey: 'secret' });

    const preview = await fetchGatewayTaskPreview('tsk-1');
    expect(preview?.mimeType).toBe('image/png');
    expect(preview?.data.toString()).toBe('preview-bytes');
    expect(await fetchGatewayTaskPreview('tsk-missing')).toBeNull();
  });
});
