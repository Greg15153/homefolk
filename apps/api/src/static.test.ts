import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { alex, createTestApp } from './test-support.js';

function webDist(): string {
  const dir = mkdtempSync(join(process.cwd(), '.web-test-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Portal</title>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'sw.js'), 'self.skipWaiting()');
  writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"Portal"}');
  writeFileSync(join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  return dir;
}

test('serves the built web app with cache headers and an SPA fallback', async () => {
  const dir = webDist();
  const t = await createTestApp({ webDist: dir });
  try {
    const home = await t.app.inject({ method: 'GET', url: '/', headers: { accept: 'text/html' } });
    assert.equal(home.statusCode, 200);
    assert.match(home.body, /<title>Portal<\/title>/);
    assert.equal(home.headers['cache-control'], 'no-cache');
    assert.ok(String(home.headers['content-security-policy']).includes("default-src 'self'"));
    assert.equal(home.headers['x-content-type-options'], 'nosniff');

    const asset = await t.app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    assert.equal(asset.statusCode, 200);
    assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');

    const icon = await t.app.inject({ method: 'GET', url: '/favicon.svg' });
    assert.equal(icon.statusCode, 200);
    assert.equal(icon.headers['cache-control'], 'public, max-age=3600');

    const worker = await t.app.inject({ method: 'GET', url: '/sw.js' });
    assert.equal(worker.statusCode, 200);
    assert.equal(worker.headers['cache-control'], 'no-cache');
    assert.match(String(worker.headers['content-type']), /javascript/);

    const manifest = await t.app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    assert.equal(manifest.statusCode, 200);
    assert.equal(manifest.headers['cache-control'], 'no-cache');
    assert.match(String(manifest.headers['content-type']), /manifest\+json/);

    const deepLink = await t.app.inject({ method: 'GET', url: '/meals/planner?week=1', headers: { accept: 'text/html,application/xhtml+xml' } });
    assert.equal(deepLink.statusCode, 200);
    assert.match(deepLink.body, /<title>Portal<\/title>/);
    assert.equal(deepLink.headers['cache-control'], 'no-cache');

    const missingAsset = await t.app.inject({ method: 'GET', url: '/assets/missing.js', headers: { accept: 'text/html' } });
    assert.equal(missingAsset.statusCode, 404);
    const missingApi = await t.request(alex, { method: 'GET', url: '/api/nope', headers: { accept: 'text/html' } });
    assert.equal(missingApi.statusCode, 404);
    assert.equal(missingApi.json().error, 'Not found.');
    const missingAuth = await t.app.inject({ method: 'GET', url: '/auth/nope', headers: { accept: 'text/html' } });
    assert.equal(missingAuth.statusCode, 404);
    const nonHtml = await t.app.inject({ method: 'GET', url: '/something', headers: { accept: 'application/json' } });
    assert.equal(nonHtml.statusCode, 404);
    const post = await t.app.inject({ method: 'POST', url: '/meals', headers: { accept: 'text/html' } });
    assert.equal(post.statusCode, 404);

    assert.equal((await t.app.inject({ method: 'GET', url: '/health' })).statusCode, 200);
  } finally {
    await t.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing web build is skipped without error', async () => {
  const t = await createTestApp({ webDist: join(process.cwd(), '.does-not-exist') });
  const home = await t.app.inject({ method: 'GET', url: '/', headers: { accept: 'text/html' } });
  assert.equal(home.statusCode, 404);
  assert.equal((await t.app.inject({ method: 'GET', url: '/health' })).statusCode, 200);
  await t.close();
});
