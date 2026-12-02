const rasterImageMime = /^image\/(?:png|apng|jpe?g|gif|webp|avif|bmp|tiff|heic|heif|x-icon|vnd\.microsoft\.icon)$/i;

function parseWebUrl(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function behanceProjectInfo(link) {
  const url = parseWebUrl(link);
  if (!url || url.port || !['behance.net', 'www.behance.net'].includes(url.hostname)) return null;
  const project = /^\/gallery\/(\d{1,20})(?:\/([^/]+))?\/?$/.exec(url.pathname);
  if (!project) return null;
  let title = '';
  if (project[2]) {
    try {
      title = decodeURIComponent(project[2]).replace(/[-\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100);
    } catch {
      // A malformed slug doesn't prevent embedding by project ID.
    }
  }
  return { id: project[1], url: 'https://www.behance.net' + url.pathname, title };
}

function behanceProjectEmbedUrl(link) {
  const project = behanceProjectInfo(link);
  return project ? 'https://www.behance.net/embed/project/' + project.id + '?ilo0=1' : '';
}

function safeRasterImage(value) {
  if (typeof value !== 'string' || !value.startsWith('data:')) return '';
  const match = /^data:([^;,]+);base64,([a-z\d+/]+={0,2})$/i.exec(value);
  return match && rasterImageMime.test(match[1]) ? value : '';
}

function safeImageSource(value) {
  return safeRasterImage(value) || parseWebUrl(value)?.href || '';
}
