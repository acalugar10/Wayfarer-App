import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createWayfarerServer } from '../banking/server.mjs';

async function serve(t, mapyBrowserKey) {
  const directory = await mkdtemp(join(tmpdir(), 'wayfarer-test-'));
  const server = await createWayfarerServer({ origin: 'http://127.0.0.1', directory, mapyBrowserKey });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return path => new Promise((resolve, reject) => {
    httpGet({ host: '127.0.0.1', port: server.address().port, path, headers: { Host: '127.0.0.1' } }, response => {
      resolve(new Response(Readable.toWeb(response), { status: response.statusCode, headers: response.headers }));
    }).on('error', reject);
  });
}

test('exposes the restricted browser key without caching it and serves map assets', async t => {
  const get = await serve(t, ' test-key ');
  const config = await get('/mapy-config.json');
  assert.equal(config.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await config.json(), { key: 'test-key' });
  for (const [file, type] of [
    ['/vendor/leaflet/leaflet.js', 'text/javascript'],
    ['/vendor/leaflet/leaflet.css', 'text/css'],
    ['/assets/mapy-logo.svg', 'image/svg+xml'],
    ['/route-planner.js', 'text/javascript'],
    ['/assets/fast-chargers.json', 'application/json'],
  ]) {
    const response = await get(file);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), type);
    await response.body.cancel();
  }
  const page = await get('/');
  assert.equal(page.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self' https:\/\/api\.mapy\.com/);
  await page.body.cancel();
});

test('the placeholder leaves route planning unconfigured', async t => {
  const get = await serve(t, 'YOUR_MAPY_BROWSER_KEY');
  assert.deepEqual(await (await get('/mapy-config.json')).json(), { key: '' });
});
