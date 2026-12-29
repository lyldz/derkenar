import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createAppServer } from '../server.js';

const HTML = '<!doctype html><title>derkenar fixture</title>';
const APP = {
  repo: 'example/catalog-app',
  latestRelease: {
    tag: 'v1.0.0',
    name: 'Initial version',
    publishedAt: '2026-01-01T00:00:00Z',
    url: 'https://github.com/example/catalog-app/releases/tag/v1.0.0',
    apkUrl: 'https://example.com/old.apk',
    apkSizeBytes: 135,
    notesSummary: 'Editorial description',
  },
};
const RELEASE = {
  tag_name: 'v2.0.0',
  name: 'Second version',
  published_at: '2026-02-02T00:00:00Z',
  html_url: 'https://github.com/example/catalog-app/releases/tag/v2.0.0',
  assets: [
    { name: 'metadata.json', browser_download_url: 'https://example.com/asset.json', size: 100 },
    { name: 'catalog.apk', browser_download_url: 'https://example.com/new.apk', size: 512 },
  ],
};

async function fixture(t, { apps = [APP], ...options } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'derkenar-test-'));
  const publicDir = join(directory, 'public');
  const dataFile = join(directory, 'apps.json');
  let server;
  t.after(async () => {
    if (server?.listening) {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    await rm(directory, { recursive: true, force: true });
  });

  await mkdir(join(publicDir, 'assets'), { recursive: true });
  await Promise.all([
    writeFile(dataFile, JSON.stringify({ site: { brand: 'fixture' }, apps })),
    writeFile(join(publicDir, 'index.html'), HTML),
    writeFile(join(publicDir, 'assets', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'),
    writeFile(join(directory, 'private.json'), '{"private":true}'),
  ]);

  server = createAppServer({ dataFile, publicDir, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  function request(path, headers = {}, method = 'GET') {
    return new Promise((resolve, reject) => {
      httpRequest({ host: '127.0.0.1', port: server.address().port, path, headers, method }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }));
      }).on('error', reject).end();
    });
  }

  return { request, server, directory, publicDir };
}

test('health returns service status and security headers', async (t) => {
  const { request } = await fixture(t);
  const { status, headers, body } = await request('/healthz');
  assert.equal(status, 200);
  assert.match(headers['content-type'], /^application\/json/);
  const health = JSON.parse(body);
  assert.equal(health.ok, true);
  assert.equal(health.service, 'derkenar');
  assert.ok(Number.isInteger(health.uptimeSec) && health.uptimeSec >= 0);
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
  assert.equal(headers['content-security-policy'], "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
});

test('HTML negotiates gzip and returns 304 for a matching ETag', async (t) => {
  const { request } = await fixture(t);
  const compressed = await request('/', { 'Accept-Encoding': 'br, gzip;q=0.5' });
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers['content-encoding'], 'gzip');
  assert.equal(compressed.headers.vary, 'Accept-Encoding');
  assert.equal(compressed.headers['cache-control'], 'no-cache');
  assert.match(compressed.headers['content-type'], /^text\/html/);
  assert.equal(gunzipSync(compressed.body).toString(), HTML);
  assert.ok(compressed.headers.etag);
  const conditional = await request('/index.html', {
    'Accept-Encoding': 'gzip',
    'If-None-Match': `"old", W/${compressed.headers.etag}`,
  });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.headers.etag, compressed.headers.etag);
  assert.equal(conditional.headers.vary, 'Accept-Encoding');
  assert.equal(conditional.body.length, 0);
  const plain = await request('/', { 'Accept-Encoding': '*;q=1, gzip;q=0' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body.toString(), HTML);
  assert.notEqual(plain.headers.etag, compressed.headers.etag);
});

test('SVG assets support gzip and the one-day cache policy', async (t) => {
  const { request } = await fixture(t);
  const { status, headers, body } = await request('/assets/icon.svg', { 'Accept-Encoding': 'gzip' });
  assert.equal(status, 200);
  assert.equal(headers['content-type'], 'image/svg+xml');
  assert.equal(headers['cache-control'], 'public, max-age=86400');
  assert.equal(headers['content-encoding'], 'gzip');
  assert.match(gunzipSync(body).toString(), /^<svg/);
});

test('HEAD returns GET headers and no body for health, HTML, API and static resources', async (t) => {
  const { request } = await fixture(t, { fetchImpl: async () => ({ ok: false }) });

  for (const path of ['/healthz', '/', '/api/apps', '/assets/icon.svg']) {
    for (const encoding of ['identity', 'gzip']) {
      const headers = { 'Accept-Encoding': encoding };
      const get = await request(path, headers);
      const head = await request(path, headers, 'HEAD');
      assert.equal(get.status, 200, path);
      assert.equal(head.status, get.status, path);
      assert.equal(head.body.length, 0, path);
      assert.equal(Number(head.headers['content-length']), get.body.length, path);
      for (const header of Object.keys(get.headers).filter((name) => name !== 'date')) {
        assert.equal(head.headers[header], get.headers[header], `${path} ${encoding} ${header}`);
      }
      if (head.headers.etag) {
        const conditional = await request(path, { ...headers, 'If-None-Match': head.headers.etag }, 'HEAD');
        assert.equal(conditional.status, 304, path);
        assert.equal(conditional.body.length, 0, path);
      }
    }
  }
});

test('favicon GET and HEAD return 204 when absent and serve the SVG when present', async (t) => {
  const { request, publicDir } = await fixture(t);
  for (const method of ['GET', 'HEAD']) {
    const missing = await request('/favicon.ico', {}, method);
    assert.equal(missing.status, 204);
    assert.equal(missing.body.length, 0);
  }

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"/>';
  const directory = join(publicDir, 'assets', 'icons');
  await mkdir(directory);
  await writeFile(join(directory, 'favicon.svg'), svg);

  const get = await request('/favicon.ico');
  const head = await request('/favicon.ico', {}, 'HEAD');
  assert.equal(get.status, 200);
  assert.equal(get.body.toString(), svg);
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers['content-type'], 'image/svg+xml');
  assert.equal(Number(head.headers['content-length']), get.body.length);
  assert.ok(get.headers.etag);
  assert.equal(head.headers.etag, get.headers.etag);
});

test('live releases map to the catalog and concurrent requests share the cached refresh', async (t) => {
  let resolveRelease;
  const pendingRelease = new Promise((resolve) => { resolveRelease = resolve; });
  let markFetchStarted;
  const fetchStarted = new Promise((resolve) => { markFetchStarted = resolve; });
  let calls = 0;
  const fetchImpl = async (url, { headers }) => {
    calls += 1;
    markFetchStarted();
    assert.equal(url, 'https://api.github.com/repos/example/catalog-app/releases/latest');
    assert.equal(headers['User-Agent'], 'derkenar-showcase');
    return pendingRelease;
  };
  const { request, server } = await fixture(t, { fetchImpl });
  const first = request('/api/apps', { 'Accept-Encoding': 'gzip' });
  await fetchStarted;
  const secondArrived = once(server, 'request');
  const second = request('/api/apps');
  await secondArrived;
  assert.equal(calls, 1);
  resolveRelease({ ok: true, json: async () => RELEASE });
  const [compressed, plain] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers['cache-control'], 'public, max-age=300');
  assert.equal(compressed.headers['content-encoding'], 'gzip');
  assert.deepEqual(plain.body, gunzipSync(compressed.body));
  const catalog = JSON.parse(plain.body);
  assert.equal(catalog.site.brand, 'fixture');
  assert.equal(catalog.releaseSource, 'live');
  assert.equal(new Date(catalog.syncedAt).toISOString(), catalog.syncedAt);
  assert.deepEqual(catalog.apps[0].latestRelease, {
    tag: RELEASE.tag_name,
    name: RELEASE.name,
    publishedAt: RELEASE.published_at,
    url: RELEASE.html_url,
    apkUrl: RELEASE.assets[1].browser_download_url,
    apkSizeBytes: 512,
    notesSummary: APP.latestRelease.notesSummary,
  });
  assert.deepEqual((await request('/api/apps')).body, plain.body);
  assert.equal(calls, 1);
});

test('network errors and rate limiting preserve the snapshot', async (t) => {
  const secondApp = { ...APP, repo: 'example/rate-limited' };
  const fetchImpl = async (url) => {
    if (url.includes('/rate-limited/')) return { ok: false, status: 429 };
    throw new Error('Network error');
  };
  const { request } = await fixture(t, { apps: [APP, secondApp], fetchImpl });
  const { status, body } = await request('/api/apps');
  assert.equal(status, 200);
  const catalog = JSON.parse(body);
  assert.equal(catalog.releaseSource, 'snapshot');
  assert.deepEqual(catalog.apps, [APP, secondApp]);
});

test('a mock that ignores abort still falls back after the release deadline', { timeout: 7000 }, async (t) => {
  let signal;
  const fetchImpl = async (url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  };
  const { request } = await fixture(t, { fetchImpl });
  const { status, body } = await request('/api/apps');
  assert.equal(status, 200);
  const catalog = JSON.parse(body);
  assert.equal(catalog.releaseSource, 'snapshot');
  assert.deepEqual(catalog.apps, [APP]);
  assert.equal(signal.aborted, true);
});

test('mixed release results retain fallback data and report partial sync', async (t) => {
  const secondApp = { ...APP, repo: 'example/unavailable' };
  const fetchImpl = async (url) => url.includes('/unavailable/')
    ? { ok: false, status: 404 }
    : { ok: true, json: async () => RELEASE };
  const { request } = await fixture(t, { apps: [APP, secondApp], fetchImpl });
  const { status, body } = await request('/api/apps');
  assert.equal(status, 200);
  const catalog = JSON.parse(body);
  assert.equal(catalog.releaseSource, 'partial');
  assert.equal(catalog.apps[0].latestRelease.tag, RELEASE.tag_name);
  assert.deepEqual(catalog.apps[1], secondApp);
});

test('raw traversal, null bytes and symlinks outside public are blocked', async (t) => {
  const { request, directory, publicDir } = await fixture(t);
  await symlink(join(directory, 'private.json'), join(publicDir, 'assets', 'outside.json'));
  for (const path of ['/%2e%2e/server.js', '/../package.json', '/assets/icon.svg%00', '/assets/outside.json']) {
    const response = await request(path);
    assert.ok([400, 403, 404].includes(response.status), path);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  }
});

test('unknown routes respond with a plain 404 or a JSON 404 under /api', async (t) => {
  const { request } = await fixture(t);
  const plain = await request('/missing');
  assert.equal(plain.status, 404);
  assert.equal(plain.body.toString(), 'Not Found');
  const api = await request('/api/missing');
  assert.equal(api.status, 404);
  assert.match(api.headers['content-type'], /^application\/json/);
  assert.deepEqual(JSON.parse(api.body), { error: 'Not Found' });
});

test('the shipped catalog snapshot lists nine apps with valid metadata and icons', async () => {
  const raw = await readFile(new URL('../data/apps.json', import.meta.url), 'utf8');
  const catalog = JSON.parse(raw);
  assert.equal(catalog.site.brand, 'Derkenar');
  assert.doesNotMatch(raw, /tasocagi|defterdar|harf\s+tepsisi|pdf-epub|varak-lore/iu);

  const expectedIds = ['tam-vakti', 'varak', 'fasila', 'ab', 'yekun', 'cuha', 'evc', 'rasit', 'tesbik'];
  assert.deepEqual(catalog.apps.map((app) => app.id), expectedIds);
  assert.deepEqual([...catalog.apps.map((app) => app.order)].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const categoryIds = new Set(catalog.categories.map((category) => category.id));

  for (const app of catalog.apps) {
    for (const field of ['name', 'meaning', 'category', 'categoryLabel', 'platform', 'stack', 'tagline', 'summary', 'privacyNote', 'repo', 'repoUrl', 'icon', 'accent']) {
      assert.equal(typeof app[field], 'string', `${app.id} ${field}`);
      assert.ok(app[field].length > 0, `${app.id} ${field} empty`);
    }
    assert.ok(categoryIds.has(app.category), `${app.id} category`);
    assert.match(app.repo, /^lyldz\/[\w.-]+$/);
    assert.equal(app.repoUrl, `https://github.com/${app.repo}`);
    assert.ok(Array.isArray(app.highlights) && app.highlights.length >= 4, `${app.id} highlights`);
    assert.match(app.icon, /^\/assets\/icons\/[\w.-]+\.svg$/);
    const iconUrl = new URL(`../public${app.icon}`, import.meta.url);
    await access(iconUrl);
    assert.match(await readFile(iconUrl, 'utf8'), /^<svg [^>]*viewBox="0 0 \d+ \d+"/);

    const release = app.latestRelease;
    for (const field of ['tag', 'name', 'publishedAt', 'url', 'apkUrl', 'notesSummary']) {
      assert.equal(typeof release[field], 'string', `${app.id} release.${field}`);
      assert.ok(release[field].length > 0, `${app.id} release.${field} empty`);
    }
    assert.ok(Number.isInteger(release.apkSizeBytes) && release.apkSizeBytes > 0, `${app.id} apk size`);
    assert.equal(release.url, `${app.repoUrl}/releases/tag/${release.tag}`);
    assert.ok(release.apkUrl.startsWith(`${app.repoUrl}/releases/download/${release.tag}/`), `${app.id} apk url`);
    assert.ok(release.apkUrl.endsWith('.apk'), `${app.id} apk url extension`);
  }

  const byId = new Map(catalog.apps.map((app) => [app.id, app]));
  assert.equal(byId.get('rasit').name, 'Rasıt');
  assert.equal(byId.get('rasit').latestRelease.tag, 'v0.1.2');
  assert.equal(byId.get('rasit').latestRelease.apkUrl, 'https://github.com/lyldz/rasit/releases/download/v0.1.2/app-release.apk');
  assert.equal(byId.get('rasit').latestRelease.apkSizeBytes, 55067644);
  assert.equal(byId.get('evc').latestRelease.tag, 'v100.07');
  assert.equal(byId.get('evc').latestRelease.apkUrl, 'https://github.com/lyldz/evc/releases/download/v100.07/Evc-v100.07.apk');
  assert.equal(byId.get('evc').latestRelease.apkSizeBytes, 1782624);
  assert.equal(byId.get('tesbik').name, 'Tesbik');
  assert.equal(byId.get('tesbik').latestRelease.tag, 'v0.3.0');
  assert.equal(byId.get('tesbik').latestRelease.apkUrl, 'https://github.com/lyldz/tesbik/releases/download/v0.3.0/app-release.apk');
  assert.equal(byId.get('tesbik').latestRelease.apkSizeBytes, 1670948);

  const expectedReleases = {
    'tam-vakti': ['v2.18.2', 'https://github.com/lyldz/tam-vakti/releases/download/v2.18.2/TamVakti-v2.18.2.apk', 3118563],
    varak: ['android-latest', 'https://github.com/lyldz/Varak/releases/download/android-latest/Varak-v108.08.apk', 6646036],
    fasila: ['v0.6.1', 'https://github.com/lyldz/fasila/releases/download/v0.6.1/app-release.apk', 2306631],
    ab: ['v0.6.5', 'https://github.com/lyldz/ab/releases/download/v0.6.5/app-release.apk', 2809155],
    yekun: ['v100.07', 'https://github.com/lyldz/yekun/releases/download/v100.07/yekun-v100.07-release.apk', 2153468],
  };
  for (const [id, [tag, apkUrl, size]] of Object.entries(expectedReleases)) {
    assert.equal(byId.get(id).latestRelease.tag, tag, id);
    assert.equal(byId.get(id).latestRelease.apkUrl, apkUrl, id);
    assert.equal(byId.get(id).latestRelease.apkSizeBytes, size, id);
  }
});
