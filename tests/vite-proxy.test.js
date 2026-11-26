import { createServer as createHttpServer } from 'node:http';
import { createServer as createViteServer, loadConfigFromFile } from 'vite';
import { expect, it } from 'vitest';

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

it('proxies the Overpass query to the local interpreter without changing its parameters', async () => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' });
  const proxy = loaded?.config.server?.proxy?.['/api/overpass'];
  if (!proxy || typeof proxy === 'string') throw new Error('Missing local Overpass proxy configuration');
  let received = '';
  const upstream = createHttpServer((request, response) => {
    received = request.url ?? '';
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"elements":[{"id":123}]}');
  });
  const upstreamPort = await listen(upstream);
  const vite = await createViteServer({
    configFile: false, logLevel: 'silent', appType: 'custom',
    server: { middlewareMode: true, hmr: false, proxy: { '/api/overpass': { ...proxy, target: `http://127.0.0.1:${upstreamPort}` } } }
  });
  const gateway = createHttpServer(vite.middlewares);
  try {
    const port = await listen(gateway);
    const query = encodeURIComponent('[out:json];way["building"];out;');
    const response = await fetch(`http://127.0.0.1:${port}/api/overpass?data=${query}`);
    expect(response.ok).toBe(true);
    expect(await response.json()).toEqual({ elements: [{ id: 123 }] });
    expect(received).toBe(`/api/interpreter?data=${query}`);
  } finally {
    await vite.close();
    await new Promise((resolve, reject) => gateway.close(error => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  }
});
