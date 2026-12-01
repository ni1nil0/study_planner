const pinHosts = new Set([
  'pinterest.com', 'www.pinterest.com', 'kr.pinterest.com', 'uk.pinterest.com',
  ...['co.kr', 'co.uk', 'ca', 'de', 'fr'].flatMap((suffix) => ['pinterest.', 'www.pinterest.'].map((prefix) => prefix + suffix)),
]);
const pinOrigin = 'https://www.pinterest.com';
const widgetEndpoint = 'https://widgets.pinterest.com/v3/pidgets/pins/info/';
const widgetCallback = 'studyPlannerPinPreview';
const redirects = new Set([301, 302, 303, 307, 308]);

// Convert pin links to stable cache keys and rebuild each allowed fetch URL without share parameters.
export function parsePinterestLink(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  if (url.hostname === 'pin.it') {
    const code = url.pathname.match(/^\/([A-Za-z0-9]{1,32})\/?$/)?.[1];
    return code ? { key: 'short:' + code, redirect: 'https://pin.it/' + code } : null;
  }
  if (url.hostname === 'api.pinterest.com') {
    const code = url.pathname.match(/^\/url_shortener\/([A-Za-z0-9]{1,32})\/redirect\/?$/)?.[1];
    return code ? {
      key: 'short:' + code,
      redirect: 'https://api.pinterest.com/url_shortener/' + code + '/redirect/',
    } : null;
  }
  if (!pinHosts.has(url.hostname)) return null;
  const id = url.pathname.match(/^\/pin\/(?:[^/]+--)?([0-9]{1,30})(?:\/sent)?\/?$/)?.[1];
  if (!id) return null;
  const path = '/pin/' + id + '/';
  return { key: 'pin:' + id, id, url: pinOrigin + path, page: 'https://' + url.hostname + path };
}

async function readBoundedText(body, limit, allowPartial = false) {
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return buffer + decoder.decode();
      if (bytes + value.byteLength > limit) {
        await reader.cancel();
        if (allowPartial) return buffer + decoder.decode(value.subarray(0, limit - bytes));
        throw new Error('Body too large');
      }
      bytes += value.byteLength;
      buffer += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function decodeMetadata(value, limit) {
  if (typeof value !== 'string') return '';
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return value.replace(/&(#(?:x[0-9a-f]{1,6}|\d{1,7})|amp|quot|apos|lt|gt|nbsp);/gi, (entity, name) => {
    if (name[0] !== '#') return entities[name.toLowerCase()];
    const hex = name[1].toLowerCase() === 'x';
    const codepoint = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return codepoint <= 0x10ffff ? String.fromCodePoint(codepoint) : entity;
  }).replace(/\s+/g, ' ').trim().slice(0, limit);
}

function thumbnail(value) {
  try {
    const url = new URL(decodeMetadata(value, 2048), pinOrigin);
    if (url.origin !== 'https://i.pinimg.com' || url.username || url.password
        || !/\.(?:avif|gif|jpe?g|png|webp)$/i.test(url.pathname)) return '';
    return url.origin + url.pathname;
  } catch {
    return '';
  }
}

function htmlPreview(markup) {
  const metadata = new Map();
  for (const tag of markup.matchAll(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = new Map();
    for (const field of tag[0].matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs.set(field[1].toLowerCase(), field[2] ?? field[3] ?? field[4]);
    }
    const name = (attrs.get('property') || attrs.get('name') || '').toLowerCase();
    const content = attrs.get('content');
    if (name && content && !metadata.has(name)) metadata.set(name, content);
  }
  return {
    title: decodeMetadata(metadata.get('og:title') || metadata.get('twitter:title'), 200),
    description: decodeMetadata(metadata.get('og:description') || metadata.get('description'), 350),
    image: thumbnail(metadata.get('og:image') || metadata.get('twitter:image')),
  };
}

function jsonMetadata(text) {
  const cleaned = text.trim().replace(/^\/\*\*\/\s*/, '');
  const prefix = widgetCallback + '(';
  const payload = cleaned.startsWith(prefix) ? cleaned.slice(prefix.length).replace(/\)\s*;?\s*$/, '') : cleaned;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function widgetPreview(text, id) {
  const data = jsonMetadata(text)?.data;
  const pin = Array.isArray(data) && data.find((item) => String(item?.id) === id && !item.error);
  if (!pin) return null;
  const images = [pin.images?.['600x']?.url, pin.images?.['237x']?.url, pin.images?.orig?.url,
    pin.videos?.video_list?.V_HLSV4?.thumbnail];
  return {
    title: decodeMetadata(pin.title || pin.grid_title || pin.story_pin_data?.metadata?.pin_title || pin.description, 200),
    description: decodeMetadata(pin.description, 350),
    image: images.map(thumbnail).find(Boolean) || '',
  };
}

/** @param {(attempts: {stage: string, status: number | string}[]) => void} [reportFailure] */
export async function fetchPinterestPreview(pin, fetcher = fetch, reportFailure = () => {}) {
  // Share redirects and metadata fallbacks consume the same request budget and deadline.
  const deadline = AbortSignal.timeout(5500);
  const attempts = [];
  const unavailable = () => {
    reportFailure(attempts);
    return null;
  };
  const request = async (stage, url, accept) => {
    if (attempts.length >= 4 || deadline.aborted) return null;
    const attempt = { stage, status: 'network_error' };
    attempts.push(attempt);
    try {
      const reply = await fetcher(url, {
        redirect: 'manual',
        signal: AbortSignal.any([deadline, AbortSignal.timeout(2200)]),
        headers: { accept, 'User-Agent': 'StudyPlanner/1.0' },
      });
      attempt.status = reply.status;
      return reply;
    } catch {
      return null;
    }
  };
  for (let hop = 0; hop < 2 && pin.redirect; hop++) {
    try {
      const reply = await request('short_link', pin.redirect, 'text/html');
      if (!reply) return unavailable();
      const target = reply.headers.get('Location');
      await reply.body?.cancel();
      if (!redirects.has(reply.status) || !target) return unavailable();
      pin = parsePinterestLink(new URL(target, pin.redirect).href);
      if (!pin) return unavailable();
    } catch {
      return unavailable();
    }
  }
  if (!pin.url) return unavailable();

  async function resource(stage, url, types, size, followPageRedirect = false) {
    try {
      const reply = await request(stage, url, types.join(', '));
      if (!reply) return '';
      if (followPageRedirect && redirects.has(reply.status)) {
        const location = reply.headers.get('Location');
        await reply.body?.cancel();
        const target = location && parsePinterestLink(new URL(location, url).href);
        return target?.id === pin.id && target.page !== url ? resource(stage, target.page, types, size) : '';
      }
      const contentType = reply.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      const page = stage === 'page';
      if (!reply.ok || !types.includes(contentType) || (!page && Number(reply.headers.get('content-length')) > size)) {
        await reply.body?.cancel();
        return '';
      }
      return await readBoundedText(reply.body, size, page);
    } catch {
      return '';
    }
  }

  const endpoint = pinOrigin + '/oembed.json?' + new URLSearchParams({ url: pin.url });
  const metadata = jsonMetadata(await resource('oembed', endpoint, ['application/json'], 64 * 1024));
  const preview = {
    title: decodeMetadata(metadata?.title, 200),
    description: decodeMetadata(metadata?.description, 350),
    image: thumbnail(metadata?.thumbnail_url),
  };
  if (preview.image && preview.title) return preview;

  // Pinterest's public Pin widget provides another metadata source. Parse the JSONP as data.
  const widgetUrl = widgetEndpoint + '?' + new URLSearchParams({
    pin_ids: pin.id, base_scheme: 'https', callback: widgetCallback,
  });
  const widget = widgetPreview(await resource('widget', widgetUrl,
    ['application/json', 'application/javascript', 'text/javascript', 'text/plain'], 192 * 1024), pin.id);
  for (const key of ['title', 'description', 'image']) preview[key] ||= widget?.[key] || '';
  if (preview.image && preview.title) return preview;

  const page = htmlPreview(await resource('page', pin.page, ['text/html', 'application/xhtml+xml'], 512 * 1024, true));
  for (const key of ['title', 'description', 'image']) preview[key] ||= page[key];
  return Object.values(preview).some(Boolean) ? preview : unavailable();
}

// Check the browser origin and account, then reserve a cache entry before going to Pinterest.
export function createPinterestHandler({ origin, localOrigin, isEnabled, authenticate, reserve, finish, lookup = fetchPinterestPreview }) {
  return async (request) => {
    const requestOrigin = request.headers.get('Origin');
    if (!requestOrigin || (requestOrigin !== origin && requestOrigin !== localOrigin)) {
      return new Response(null, { status: 403 });
    }
    const headers = {
      'Access-Control-Allow-Origin': requestOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      'Access-Control-Expose-Headers': 'Retry-After',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const respond = (body, status = 200, retryAfter) => Response.json(body, {
      status, headers: retryAfter ? { ...headers, 'Retry-After': String(retryAfter) } : headers,
    });
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Max-Age': '600' } });
    }
    if (request.method !== 'POST') return respond({ error: 'unavailable' }, 405);
    if (!isEnabled()) return respond({ error: 'disabled' }, 503);

    try {
      const user = await authenticate(request.headers.get('Authorization'));
      if (!user) return respond({ error: 'sign_in' }, 401);
      let body;
      try {
        body = JSON.parse(await readBoundedText(request.body, 8192));
      } catch {
        return respond({ error: 'invalid_pin' }, 400);
      }
      const pin = parsePinterestLink(body?.url);
      if (!pin) return respond({ error: 'invalid_pin' }, 400);
      const reservation = await reserve(user, pin.key);
      const sendPreview = (preview) => preview && (preview.title || preview.image || preview.description)
        ? respond(preview)
        : respond({ error: 'missing' }, 422);

      switch (reservation.status) {
        case 'cached':
          return sendPreview(reservation.payload);
        case 'pending':
          return respond({ error: 'pending' }, 409);
        case 'cooldown':
        case 'daily_limit':
          return respond({ error: reservation.status }, 429, reservation.retry_after);
        case 'reserved': {
          const preview = await lookup(pin);
          await finish(pin.key, reservation.ticket, preview);
          return sendPreview(preview);
        }
        default:
          return respond({ error: 'unavailable' }, 503);
      }
    } catch {
      return respond({ error: 'unavailable' }, 503);
    }
  };
}
