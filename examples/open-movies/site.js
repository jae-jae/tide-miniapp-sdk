// Openly licensed Blender Foundation films with verified direct HTTPS media URLs.
const Site = (() => {
  const FILMS = [
    {
      id: 'big-buck-bunny',
      title: 'Big Buck Bunny',
      year: '2008',
      durationLabel: tide.t('minutes', { n: 10 }),
      license: 'CC BY 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      credit: '© 2008 Blender Foundation | www.bigbuckbunny.org',
      colors: ['#16a34a', '#0284c7'],
      summary: tide.t('big-buck-bunny.about'),
      episodes: [
        {
          title: 'Big Buck Bunny — Full Film',
          label: `${tide.t('kind.feature')} · MP4`,
          url: 'https://media.w3.org/2010/05/bunny/movie.mp4',
        },
        {
          title: 'Big Buck Bunny — Trailer',
          label: `${tide.t('kind.trailer')} · MP4`,
          url: 'https://media.w3.org/2010/05/bunny/trailer.mp4',
        },
      ],
    },
    {
      id: 'sintel',
      title: 'Sintel',
      year: '2010',
      durationLabel: tide.t('trailer', { n: 1 }),
      license: 'CC BY 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      credit: '© 2010 Blender Foundation | durian.blender.org',
      colors: ['#dc2626', '#7c2d12'],
      summary: tide.t('sintel.about'),
      episodes: [
        {
          title: 'Sintel — 720p Trailer',
          label: '720p · MP4',
          url: 'https://download.blender.org/durian/trailer/sintel_trailer-720p.mp4',
        },
        {
          title: 'Sintel — 1080p Trailer',
          label: '1080p · MP4',
          url: 'https://download.blender.org/durian/trailer/sintel_trailer-1080p.mp4',
        },
        {
          title: 'Sintel — 480p Trailer',
          label: '480p · MP4',
          url: 'https://download.blender.org/durian/trailer/sintel_trailer-480p.mp4',
        },
      ],
    },
    {
      id: 'tears-of-steel',
      title: 'Tears of Steel',
      year: '2012',
      durationLabel: tide.t('minutes', { n: 12 }),
      license: 'CC BY 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      credit: '© 2012 Blender Foundation | mango.blender.org',
      colors: ['#0284c7', '#4f46e5'],
      summary: tide.t('tears-of-steel.about'),
      episodes: [
        {
          title: 'Tears of Steel — 720p',
          label: `${tide.t('kind.feature')} · MOV`,
          url: 'https://download.blender.org/demo/movies/ToS/tears_of_steel_720p.mov',
        },
      ],
    },
    {
      id: 'elephants-dream',
      title: 'Elephants Dream',
      year: '2006',
      durationLabel: tide.t('minutes', { n: 11 }),
      license: 'CC BY 2.5',
      licenseUrl: 'https://creativecommons.org/licenses/by/2.5/',
      credit: '© 2006 Blender Foundation / Netherlands Media Art Institute',
      colors: ['#7c3aed', '#db2777'],
      summary: tide.t('elephants-dream.about'),
      episodes: [
        {
          title: 'Elephants Dream — 720p',
          label: '720p · MOV',
          url: 'https://download.blender.org/ED/elephantsdream-720-h264-st-aac.mov',
        },
        {
          title: 'Elephants Dream — 480p',
          label: '480p · MOV',
          url: 'https://download.blender.org/ED/elephantsdream-480-h264-st-aac.mov',
        },
      ],
    },
  ];

  // Anthology series plays one primary cut from every film in sequence for continuous auto-next playback.
  const ANTHOLOGY = {
    id: 'blender-anthology',
    title: tide.t('anthology.title'),
    year: '2006–2012',
    durationLabel: tide.t('anthology.length', { n: FILMS.length }),
    license: 'CC BY 2.5 / 3.0',
    licenseUrl: 'https://studio.blender.org/films/',
    credit: 'Blender Foundation Open Movies (CC BY 2.5 / 3.0)',
    colors: ['#ea580c', '#7c3aed'],
    summary: tide.t('anthology.about'),
    episodes: FILMS.map(f => ({
      title: `${f.title} (${f.year})`,
      label: `${f.license} · ${f.durationLabel}`,
      url: f.episodes[0].url,
    })),
  };

  return {
    anthology: () => ANTHOLOGY,
    films: () => FILMS,
    film(id) {
      if (id === ANTHOLOGY.id) return ANTHOLOGY;
      return FILMS.find(f => f.id === id) || null;
    },
  };
})();
