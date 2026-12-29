import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdir, readFile, readdir } from 'node:fs/promises';
import { createRequire, globalPaths } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server.js';

const appNames = ['Tam Vakti', 'Varak', 'Fasıla', 'ab', 'Yekün', 'Çuha', 'Evc', 'Rasıt', 'Tesbik'];
const forbidden = /tasocagi|defterdar|harf\s+tepsisi|pdf-epub|varak-lore|[🚀✨🔥💡🎉]/iu;
const screenshots = fileURLToPath(new URL('../playwright-screenshots/', import.meta.url));
const require = createRequire(import.meta.url);

async function loadChromium() {
  const packages = ['playwright', 'playwright-core'];
  const roots = [
    fileURLToPath(new URL('../', import.meta.url)),
    '/root/repolar/tam-vakti',
    '/root/repolar/tam-vakti/tools',
  ];
  const globalDirectories = [...globalPaths, '/usr/local/lib/node_modules', '/usr/lib/node_modules'];
  const candidates = [
    ...roots.flatMap((root) => {
      const resolveFrom = createRequire(join(root, 'package.json'));
      return packages.map((name) => [resolveFrom, name]);
    }),
    ...globalDirectories.flatMap((directory) => packages.map((name) => [require, join(directory, name)])),
  ];

  // Playwright registers the installations that share its browser cache here.
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  const links = join(cache, '.links');
  for (const link of await readdir(links).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })) {
    const packageDir = (await readFile(join(links, link), 'utf8')).trim();
    if (packageDir) candidates.push([require, packageDir]);
  }

  const checked = new Set();
  for (const [resolveFrom, name] of candidates) {
    let entry;
    try {
      entry = resolveFrom.resolve(name);
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
      continue;
    }
    if (checked.has(entry)) continue;
    checked.add(entry);
    const { chromium } = resolveFrom(entry);
    if (!chromium) continue;
    // A different installed package version may target an uncached revision.
    const executable = await access(chromium.executablePath()).then(() => true, () => false);
    if (executable) return chromium;
  }
  assert.fail(`No installed Playwright with a cached Chromium was found (checked ${checked.size} packages)`);
}

async function checkStyles(page) {
  const css = (await readFile(new URL('../public/styles.css', import.meta.url), 'utf8'))
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\b(?:-webkit-)?backdrop-filter\s*:/i);
  for (const [declaration, value] of css.matchAll(/\b(?:transition|transition-duration|transition-delay)\s*:\s*([^;{}]+)/gi)) {
    for (const [, amount, unit] of value.matchAll(/(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(ms|s)\b/gi)) {
      assert.ok(Number(amount) * (unit.toLowerCase() === 's' ? 1000 : 1) <= 350, declaration);
    }
  }

  const gradients = css.match(/\b(?:linear|radial|conic)-gradient\([^;{}]+/gi) || [];
  const variables = [...css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)];
  const violetOrPink = await page.evaluate(({ gradients, variables }) => {
    const canvas = document.createElement('canvas').getContext('2d');
    const usesForbiddenColor = (value, seen = []) => {
      const tokens = value.match(/#[\da-f]{3,8}\b|(?:rgba?|hsla?)\([^)]*\)|[\w-]+/gi) || [];
      return tokens.some((token) => {
        if (token.startsWith('--') && !seen.includes(token)) {
          return variables.some(([key, color]) => key === token && usesForbiddenColor(color, [...seen, token]));
        }
        if (!CSS.supports('color', token)) return /(?:^|[-_])(?:purple|violet|indigo|pink)(?:$|[-_])/i.test(token);
        canvas.fillStyle = token;
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillRect(0, 0, 1, 1);
        const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
        return alpha > 0 && blue > green && red > green;
      });
    };
    return gradients.filter((value) => usesForbiddenColor(value));
  }, { gradients, variables });
  assert.deepEqual(violetOrPink, [], 'Purple, indigo and pink gradients');
}

async function checkCatalog(catalog, expected) {
  const names = catalog.getByRole('heading', { level: 3 });
  await names.last().waitFor();
  assert.deepEqual((await names.allTextContents()).map((name) => name.trim()).sort(), [...expected].sort());
  for (const name of await names.all()) assert.ok(await name.isVisible());

  const images = catalog.locator('img');
  assert.equal(await images.count(), expected.length);
  const iconStatus = await images.evaluateAll(async (icons) => Promise.all(icons.map(async (icon) => {
    try {
      await icon.decode();
    } catch {
      // Report the broken image with its source and measured state below.
    }
    return { url: icon.currentSrc || icon.src, complete: icon.complete, width: icon.naturalWidth };
  })));
  for (const { url, complete, width } of iconStatus) {
    assert.match(new URL(url).pathname, /\.svg$/i);
    assert.ok(complete && width > 0, `Broken catalog icon ${url} (complete=${complete}, naturalWidth=${width})`);
  }
}

async function checkViewport(page, label) {
  const [viewport, documentWidth, bodyWidth] = await page.evaluate(() => [
    document.documentElement.clientWidth, document.documentElement.scrollWidth, document.body.scrollWidth,
  ]);
  assert.ok(Math.max(documentWidth, bodyWidth) <= viewport,
    `${label} horizontal overflow (viewport ${viewport}, document ${documentWidth}, body ${bodyWidth})`);
  assert.doesNotMatch(await page.locator('body').innerText(), forbidden, `${label} visible text`);
  assert.doesNotMatch(await page.content(), forbidden, `${label} HTML`);
}

async function checkPage(browser, origin, label, viewport, issues) {
  const mobile = label === 'mobile';
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, colorScheme: 'light', reducedMotion: mobile ? 'reduce' : 'no-preference',
  });

  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('console', (message) => {
      if (message.type() === 'error') issues.push(`${label} console.error: ${message.text()} (${message.location().url})`);
    });
    page.on('pageerror', (error) => issues.push(`${label} pageerror: ${error.message}`));
    page.on('response', (response) => {
      if (response.status() >= 400 && response.status() < 600 && new URL(response.url()).origin === origin) {
        issues.push(`${label} HTTP ${response.status()}: ${response.url()}`);
      }
    });

    const documentResponse = await page.goto(origin);
    assert.equal(documentResponse?.status(), 200, `${label} initial navigation`);
    assert.doesNotMatch(await documentResponse.text(), forbidden, `${label} original HTML`);
    if (!mobile) await checkStyles(page);

    const catalog = page.getByRole('region', { name: 'Uygulamalar', exact: true });
    const theme = page.locator('#themeToggle');
    const filters = page.getByRole('group', { name: 'Kategoriler' });
    const background = () => page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor);
    await checkCatalog(catalog, appNames);
    assert.equal(await theme.getAttribute('aria-pressed'), 'false', `${label} initial light theme`);
    const lightBackground = await background();
    await checkViewport(page, `${label} light`);
    await page.screenshot({ path: join(screenshots, `${label}-light.png`), fullPage: true });

    await theme.click();
    assert.equal(await theme.getAttribute('aria-pressed'), 'true', `${label} dark theme toggle`);
    const darkBackground = await background();
    assert.notEqual(darkBackground, lightBackground, `${label} dark background did not change`);
    await checkViewport(page, `${label} dark`);
    if (!mobile) await page.screenshot({ path: join(screenshots, 'desktop-dark.png'), fullPage: true });
    await theme.click();
    assert.equal(await theme.getAttribute('aria-pressed'), 'false', `${label} light theme toggle`);
    assert.equal(await background(), lightBackground);

    const filterButtons = await filters.getByRole('button').all();
    assert.ok(filterButtons.length >= 3, `${label} filter controls`);
    for (const button of [theme, ...filterButtons]) {
      const bounds = await button.boundingBox();
      assert.ok(bounds && bounds.height >= 40, `${label} control ${await button.innerText() || 'Theme'} height ${bounds?.height}px`);
    }
    for (const [filter, expected] of [[/^Okuma(?:\s|$)/, ['Varak']], [/^Finans(?:\s|$)/, ['Yekün']], [/^Tümü(?:\s|$)/, appNames]]) {
      const button = filters.getByRole('button', { name: filter });
      await button.click();
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      await checkCatalog(catalog, expected);
    }

    const card = catalog.getByRole('article').filter({
      has: page.getByRole('heading', { name: 'Tam Vakti', exact: true }),
    });
    const cardVersion = await card.locator('.version').innerText();
    assert.match(cardVersion, /\d/);
    await card.getByRole('button', { name: 'İncele', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Tam Vakti', exact: true });
    await drawer.waitFor({ state: 'visible' });
    const privacy = drawer.getByRole('region', { name: /Gizlilik/ });
    assert.match(await privacy.locator('p').innerText(), /reklam|izleme|çevrimdışı/i);
    const release = drawer.getByRole('region', { name: 'Son Sürüm', exact: true });
    assert.ok(await release.getByText(cardVersion, { exact: true }).isVisible());
    await checkViewport(page, `${label} drawer`);
    if (mobile) {
      assert.ok(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
      for (const component of [drawer, page.locator('.filter-indicator')]) {
        assert.equal(await component.evaluate((element) => getComputedStyle(element).transitionDuration), '0s');
      }
    } else {
      await drawer.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
      await page.screenshot({ path: join(screenshots, 'drawer-open.png') });
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    console.log(`${label} ${viewport.width}×${viewport.height}: light ${lightBackground}, dark ${darkBackground}, catalog and controls verified`);
  } finally {
    await context.close();
  }
}

const chromium = await loadChromium();
// Keep the browser run deterministic by serving the real catalog with snapshot releases.
const server = createAppServer({ fetchImpl: async () => ({ ok: false }) });
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  await mkdir(screenshots, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const issues = [];
  const failures = [];
  for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 375, height: 812 }]]) {
    try {
      await checkPage(browser, origin, label, viewport, issues);
    } catch (error) {
      failures.push(new Error(`${label} QA failed: ${error.message}`, { cause: error }));
    }
  }
  if (issues.length) failures.push(new Error(issues.join('\n')));
  if (failures.length) throw new AggregateError(failures, 'UI QA failed');
  console.log(`No console errors, page errors or same-origin HTTP 4xx/5xx. Screenshots in ${screenshots}`);
} finally {
  try {
    await browser?.close();
  } finally {
    if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}
