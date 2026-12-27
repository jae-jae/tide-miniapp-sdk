const $ = (sel, root = document) => root.querySelector(sel);
const el = html => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

document.documentElement.lang = tide.locale;
document.title = tide.t('name');

const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const icons = {
  browse: icon('M4 6h7v6H4zM13 6h7v6h-7zM4 14h7v6H4zM13 14h7v6h-7z'),
  saved: icon('M6 4h12v17l-6-4-6 4z'),
  search: icon('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4'),
  back: icon('M15 5l-7 7 7 7'),
};

const Store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key, val) {
    localStorage.setItem(key, JSON.stringify(val));
  },
  settings() {
    return { layout: 'cards', showSummary: true, simulateError: false, ...this.get('settings', {}) };
  },
  updateSettings(patch) {
    const next = { ...this.settings(), ...patch };
    this.set('settings', next);
    return next;
  },
  savedIds() {
    return this.get('saved', []);
  },
  isSaved(id) {
    return this.savedIds().includes(id);
  },
  toggleSave(id) {
    const list = this.savedIds();
    const next = list.includes(id) ? list.filter(x => x !== id) : [id, ...list];
    this.set('saved', next);
    return next.includes(id);
  },
};

function toast(msg) {
  const node = $('#toast');
  node.textContent = msg;
  node.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => node.classList.remove('on'), 2400);
}

function skeleton(isGrid) {
  const items = Array.from({ length: 4 }, () =>
    '<div class="card ghost"><div class="thumb"></div><div class="meta"><div class="line"></div><div class="line short"></div></div></div>'
  ).join('');
  return `<div class="list ${isGrid ? 'grid' : ''}">${items}</div>`;
}

function cardHTML(item, settings) {
  return `<button class="card" data-open="${esc(item.id)}">
    <div class="thumb">${esc(item.code)}</div>
    <div class="meta">
      <b>${esc(item.title)}</b>
      ${settings.showSummary ? `<p>${esc(item.summary)}</p>` : ''}
      <small>${esc(tide.t(`category.${item.tag}`))} · ${esc(tide.t('minutes', { n: item.minutes }))}</small>
    </div>
  </button>`;
}

const RESUME_REFRESH_MS = 3 * 60 * 1000;

function isVerificationError(err) {
  return err?.code === 'verification';
}

function errorStateHTML(err, title, extraBtn = '') {
  if (isVerificationError(err)) {
    return `<div class="state">
      <strong>${esc(tide.t('verify.title'))}</strong>
      <p>${esc(tide.t('verify.text'))}</p>
      <div class="detail-acts" style="justify-content:center">
        <button class="btn primary" data-retry>${esc(tide.t('retry'))}</button>
        ${extraBtn}
      </div>
    </div>`;
  }
  return `<div class="state">
    <strong>${esc(title)}</strong>
    <p>${esc(err?.message || err)}</p>
    <div class="detail-acts" style="justify-content:center">
      <button class="btn primary" data-retry>${esc(tide.t('retry'))}</button>
      ${extraBtn}
    </div>
  </div>`;
}

let activeCategory = 'all';
let searchQuery = '';
let browseRun = 0;

function isBrowseOnScreen(box) {
  return currentTab === 'browse' && $('#stack').children.length === 0 && box.classList.contains('on');
}

async function loadBrowse(box, { quiet = false } = {}) {
  const body = $('.browse-body', box);
  const settings = Store.settings();
  const isGrid = settings.layout === 'grid';
  const mine = ++browseRun;
  const cacheKey = `browse:${activeCategory}:${searchQuery.trim().toLowerCase()}`.slice(0, 180);
  if (!quiet) body.innerHTML = skeleton(isGrid);

  let drewOnce = false;
  const draw = (items, info) => {
    if (mine !== browseRun) return;
    if ((drewOnce && !info.cached) || quiet || info.error) {
      if (!isBrowseOnScreen(box)) return;
    }
    if (info.error) {
      toast(isVerificationError(info.error) ? tide.t('verify.toast') : (info.error.message || tide.t('error.refresh')));
      return;
    }
    const scrollTop = box.scrollTop;
    if (!items.length) {
      body.innerHTML = `<div class="state">
        <strong>${esc(tide.t('empty.title'))}</strong>
        <p>${esc(searchQuery ? tide.t('empty.search', { query: searchQuery }) : tide.t('empty.category'))}</p>
        <button class="btn" data-reset-filter>${esc(tide.t('empty.reset'))}</button>
      </div>`;
    } else {
      body.innerHTML = `<div class="list ${isGrid ? 'grid' : ''}">${items.map(i => cardHTML(i, settings)).join('')}</div>`;
    }
    box.scrollTop = scrollTop;
    drewOnce = true;
  };

  try {
    await tide.cache.show(
      cacheKey,
      () => Site.list({
        category: activeCategory,
        query: searchQuery,
        simulateError: settings.simulateError,
      }),
      draw
    );
  } catch (err) {
    if (mine !== browseRun) return;
    body.innerHTML = errorStateHTML(err, tide.t('error.load'));
  }
}

const Tabs = {
  browse: {
    label: tide.t('tab.browse'),
    icon: icons.browse,
    render(box) {
      box.innerHTML = `<header class="big">
          <h1>${esc(tide.t('browse.title'))}</h1>
          <p>${esc(tide.t('browse.subtitle'))}</p>
        </header>
        <div class="search-wrap">
          ${icons.search}
          <input id="search-input" type="search" placeholder="${esc(tide.t('browse.search'))}" value="${esc(searchQuery)}" autocomplete="off">
        </div>
        <div class="chips" role="tablist" aria-label="${esc(tide.t('browse.categories'))}">
          ${Site.categories.map(c => `<button class="chip ${c === activeCategory ? 'on' : ''}" data-cat="${esc(c)}">${esc(tide.t(`category.${c}`))}</button>`).join('')}
        </div>
        <div class="browse-body"></div>`;

      const input = $('#search-input', box);
      let timer;
      input.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          searchQuery = input.value;
          loadBrowse(box);
        }, 120);
      });
      box.addEventListener('click', e => {
        const catBtn = e.target.closest('[data-cat]');
        if (catBtn) {
          activeCategory = catBtn.dataset.cat;
          box.querySelectorAll('[data-cat]').forEach(b => b.classList.toggle('on', b.dataset.cat === activeCategory));
          loadBrowse(box);
          return;
        }
        if (e.target.closest('[data-retry]')) {
          Store.updateSettings({ simulateError: false });
          loadBrowse(box);
          return;
        }
        if (e.target.closest('[data-reset-filter]')) {
          activeCategory = 'all';
          searchQuery = '';
          input.value = '';
          box.querySelectorAll('[data-cat]').forEach(b => b.classList.toggle('on', b.dataset.cat === 'all'));
          loadBrowse(box);
        }
      });
      loadBrowse(box);
    },
    refresh(box) {
      loadBrowse(box);
    },
  },
  saved: {
    label: tide.t('tab.saved'),
    icon: icons.saved,
    async render(box) {
      await this.refresh(box);
    },
    async refresh(box) {
      const settings = Store.settings();
      const ids = Store.savedIds();
      const all = await Site.list({ category: 'all', query: '' });
      const items = ids.map(id => all.find(x => x.id === id)).filter(Boolean);

      box.innerHTML = `<header class="big">
          <h1>${esc(tide.t('saved.title'))}</h1>
          <p>${esc(tide.t('saved.subtitle'))}</p>
        </header>
        <div class="section-title">${esc(tide.t('saved.count', { n: items.length }))}</div>
        <div class="saved-list"></div>
        <div class="section-title">${esc(tide.t('settings.title'))}</div>
        <div class="group">
          <button class="row-btn" data-setting="layout">
            <span>${esc(tide.t('settings.layout'))}</span>
            <small>${esc(tide.t(settings.layout === 'grid' ? 'settings.grid' : 'settings.cards'))}</small>
          </button>
          <button class="row-btn" data-setting="showSummary">
            <span>${esc(tide.t('settings.summary'))}</span>
            <small>${esc(tide.t(settings.showSummary ? 'settings.on' : 'settings.off'))}</small>
          </button>
          <button class="row-btn" data-setting="simulateError">
            <span>${esc(tide.t('settings.fail'))}</span>
            <small>${esc(tide.t(settings.simulateError ? 'settings.on' : 'settings.off'))}</small>
          </button>
          <button class="row-btn" data-clear-saved>
            <span>${esc(tide.t('settings.clear'))}</span>
            <small>${items.length}</small>
          </button>
        </div>`;

      const listEl = $('.saved-list', box);
      if (!items.length) {
        listEl.innerHTML = `<div class="state" style="padding:26px 16px">
          <strong>${esc(tide.t('saved.empty'))}</strong>
          <p>${esc(tide.t('saved.hint'))}</p>
        </div>`;
      } else {
        listEl.innerHTML = `<div class="list">${items.map(i => cardHTML(i, settings)).join('')}</div>`;
      }

      box.onclick = e => {
        const sBtn = e.target.closest('[data-setting]');
        if (sBtn) {
          const key = sBtn.dataset.setting;
          const cur = Store.settings();
          if (key === 'layout') Store.updateSettings({ layout: cur.layout === 'grid' ? 'cards' : 'grid' });
          else Store.updateSettings({ [key]: !cur[key] });
          this.refresh(box);
          toast(tide.t('settings.stored'));
          return;
        }
        if (e.target.closest('[data-clear-saved]')) {
          Store.set('saved', []);
          Site.clearCache();
          tide.cache.clear().catch(() => {});
          this.refresh(box);
          toast(tide.t('settings.cleared'));
        }
      };
    },
  },
};

let currentTab = '';
function showTab(name) {
  if (currentTab === name) {
    $(`#tab-${name}`)?.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  currentTab = name;
  let box = $(`#tab-${name}`);
  if (!box) {
    box = el(`<div class="page" id="tab-${name}"></div>`);
    $('#tabs').append(box);
    Tabs[name].render(box);
  } else {
    Tabs[name].refresh?.(box);
  }
  document.querySelectorAll('#tabs > .page').forEach(p => p.classList.toggle('on', p === box));
  drawBar();
}

function drawBar() {
  $('#bar').innerHTML = Object.entries(Tabs).map(([key, t]) =>
    `<button data-tab="${key}" class="${key === currentTab ? 'on' : ''}">${t.icon}<span>${esc(t.label)}</span></button>`
  ).join('');
}

function push(node) {
  history.pushState({ depth: $('#stack').children.length + 1 }, '');
  $('#stack').append(node);
  node.getBoundingClientRect();
  node.classList.add('on');
}

addEventListener('popstate', e => {
  const depth = e.state?.depth || 0;
  while ($('#stack').children.length > depth) {
    $('#stack').lastElementChild.remove();
  }
  Tabs[currentTab]?.refresh?.($(`#tab-${currentTab}`));
});

async function openDetail(id) {
  const page = el(`<div class="page push">
    <header class="bar">
      <button class="back" data-back aria-label="${esc(tide.t('back'))}">${icons.back}</button>
      <strong>${esc(tide.t('loading'))}</strong>
    </header>
    <div class="detail-wrap"></div>
  </div>`);
  push(page);
  const wrap = $('.detail-wrap', page);
  const isOnScreen = () => page.isConnected && page === $('#stack').lastElementChild;

  const drawItem = (item, info) => {
    if (!isOnScreen()) return;
    if (info?.error) {
      toast(isVerificationError(info.error) ? tide.t('verify.toast') : (info.error.message || tide.t('error.refresh')));
      return;
    }
    const scrollTop = page.scrollTop;
    $('header.bar strong', page).textContent = item.title;
    const renderActions = () => {
      const saved = Store.isSaved(item.id);
      wrap.innerHTML = `<div class="detail-hero">
        <span class="badge">${esc(tide.t(`category.${item.tag}`))}</span>
        <h1>${esc(item.title)}</h1>
        <p class="detail-meta">${esc(item.author)} · ${esc(tide.t('minutes', { n: item.minutes }))}</p>
        <div class="detail-body">${item.body.map(p => `<p style="margin-top:10px">${esc(p)}</p>`).join('')}</div>
        <div class="detail-acts">
          <button class="btn ${saved ? '' : 'primary'}" data-toggle-save>${esc(tide.t(saved ? 'saved' : 'save'))}</button>
        </div>
      </div>`;
      $('[data-toggle-save]', wrap).onclick = () => {
        const nowSaved = Store.toggleSave(item.id);
        toast(tide.t(nowSaved ? 'saved.added' : 'saved.removed'));
        renderActions();
      };
    };
    renderActions();
    page.scrollTop = scrollTop;
  };

  async function load({ quiet = false } = {}) {
    if (!quiet) wrap.innerHTML = skeleton(false);
    try {
      await tide.cache.show(`detail:${id}`, () => Site.detail(id), drawItem);
    } catch (err) {
      if (!isOnScreen()) return;
      wrap.innerHTML = errorStateHTML(err, tide.t('error.open'), `<button class="btn" data-back>${esc(tide.t('back'))}</button>`);
      $('[data-retry]', wrap)?.addEventListener('click', () => load());
    }
  }

  page.refresh = () => load({ quiet: true });
  await load();
}

tide.app.onresume = ({ away }) => {
  if (away < RESUME_REFRESH_MS) return;
  if ($('#stack').children.length === 0) {
    if (currentTab === 'browse') loadBrowse($('#tab-browse'), { quiet: true });
    else Tabs[currentTab]?.refresh?.($(`#tab-${currentTab}`));
  } else {
    $('#stack').lastElementChild?.refresh?.();
  }
};

document.addEventListener('click', e => {
  const tabBtn = e.target.closest('#bar [data-tab]');
  if (tabBtn) return showTab(tabBtn.dataset.tab);
  const openBtn = e.target.closest('[data-open]');
  if (openBtn) return openDetail(openBtn.dataset.open);
  if (e.target.closest('[data-back]')) return history.back();
});

history.replaceState({ depth: 0 }, '');
showTab('browse');
