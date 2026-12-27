// Everything that knows the site lives here. For a real site, replace the sample data below with tide.fetch()
// and DOMParser or JSON.parse. The texts of the interface are in i18n.json.
const Site = (() => {
  // Sample content. A real site sends its own, in its own language, so nothing of it is in i18n.json.
  const SAMPLES = {
    en: [
    {
      id: 'item-1',
      tag: 'guide',
      code: '01',
      title: 'Getting Started',
      summary: 'Keep every selector of the site in site.js, so that the interface stays small and easy to maintain.',
      author: 'Developer Docs',
      minutes: 3,
      body: [
        'A Tide mini app is a static web page that runs in WebKit on iOS. With tide.fetch, which Tide provides, it reads the HTTPS sites it has declared without CORS.',
        'Keep addresses, mirrors and parsing in site.js. When the site changes its design, this is usually the only file to edit.'
      ]
    },
    {
      id: 'item-2',
      tag: 'design',
      code: '02',
      title: 'Safe Areas and the Capsule',
      summary: 'Leave room for the capsule at the top right and the home indicator at the bottom, and make touch targets at least 44 pt.',
      author: 'Design Guide',
      minutes: 4,
      body: [
        'Tide draws a capsule with a menu and a close button at the top right. Headers use --tide-capsule-width to keep their title clear of it.',
        'Add env(safe-area-inset-bottom) to a fixed bottom bar. Detail pages use history.pushState and popstate, so that swiping back works as in any app.'
      ]
    },
    {
      id: 'item-3',
      tag: 'design',
      code: '03',
      title: 'Light and Dark Mode',
      summary: 'Use named colors in CSS variables, so that every page is easy to read in both.',
      author: 'Design Guide',
      minutes: 2,
      body: [
        'With <meta name="color-scheme" content="light dark"> and CSS variables, backgrounds, cards, lines and text follow the system.',
        'Set light and dark colors under background in tideapp.json too, or the first screen flashes while it loads.'
      ]
    },
    {
      id: 'item-4',
      tag: 'tools',
      code: '04',
      title: 'Screenshots and Checks',
      summary: 'Let steps.json tap, type, scroll and take screenshots, and run check before you package.',
      author: 'SDK Workflow',
      minutes: 5,
      body: [
        'tideapp run repeats the steps in headless Chrome at the size of a phone and saves screenshots, in light and dark mode and in any language.',
        'When everything looks right, tideapp check reviews the manifest, the texts and the CSP rules, and tideapp pack makes the .tideapp file.'
      ]
    },
    {
      id: 'item-5',
      tag: 'guide',
      code: '05',
      title: 'The Four States of a Page',
      summary: 'Give every page a skeleton, an empty state, an error and a Retry button, so that it is never blank.',
      author: 'Architecture',
      minutes: 3,
      body: [
        'A request can time out at any moment, and a site can change. site.js should throw an error that says what happened; the interface shows it with a Retry button.',
        'Data that can be fetched again belongs in tide.cache. Favorites, settings and progress belong in localStorage.'
      ]
    },
    {
      id: 'item-6',
      tag: 'tools',
      code: '06',
      title: 'Security and CSP Rules',
      summary: 'No inline scripts, no CDNs, and no HTML from a site without escaping it.',
      author: 'Security',
      minutes: 4,
      body: [
        'Tide sends a strict Content-Security-Policy with every page: scripts have to be files in the package, and events are attached with addEventListener.',
        'Read text from a site with textContent and escape it before it goes into HTML, so that no script of the site can get in.'
      ]
    }
    ],
    zh: [
    {
      id: 'item-1',
      tag: 'guide',
      code: '01',
      title: '快速上手潮汐小程序',
      summary: '将网站选择器集中放在 site.js，让界面层保持轻量、清晰且易于维护。',
      author: '开发文档',
      minutes: 3,
      body: [
        '潮汐小程序是一个在 iOS WebKit 中运行的静态网页包，通过宿主注入的 tide.fetch 即可无视 CORS 读取声明过的 HTTPS 站点。',
        '把网址规则、镜像切换和页面解析都集中在 site.js 里。以后目标网站改版时，通常只需要修改这一个文件。'
      ]
    },
    {
      id: 'item-2',
      tag: 'design',
      code: '02',
      title: '安全区与胶囊避让',
      summary: '预留右上角胶囊区域、底部 Home 指示条安全区，并保证至少 44 pt 的点击热区。',
      author: '设计规范',
      minutes: 4,
      body: [
        '潮汐会在页面右上角绘制菜单与关闭胶囊。顶部标题栏使用 --tide-capsule-width 留出右侧空间，避免标题与胶囊重叠。',
        '固定底栏需要加上 env(safe-area-inset-bottom)，详情页使用 history.pushState 和 popstate 配合原生左滑返回手势。'
      ]
    },
    {
      id: 'item-3',
      tag: 'design',
      code: '03',
      title: '浅色与深色模式适配',
      summary: '使用语义化颜色变量，确保页面在浅色与深色外观下都清晰可读。',
      author: '设计规范',
      minutes: 2,
      body: [
        '配合 <meta name="color-scheme" content="light dark"> 和 CSS 变量，背景、卡片、分割线与文字会自动跟随系统外观切换。',
        '同时在 tideapp.json 的 background 中设置 light 与 dark 颜色，避免首屏加载时闪烁。'
      ]
    },
    {
      id: 'item-4',
      tag: 'tools',
      code: '04',
      title: '自动化截图与校验',
      summary: '使用 steps.json 自动点击、输入、滚动并截图检查，打包前运行 check 校验。',
      author: 'SDK 工作流',
      minutes: 5,
      body: [
        '执行 tideapp run 会在无头 Chrome 中按手机尺寸重放操作步骤并保存截图，方便逐页检查浅色与深色视觉效果。',
        '界面确认无误后，运行 tideapp check 检查清单与 CSP 规范，再用 tideapp pack 打成 .tideapp 安装包。'
      ]
    },
    {
      id: 'item-5',
      tag: 'guide',
      code: '05',
      title: '完善四种界面状态',
      summary: '为每个异步页面实现加载骨架、空状态、报错与重试按钮，避免出现白屏。',
      author: '架构实践',
      minutes: 3,
      body: [
        '网络请求随时可能超时，目标网站也可能改版。site.js 应抛出明确的错误说明，界面层据此展示错误提示与「重试」按钮。',
        '短期页面缓存可放在内存 Map 中，用户的收藏、设置和观看进度则保存在 localStorage。'
      ]
    },
    {
      id: 'item-6',
      tag: 'tools',
      code: '06',
      title: '安全与 CSP 约束',
      summary: '禁止内联脚本、外部 CDN 和直接拼接未转义的远端 HTML。',
      author: '安全准则',
      minutes: 4,
      body: [
        '潮汐会对所有页面下发严格的 Content-Security-Policy：JS 必须放在本地独立文件中，并通过 addEventListener 绑定事件。',
        '从网站提取文本时请使用 textContent，拼接 HTML 前务必经过转义函数处理，防止远端网页注入恶意脚本。'
      ]
    }
  
    ]
  };
  const ITEMS = tide.locale.startsWith('zh') ? SAMPLES.zh : SAMPLES.en;

  // How it looks for a real site:
  // const mirrors = ['https://example.com', 'https://mirror.example.com'];
  // const cache = new Map();
  // async function fetchDoc(path) {
  //   const res = await tide.fetch(mirrors[0] + path);
  //   if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  //   return new DOMParser().parseFromString(res.text, 'text/html');
  // }

  const cache = new Map();

  return {
    categories: ['all', 'guide', 'design', 'tools'],
    async list({ category = 'all', query = '', simulateError = false } = {}) {
      await new Promise(r => setTimeout(r, 90));
      if (simulateError) throw new Error(tide.t('error.simulated'));
      const key = `${category}|${query.trim().toLowerCase()}`;
      if (cache.has(key)) return cache.get(key);
      const q = query.trim().toLowerCase();
      const rows = ITEMS.filter(item => {
        const matchCat = category === 'all' || item.tag === category;
        const matchQ = !q || item.title.toLowerCase().includes(q) || item.summary.toLowerCase().includes(q);
        return matchCat && matchQ;
      });
      cache.set(key, rows);
      return rows;
    },
    async detail(id) {
      await new Promise(r => setTimeout(r, 50));
      const item = ITEMS.find(x => x.id === id);
      if (!item) throw new Error(tide.t('error.notFound'));
      return item;
    },
    clearCache() {
      cache.clear();
    }
  };
})();
