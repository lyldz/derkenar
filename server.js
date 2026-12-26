import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.png', 'image/png'],
  ['.json', 'application/json; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
]);

const STATIC_ROUTES = new Set(['/index.html', '/styles.css', '/app.js']);
const FAVICON_ROUTE = '/assets/icons/favicon.svg';
const RELEASE_TIMEOUT_MS = 3500;

function acceptsGzip(header = '') {
  let wildcardAllowed = false;
  for (const entry of header.split(',')) {
    const [coding, ...params] = entry.toLowerCase().split(';').map((part) => part.trim());
    const weight = params.find((part) => /^q\s*=/.test(part));
    const quality = weight === undefined ? '1' : weight.slice(weight.indexOf('=') + 1).trim();
    const allowed = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(quality) && Number(quality) > 0;
    if (coding === 'gzip') return allowed;
    if (coding === '*') wildcardAllowed = allowed;
  }
  return wildcardAllowed;
}

function send(request, response, status, body, contentType, cacheControl = 'no-store') {
  const compressible = /^(?:text\/|application\/json|image\/svg\+xml)/.test(contentType);
  const gzip = compressible && acceptsGzip(request.headers['accept-encoding']);
  const payload = gzip ? gzipSync(body) : Buffer.from(body);

  response.setHeader('Content-Type', contentType);
  response.setHeader('Cache-Control', cacheControl);
  if (compressible) response.setHeader('Vary', 'Accept-Encoding');
  if (gzip) response.setHeader('Content-Encoding', 'gzip');

  if (status === 200 && cacheControl !== 'no-store') {
    const etag = `"${createHash('sha256').update(payload).digest('base64url')}"`;
    response.setHeader('ETag', etag);
    const validators = (request.headers['if-none-match'] ?? '').split(',');
    if (validators.some((value) => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag)) {
      response.writeHead(304).end();
      return;
    }
  }

  response.setHeader('Content-Length', payload.length);
  response.writeHead(status).end(request.method === 'HEAD' ? undefined : payload);
}

function isInside(directory, file) {
  const path = relative(directory, file);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function fetchLatestRelease(repo, fetchImpl) {
  if (typeof repo !== 'string' || !/^[\w-]+\/[\w.-]+$/.test(repo)) return null;
  const [owner, name] = repo.split('/');
  if (name === '.' || name === '..') return null;

  const controller = new AbortController();
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'lyldzlab-showcase',
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  let timer;
  const timeout = new Promise((resolveTimeout) => {
    timer = setTimeout(() => {
      resolveTimeout(null);
      controller.abort();
    }, RELEASE_TIMEOUT_MS);
  });

  async function fetchRelease() {
    const response = await fetchImpl(`https://api.github.com/repos/${owner}/${name}/releases/latest`, {
      headers,
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const release = await response.json();
    if (![release?.tag_name, release?.published_at, release?.html_url]
      .every((value) => typeof value === 'string' && value.length > 0)) return null;
    return release;
  }

  try {
    return await Promise.race([fetchRelease(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createAppServer({
  dataFile = new URL('./data/apps.json', import.meta.url),
  publicDir = fileURLToPath(new URL('./public/', import.meta.url)),
  fetchImpl = globalThis.fetch,
  cacheTtlMs = 15 * 60 * 1000,
} = {}) {
  const staticRoot = resolve(publicDir);
  const startedAt = process.uptime();
  let cachedApps;
  let expiresAt = 0;
  let refresh;

  async function syncApps() {
    const snapshot = JSON.parse(await readFile(dataFile, 'utf8'));
    const apps = Array.isArray(snapshot) ? snapshot : snapshot.apps;
    const releases = new Map();
    let updatedCount = 0;
    const updatedApps = await Promise.all(apps.map(async (app) => {
      if (!releases.has(app.repo)) releases.set(app.repo, fetchLatestRelease(app.repo, fetchImpl));
      const release = await releases.get(app.repo);
      if (!release) return app;

      updatedCount += 1;
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const apk = assets.find((asset) =>
        typeof asset?.name === 'string' &&
        asset.name.toLowerCase().endsWith('.apk') &&
        typeof asset.browser_download_url === 'string' &&
        asset.browser_download_url.length > 0);
      return {
        ...app,
        latestRelease: {
          ...app.latestRelease,
          tag: release.tag_name,
          name: release.name || release.tag_name,
          publishedAt: release.published_at,
          url: release.html_url,
          apkUrl: apk?.browser_download_url ?? null,
          apkSizeBytes: apk?.size ?? null,
        },
      };
    }));

    let releaseSource = 'snapshot';
    if (updatedCount > 0) releaseSource = updatedCount === apps.length ? 'live' : 'partial';
    cachedApps = JSON.stringify({
      ...(Array.isArray(snapshot) ? {} : snapshot),
      apps: updatedApps,
      releaseSource,
      syncedAt: new Date().toISOString(),
    });
    expiresAt = Date.now() + cacheTtlMs;
    return cachedApps;
  }

  function getApps() {
    if (cachedApps !== undefined && Date.now() < expiresAt) return cachedApps;
    refresh ??= syncApps().finally(() => { refresh = undefined; });
    return refresh;
  }

  return createServer(async (request, response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);

    const sendJSON = (status, value, cacheControl) => {
      send(request, response, status, JSON.stringify(value), MIME_TYPES.get('.json'), cacheControl);
    };
    const sendText = (status, value) => send(request, response, status, value, 'text/plain; charset=utf-8');

    let pathname;
    try {
      pathname = decodeURIComponent(request.url.split('?', 1)[0]);
    } catch {
      return sendText(400, 'Bad Request');
    }
    if (!pathname.startsWith('/') || /[\x00-\x1f\x7f\\]/.test(pathname) || pathname.split('/').includes('..')) {
      return sendText(400, 'Bad Request');
    }

    const isAPI = pathname === '/api' || pathname.startsWith('/api/');
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (pathname === '/healthz') {
        return sendJSON(200, { ok: true, service: 'lyldzlab', uptimeSec: Math.floor(process.uptime() - startedAt) });
      }
      if (pathname === '/api/apps') {
        try {
          const body = await getApps();
          return send(request, response, 200, body, MIME_TYPES.get('.json'), 'public, max-age=300');
        } catch {
          return sendJSON(500, { error: 'Could not load apps' });
        }
      }

      const isFavicon = pathname === '/favicon.ico';
      const route = pathname === '/' ? '/index.html' : isFavicon ? FAVICON_ROUTE : pathname;
      const contentType = MIME_TYPES.get(extname(route).toLowerCase());
      if (contentType && (STATIC_ROUTES.has(route) || route.startsWith('/assets/'))) {
        try {
          const root = await realpath(staticRoot);
          const candidate = resolve(root, `.${route}`);
          if (!isInside(root, candidate)) return sendText(404, 'Not Found');
          const file = await realpath(candidate);
          if (isInside(root, file) && (await stat(file)).isFile()) {
            const cacheControl = contentType.startsWith('text/html') ? 'no-cache' : 'public, max-age=86400';
            return send(request, response, 200, await readFile(file), contentType, cacheControl);
          }
        } catch (error) {
          if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return sendText(500, 'Internal Server Error');
        }
      }
      if (isFavicon) {
        response.setHeader('Cache-Control', 'no-store');
        return response.writeHead(204).end();
      }
    }

    if (isAPI) return sendJSON(404, { error: 'Not Found' });
    return sendText(404, 'Not Found');
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  server.listen(Number(process.env.PORT) || 8080, '0.0.0.0');
  process.on('SIGTERM', () => server.close());
  process.on('SIGINT', () => server.close());
}
