(() => {
  'use strict';

  const THEME_KEY = 'derkenar-theme';
  const dateFormatter = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
  const sizeFormatter = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const state = {
    apps: [],
    categories: [],
    activeCategory: 'all',
    releaseSource: 'snapshot',
    syncedAt: null,
    status: 'loading',
  };

  let els;
  let lastFocused = null;

  const pad = (value) => String(value).padStart(2, '0');

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[char]));
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '—' : dateFormatter.format(date);
  }

  function fmtSize(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '';
    return `${sizeFormatter.format(bytes / 1000000)} MB`;
  }

  function versionLabel(app) {
    const release = app.latestRelease || {};
    if (release.tag && release.tag !== 'android-latest') return release.tag;
    const match = String(release.name || '').match(/v?\d+(?:\.\d+)+/);
    if (match) return match[0].startsWith('v') ? match[0] : `v${match[0]}`;
    return release.tag || '—';
  }

  function storedTheme() {
    try {
      const value = localStorage.getItem(THEME_KEY);
      return value === 'dark' || value === 'light' ? value : null;
    } catch {
      return null;
    }
  }

  function applyTheme(theme, persist) {
    document.documentElement.dataset.theme = theme;
    const isDark = theme === 'dark';
    els.themeToggle.setAttribute('aria-pressed', String(isDark));
    els.themeToggle.setAttribute('aria-label', isDark ? 'Açık temaya geç' : 'Koyu temaya geç');
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, theme);
      } catch {
        /* storage unavailable */
      }
    }
  }

  function setupTheme() {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const saved = storedTheme();
    applyTheme(saved || (media.matches ? 'dark' : 'light'), false);
    els.themeToggle.addEventListener('click', () => {
      applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
    });
    media.addEventListener('change', (event) => {
      if (!storedTheme()) applyTheme(event.matches ? 'dark' : 'light', false);
    });
  }

  function countFor(categoryId) {
    if (categoryId === 'all') return state.apps.length;
    return state.apps.filter((app) => app.category === categoryId).length;
  }

  function moveIndicator() {
    const active = els.filterBar.querySelector('.filter-btn[aria-pressed="true"]');
    if (!active || !els.filterIndicator) return;
    els.filterIndicator.style.width = `${active.offsetWidth}px`;
    els.filterIndicator.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  function renderFilters() {
    const buttons = state.categories.map((category) => {
      const active = category.id === state.activeCategory;
      return `<button class="filter-btn" type="button" data-category="${esc(category.id)}" aria-pressed="${active}"><span>${esc(category.label)}</span><span class="filter-count">${pad(countFor(category.id))}</span></button>`;
    });
    els.filterBar.innerHTML = `<span class="filter-indicator" aria-hidden="true"></span>${buttons.join('')}`;
    els.filterIndicator = els.filterBar.querySelector('.filter-indicator');
    moveIndicator();
    if (document.fonts?.ready) document.fonts.ready.then(moveIndicator);
  }

  function setCategory(categoryId) {
    state.activeCategory = categoryId;
    els.filterBar.querySelectorAll('.filter-btn').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.category === categoryId));
    });
    moveIndicator();
    renderCatalog();
  }

  function updateMeta() {
    const count = pad(state.apps.length);
    const live = state.releaseSource === 'live';
    const sourceLabel = live ? 'GitHub sürümleri güncel' : 'Kayıtlı sürüm özeti';

    els.appCount.textContent = `${count} uygulama`;
    els.statApps.textContent = count;
    els.syncText.textContent = sourceLabel;
    els.syncStatus.classList.toggle('is-snapshot', !live);
    els.footerSource.textContent = sourceLabel;
    els.footerSync.textContent = fmtDate(state.syncedAt);
    if (state.syncedAt) els.footerSync.setAttribute('datetime', state.syncedAt);
    else els.footerSync.removeAttribute('datetime');
  }

  function filteredApps() {
    const apps = state.activeCategory === 'all'
      ? state.apps
      : state.apps.filter((app) => app.category === state.activeCategory);
    return [...apps].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  function cardHead(app, version) {
    return `<div class="card-head">
      <span class="order-no">${pad(app.order ?? 0)}</span>
      <span class="icon-frame"><img src="${esc(app.icon)}" alt="" width="48" height="48"></span>
      <div class="card-title-group">
        <h3 class="card-title">${esc(app.name)}</h3>
        <p class="meaning">${esc(app.meaning || '')}</p>
      </div>
      <span class="version">${esc(version)}</span>
    </div>`;
  }

  function featuredCard(app) {
    const release = app.latestRelease || {};
    const version = versionLabel(app);
    const size = fmtSize(release.apkSizeBytes);
    const apkLabel = size ? `APK İndir · ${size}` : 'APK İndir';
    const apkUrl = release.apkUrl || app.repoUrl;
    const features = Array.isArray(app.highlights) ? app.highlights.slice(0, 3) : [];

    return `<article class="featured-card">
      ${cardHead(app, version)}
      <p class="featured-tagline">${esc(app.tagline || app.summary || '')}</p>
      <ul class="highlights">${features.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
      <div class="card-actions">
        <a class="btn btn-primary" href="${esc(apkUrl)}" target="_blank" rel="noopener noreferrer">${esc(apkLabel)}</a>
        <button class="btn btn-secondary" type="button" data-open="${esc(app.id)}">İncele</button>
        <a class="link-quiet" href="${esc(app.repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a>
      </div>
    </article>`;
  }

  function catalogCard(app) {
    const release = app.latestRelease || {};
    const version = versionLabel(app);
    const apkUrl = release.apkUrl || app.repoUrl;

    return `<article class="catalog-card">
      ${cardHead(app, version)}
      <p class="catalog-meta">${esc(app.platform || '')}</p>
      <p class="catalog-summary">${esc(app.tagline || app.summary || '')}</p>
      <div class="card-actions">
        <button class="btn btn-primary" type="button" data-open="${esc(app.id)}">İncele</button>
        <a class="link-quiet" href="${esc(apkUrl)}" target="_blank" rel="noopener noreferrer">APK</a>
        <a class="link-quiet" href="${esc(app.repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a>
      </div>
    </article>`;
  }

  function renderCatalog() {
    if (state.status === 'loading') {
      els.catalog.innerHTML = `<div class="skeleton-grid" aria-hidden="true">
        <div class="skeleton-block skeleton-featured"></div>
        <div class="skeleton-block skeleton-featured"></div>
        <div class="skeleton-block"></div>
        <div class="skeleton-block"></div>
      </div>
      <p class="sr-only" role="status">Uygulamalar yükleniyor</p>`;
      return;
    }

    if (state.status === 'error') {
      els.catalog.innerHTML = `<div class="state-panel" role="alert">
        <p>Uygulama kataloğu şu anda yüklenemedi. Bağlantınızı kontrol edip yeniden deneyin.</p>
        <button class="btn btn-primary" type="button" data-retry>Tekrar dene</button>
      </div>`;
      return;
    }

    const apps = filteredApps();
    if (!apps.length) {
      els.catalog.innerHTML = `<div class="state-panel">
        <p>Bu kategoride henüz uygulama yok.</p>
        <button class="btn btn-secondary" type="button" data-reset>Tüm uygulamaları göster</button>
      </div>`;
      return;
    }

    if (state.activeCategory === 'all') {
      const featured = apps.filter((app) => app.featured);
      const rest = apps.filter((app) => !app.featured);
      const featuredSection = featured.length
        ? `<section aria-label="Öne Çıkanlar">
            <h2 class="section-title">Öne Çıkanlar</h2>
            <div class="featured-grid">${featured.map(featuredCard).join('')}</div>
          </section>`
        : '';
      els.catalog.innerHTML = `${featuredSection}
        <section aria-label="Katalog">
          <h2 class="section-title">Katalog</h2>
          <div class="catalog-grid">${rest.map(catalogCard).join('')}</div>
        </section>`;
      return;
    }

    const category = state.categories.find((item) => item.id === state.activeCategory);
    els.catalog.innerHTML = `<section aria-label="${esc(category ? category.label : 'Kategori')}">
      <h2 class="section-title">${esc(category ? category.label : 'Kategori')}</h2>
      <div class="catalog-list">${apps.map(catalogCard).join('')}</div>
    </section>`;
  }

  function drawerContent(app) {
    const release = app.latestRelease || {};
    const version = versionLabel(app);
    const size = fmtSize(release.apkSizeBytes);
    const apkLabel = size ? `APK İndir · ${size}` : 'APK İndir';
    const apkUrl = release.apkUrl || app.repoUrl;
    const features = Array.isArray(app.highlights) ? app.highlights : [];

    return `<div class="drawer-head">
      <span class="icon-frame"><img src="${esc(app.icon)}" alt="" width="48" height="48"></span>
      <button class="drawer-close" type="button" data-close aria-label="Detay çekmecesini kapat">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
      </button>
    </div>
    <div class="drawer-body">
      <p class="drawer-kicker">${esc(app.platform || '')} · ${esc(app.categoryLabel || '')}</p>
      <h2 class="drawer-title" id="drawerTitle">${esc(app.name)}</h2>
      <p class="drawer-meaning">${esc(app.meaning || '')}</p>
      <p class="drawer-stack">${esc(app.stack || '')}</p>
      <p class="drawer-summary">${esc(app.summary || app.tagline || '')}</p>
      <section aria-labelledby="drawerFeaturesTitle">
        <h3 class="drawer-section-title" id="drawerFeaturesTitle">Özellikler</h3>
        <ul class="highlights">${features.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
      </section>
      <section class="drawer-note" aria-labelledby="drawerPrivacyTitle">
        <h3 class="drawer-section-title" id="drawerPrivacyTitle">Gizlilik ve Çevrimdışı Notu</h3>
        <p>${esc(app.privacyNote || '')}</p>
      </section>
      <section class="drawer-release" aria-labelledby="drawerReleaseTitle">
        <h3 class="drawer-section-title" id="drawerReleaseTitle">Son Sürüm</h3>
        <dl class="release-meta">
          <div><dt>Sürüm</dt><dd>${esc(version)}</dd></div>
          <div><dt>Tarih</dt><dd>${esc(fmtDate(release.publishedAt))}</dd></div>
          <div><dt>APK Boyutu</dt><dd>${esc(size || '—')}</dd></div>
        </dl>
        <p class="drawer-notes">${esc(release.notesSummary || '')}</p>
        <a class="btn btn-primary" href="${esc(apkUrl)}" target="_blank" rel="noopener noreferrer">${esc(apkLabel)}</a>
        <div class="drawer-links">
          <a class="link-quiet" href="${esc(release.url || app.repoUrl)}" target="_blank" rel="noopener noreferrer">Sürüm Notları</a>
          <a class="link-quiet" href="${esc(app.repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub Deposu</a>
        </div>
      </section>
    </div>`;
  }

  function openDrawer(appId) {
    const app = state.apps.find((item) => item.id === appId);
    if (!app) return;
    lastFocused = document.activeElement;
    els.drawer.innerHTML = drawerContent(app);
    els.drawer.removeAttribute('inert');
    els.drawer.setAttribute('aria-hidden', 'false');
    els.drawer.classList.add('is-open');
    els.scrim.classList.add('is-open');
    const closeButton = els.drawer.querySelector('.drawer-close');
    if (closeButton) closeButton.focus();
  }

  function closeDrawer() {
    if (!els.drawer.classList.contains('is-open')) return;
    els.drawer.classList.remove('is-open');
    els.scrim.classList.remove('is-open');
    els.drawer.setAttribute('aria-hidden', 'true');
    els.drawer.setAttribute('inert', '');
    if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
    lastFocused = null;
  }

  async function loadApps() {
    state.status = 'loading';
    renderCatalog();
    try {
      const response = await fetch('/api/apps', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP');
      const data = await response.json();
      if (!data || !Array.isArray(data.apps)) throw new Error('Payload');

      state.apps = data.apps;
      state.categories = Array.isArray(data.categories) && data.categories.length
        ? data.categories
        : [{ id: 'all', label: 'Tümü' }];
      state.releaseSource = data.releaseSource || 'snapshot';
      state.syncedAt = data.syncedAt || data.site?.generatedAt || null;
      if (!state.categories.some((category) => category.id === state.activeCategory)) state.activeCategory = 'all';
      state.status = 'ready';

      renderFilters();
      updateMeta();
      renderCatalog();
    } catch {
      state.status = 'error';
      renderCatalog();
    }
  }

  function init() {
    els = {
      themeToggle: document.getElementById('themeToggle'),
      appCount: document.getElementById('appCount'),
      statApps: document.getElementById('statApps'),
      syncStatus: document.getElementById('syncStatus'),
      syncText: document.getElementById('syncText'),
      filterBar: document.getElementById('filterBar'),
      filterIndicator: null,
      catalog: document.getElementById('catalog'),
      scrim: document.getElementById('scrim'),
      drawer: document.getElementById('drawer'),
      footerSource: document.getElementById('footerSource'),
      footerSync: document.getElementById('footerSync'),
    };

    setupTheme();

    window.addEventListener('resize', moveIndicator);

    els.filterBar.addEventListener('click', (event) => {
      const button = event.target.closest('.filter-btn');
      if (button && button.dataset.category) setCategory(button.dataset.category);
    });

    els.catalog.addEventListener('click', (event) => {
      const openButton = event.target.closest('[data-open]');
      if (openButton) {
        openDrawer(openButton.dataset.open);
        return;
      }
      if (event.target.closest('[data-retry]')) {
        loadApps();
        return;
      }
      if (event.target.closest('[data-reset]')) setCategory('all');
    });

    els.scrim.addEventListener('click', closeDrawer);

    els.drawer.addEventListener('click', (event) => {
      if (event.target.closest('[data-close]')) closeDrawer();
    });

    els.drawer.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || !els.drawer.classList.contains('is-open')) return;
      const focusable = els.drawer.querySelectorAll('a[href], button:not([disabled])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && els.drawer.classList.contains('is-open')) closeDrawer();
    });

    loadApps();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
