document.documentElement.lang = tide.locale;
document.title = tide.t('name');

const $ = (sel, root = document) => root.querySelector(sel);
const el = html => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);
const clock = sec => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const icon = (d, fill) => `<svg viewBox="0 0 24 24" ${fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"'}><path d="${d}"/></svg>`;
const icons = {
  films: icon('M4 6h16v12H4zM9 6v12M15 6v12'),
  credits: icon('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01'),
  back: icon('M15 5l-7 7 7 7'),
  play: icon('M7 4.5v15l12.5-7.5z', true),
};

const Store = {
  read(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; }
  },
  write(key, val) {
    localStorage.setItem(key, JSON.stringify(val));
  },
  progressOf(seriesId) {
    return this.read('om_progress')[seriesId] || {};
  },
  saveEpisode(series, episodeTitle, position, duration) {
    const prog = this.read('om_progress');
    (prog[series.id] ??= {})[episodeTitle] = [Math.round(position), Math.round(duration)];
    this.write('om_progress', prog);

    const hist = this.read('om_history');
    hist[series.id] = {
      id: series.id,
      title: series.title,
      episode: episodeTitle,
      position: Math.round(position),
      duration: Math.round(duration),
      colors: series.colors,
      license: series.license,
      at: Date.now(),
    };
    this.write('om_history', hist);
  },
  history() {
    return Object.values(this.read('om_history')).sort((a, b) => b.at - a.at);
  },
};

function toast(msg) {
  const node = $('#toast');
  node.textContent = msg;
  node.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => node.classList.remove('on'), 2400);
}

const counted = (key, n) => tide.t(n === 1 ? `${key}.one` : `${key}.many`, { n });

const RESUME_REFRESH_MS = 3 * 60 * 1000;

function isVerificationError(err) {
  return err?.code === 'verification';
}

function errorStateHTML(err, title, retryAttr) {
  if (isVerificationError(err)) {
    return `<div class="empty">
      <strong style="display:block;color:var(--text);margin-bottom:6px">${esc(tide.t('verify.title'))}</strong>
      <p>${esc(tide.t('verify.text'))}</p>
      <button class="btn" ${retryAttr}>${esc(tide.t('retry'))}</button>
    </div>`;
  }
  return `<div class="empty">
    <strong style="display:block;color:var(--text);margin-bottom:6px">${esc(title)}</strong>
    <p>${esc(err?.message || err)}</p>
    <button class="btn" ${retryAttr}>${esc(tide.t('retry'))}</button>
  </div>`;
}

let active = null; // { series, index, state }
let filmsRun = 0;

function resumeSection() {
  const hist = Store.history();
  if (!hist.length) return '';
  return `<section>
    <h2>${esc(tide.t('continue'))}</h2>
    <div class="rail">
      ${hist.map(h => {
        const pct = h.duration ? Math.min(100, (h.position / h.duration) * 100) : 0;
        return `<button class="card" data-resume="${esc(h.id)}">
          <div class="poster" style="--c1:${esc(h.colors[0])};--c2:${esc(h.colors[1])}">
            <span class="badge">${esc(h.license)}</span>
            <span class="year">${clock(h.position)} / ${clock(h.duration)}</span>
            <em style="width:${pct}%"></em>
          </div>
          <div class="card-info">
            <b>${esc(h.title)}</b>
            <small>${esc(h.episode)}</small>
          </div>
        </button>`;
      }).join('')}
    </div>
  </section>`;
}

const Tabs = {
  films: {
    label: tide.t('tab.films'),
    icon: icons.films,
    render(box) { this.refresh(box); },
    async refresh(box, { quiet = false } = {}) {
      const mine = ++filmsRun;
      const isOnScreen = () => currentTab === 'films' && $('#stack').children.length === 0 && box.classList.contains('on');
      let drewOnce = false;
      const draw = (films, info) => {
        if (mine !== filmsRun) return;
        if ((drewOnce && !info?.cached) || quiet || info?.error) {
          if (!isOnScreen()) return;
        }
        if (info?.error) {
          toast(isVerificationError(info.error) ? tide.t('verify.toast') : (info.error.message || tide.t('error.refresh')));
          return;
        }
        const anthology = Site.anthology();
        const scrollTop = box.scrollTop;
        box.innerHTML = `<header class="big">
            <h1>${esc(tide.t('name'))}</h1>
            <p>${esc(tide.t('subtitle'))}</p>
          </header>
          <div class="banner">
            <span class="tag">${esc(tide.t('banner.tag'))}</span>
            <h2>${esc(anthology.title)}</h2>
            <p>${esc(anthology.summary)}</p>
            <button class="btn-play" data-play-anthology>${icons.play}<span>${esc(tide.t('banner.play', { n: anthology.episodes.length }))}</span></button>
          </div>
          ${resumeSection()}
          <section>
            <h2>${esc(tide.t('films'))}</h2>
            <div class="grid">
              ${films.map(f => `<button class="card" data-open="${esc(f.id)}">
                <div class="poster" style="--c1:${esc(f.colors[0])};--c2:${esc(f.colors[1])}">
                  <span class="badge">${esc(f.license)}</span>
                  <span class="year">${esc(f.year)}</span>
                </div>
                <div class="card-info">
                  <b>${esc(f.title)}</b>
                  <small>${esc(f.durationLabel)} · ${esc(counted('sources', f.episodes.length))}</small>
                </div>
              </button>`).join('')}
            </div>
          </section>`;
        box.scrollTop = scrollTop;
        drewOnce = true;
      };

      try {
        await tide.cache.show('films:home', async () => Site.films(), draw);
      } catch (err) {
        if (mine !== filmsRun) return;
        box.innerHTML = `<header class="big"><h1>${esc(tide.t('name'))}</h1></header>` + errorStateHTML(err, tide.t('error.films'), 'data-retry-films');
        $('[data-retry-films]', box)?.addEventListener('click', () => this.refresh(box));
      }
    },
  },
  credits: {
    label: tide.t('tab.credits'),
    icon: icons.credits,
    render(box) { this.refresh(box); },
    refresh(box) {
      const films = Site.films();
      const hist = Store.history();
      box.innerHTML = `<header class="big">
          <h1>${esc(tide.t('credits.title'))}</h1>
          <p>${esc(tide.t('credits.subtitle'))}</p>
        </header>
        <section>
          ${films.map(f => `<div class="license-card">
            <b>${esc(f.title)} (${esc(f.year)}) — ${esc(f.license)}</b>
            <p>${esc(f.credit)}</p>
            <button class="link-btn" data-url="${esc(f.licenseUrl)}">${esc(tide.t('credits.terms'))}</button>
          </div>`).join('')}
        </section>
        <section>
          <h2>${esc(tide.t('history'))}</h2>
          ${hist.length
            ? `<div class="eps">${hist.map(h => `<button class="ep" data-resume="${esc(h.id)}">
                <b>${esc(h.title)}</b>
                <small>${esc(h.episode)} · ${clock(h.position)}</small>
              </button>`).join('')}</div>
              <button class="btn soft" data-clear-history>${esc(tide.t('history.clear'))}</button>`
            : `<div class="empty">${esc(tide.t('history.empty'))}</div>`}
        </section>`;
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
  while ($('#stack').children.length > depth) $('#stack').lastElementChild.remove();
  Tabs[currentTab]?.refresh?.($(`#tab-${currentTab}`));
});

function redrawDetail(seriesId) {
  document.querySelectorAll('.page.push').forEach(p => {
    if (p.dataset.film === seriesId) p.redraw?.();
  });
}

function startPlayback(series, index) {
  const ep = series.episodes[index];
  if (!ep) return;
  const saved = Store.progressOf(series.id)[ep.title] || [0, 0];
  const resumeAt = saved[1] > 0 && saved[0] / saved[1] > 0.95 ? 0 : saved[0];

  active = { series, index, state: 'loading' };
  redrawDetail(series.id);

  tide.player.open({
    title: series.title,
    episodes: series.episodes.map(e => ({ title: e.title })),
    index,
    position: resumeAt,
    source: async i => {
      const target = series.episodes[i];
      if (!target) throw new Error(tide.t('error.notFound'));
      return { url: target.url };
    },
  }).catch(err => {
    active = null;
    redrawDetail(series.id);
    toast(err.message || tide.t('error.player'));
  });
}

tide.player.onchange = ({ state, index, position, duration, message }) => {
  if (!active) return;
  const { series } = active;
  const changed = active.index !== index || active.state !== state;
  active.index = index;
  active.state = state;

  if (duration > 0 && position > 1) {
    const ep = series.episodes[index];
    if (ep) Store.saveEpisode(series, ep.title, position, duration);
  }
  if (state === 'failed') toast(tide.t('error.playback', { message: message || tide.t('error.unknown') }));
  if (state === 'failed' || state === 'closed') active = null;
  if (changed) {
    redrawDetail(series.id);
    Tabs[currentTab]?.refresh?.($(`#tab-${currentTab}`));
  }
};

async function openFilm(id, autoPlay = false) {
  const initial = Site.film(id);
  const page = el(`<div class="page push" data-film="${esc(id)}">
    <header class="bar">
      <button class="back" data-back aria-label="${esc(tide.t('back'))}">${icons.back}</button>
      <strong>${esc(initial?.title || tide.t('loading'))}</strong>
    </header>
    <div class="film-wrap"></div>
  </div>`);
  push(page);
  const wrap = $('.film-wrap', page);
  const isOnScreen = () => page.isConnected && page === $('#stack').lastElementChild;
  let currentSeries = initial;
  let autoPlayed = false;

  const draw = (series = currentSeries, info = null) => {
    if (!series) return;
    if (!isOnScreen() && info) return;
    if (info?.error) {
      toast(isVerificationError(info.error) ? tide.t('verify.toast') : (info.error.message || tide.t('error.refresh')));
      return;
    }
    currentSeries = series;
    $('header.bar strong', page).textContent = series.title;
    const scrollTop = page.scrollTop;
    const prog = Store.progressOf(series.id);
    const last = Store.read('om_history')[series.id];
    const isPlayingHere = active?.series.id === series.id;
    const targetIdx = isPlayingHere
      ? active.index
      : Math.max(0, series.episodes.findIndex(e => e.title === last?.episode));

    wrap.innerHTML = `<div class="hero">
        <div class="poster" style="--c1:${esc(series.colors[0])};--c2:${esc(series.colors[1])}">
          <span class="badge">${esc(series.license)}</span>
          <h1>${esc(series.title)}</h1>
        </div>
        <div class="hero-body">
          <div class="hero-meta">${esc(series.year)} · ${esc(series.durationLabel)} · ${esc(counted('episodes', series.episodes.length))}</div>
          <p class="hero-desc">${esc(series.summary)}</p>
          <div class="credit-box"><strong>${esc(tide.t('credits.credit'))}</strong> ${esc(series.credit)} (${esc(series.license)})</div>
          <button class="btn" data-play-main>${icons.play}<span>${esc(tide.t(isPlayingHere ? 'watch.playing' : last ? 'watch.continue' : 'watch', { title: series.episodes[targetIdx]?.title }))}</span></button>
        </div>
      </div>
      <section>
        <h2>${esc(tide.t('episodes.title'))}</h2>
        <div class="eps">
          ${series.episodes.map((e, i) => {
            const p = prog[e.title];
            const pct = p && p[1] ? Math.min(100, (p[0] / p[1]) * 100) : 0;
            const on = isPlayingHere && active.index === i;
            return `<button class="ep ${on ? 'on' : ''}" data-ep="${i}">
              <b>${esc(e.title)}</b>
              <small>${p && p[1] ? `${clock(p[0])} / ${clock(p[1])}` : esc(e.label)}</small>
              ${pct ? `<em style="width:${pct}%"></em>` : ''}
            </button>`;
          }).join('')}
        </div>
      </section>`;
    page.scrollTop = scrollTop;
    if (autoPlay && !autoPlayed) {
      autoPlayed = true;
      $('[data-play-main]', wrap)?.click();
    }
  };

  page.redraw = () => draw(currentSeries);
  wrap.addEventListener('click', e => {
    if (!currentSeries) return;
    if (e.target.closest('[data-play-main]')) {
      const last = Store.read('om_history')[currentSeries.id];
      const idx = active?.series.id === currentSeries.id
        ? active.index
        : Math.max(0, currentSeries.episodes.findIndex(x => x.title === last?.episode));
      startPlayback(currentSeries, idx);
      return;
    }
    const epBtn = e.target.closest('[data-ep]');
    if (epBtn) startPlayback(currentSeries, Number(epBtn.dataset.ep));
  });

  async function load() {
    try {
      await tide.cache.show(
        `film:${id}`,
        async () => {
          const found = Site.film(id);
          if (!found) throw new Error(tide.t('error.notFound'));
          return found;
        },
        draw
      );
    } catch (err) {
      if (!isOnScreen()) return;
      wrap.innerHTML = errorStateHTML(err, tide.t('error.film'), 'data-retry-film');
      $('[data-retry-film]', wrap)?.addEventListener('click', load);
    }
  }

  page.refresh = () => load();
  await load();
}

tide.app.onresume = ({ away }) => {
  if (away < RESUME_REFRESH_MS) return;
  if ($('#stack').children.length === 0) {
    if (currentTab === 'films') Tabs.films.refresh($('#tab-films'), { quiet: true });
    else Tabs[currentTab]?.refresh?.($(`#tab-${currentTab}`));
  } else {
    $('#stack').lastElementChild?.refresh?.();
  }
};

document.addEventListener('click', e => {
  const urlBtn = e.target.closest('[data-url]');
  if (urlBtn) {
    tide.openURL(urlBtn.dataset.url).catch(err => toast(err.message || tide.t('error.openURL')));
    return;
  }
  const tabBtn = e.target.closest('#bar [data-tab]');
  if (tabBtn) return showTab(tabBtn.dataset.tab);
  if (e.target.closest('[data-play-anthology]')) return startPlayback(Site.anthology(), 0);
  const resumeBtn = e.target.closest('[data-resume]');
  if (resumeBtn) return openFilm(resumeBtn.dataset.resume, true);
  const openBtn = e.target.closest('[data-open]');
  if (openBtn) return openFilm(openBtn.dataset.open, false);
  if (e.target.closest('[data-clear-history]')) {
    localStorage.removeItem('om_progress');
    localStorage.removeItem('om_history');
    Tabs.credits.refresh($(`#tab-credits`));
    toast(tide.t('history.cleared'));
    return;
  }
  if (e.target.closest('[data-back]')) return history.back();
});

history.replaceState({ depth: 0 }, '');
showTab('films');
