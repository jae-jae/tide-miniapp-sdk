export function isHlsPlaylist(urlString, contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('application/vnd.apple.mpegurl') || ct.includes('application/x-mpegurl')) {
    return true;
  }
  try {
    const parsed = new URL(urlString);
    return parsed.pathname.toLowerCase().endsWith('.m3u8');
  } catch {
    return /\.m3u8(\?|$)/i.test(String(urlString));
  }
}

/**
 * Rewrites all URIs in an HLS master or media playlist (segments, variants, #EXT-X-KEY, #EXT-X-MAP, etc.)
 * through `makeProxyUrl(absoluteUrl)`.
 */
export function rewriteHlsPlaylist(playlistText, baseUrl, makeProxyUrl) {
  const lines = String(playlistText).split(/\r?\n/);
  const out = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }

    if (trimmed.startsWith('#')) {
      // Rewrite URI="..." attributes inside tags like #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, #EXT-X-I-FRAME-STREAM-INF
      const rewritten = line.replace(/URI="([^"]+)"/gi, (_, rawUri) => {
        try {
          const abs = new URL(rawUri, baseUrl).href;
          return `URI="${makeProxyUrl(abs)}"`;
        } catch {
          return `URI="${rawUri}"`;
        }
      });
      out.push(rewritten);
      continue;
    }

    // Non-comment line is a playlist or media segment URI
    try {
      const abs = new URL(trimmed, baseUrl).href;
      out.push(makeProxyUrl(abs));
    } catch {
      out.push(line);
    }
  }

  return out.join('\n');
}
