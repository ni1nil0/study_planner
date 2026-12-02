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

function safeRasterImage(value) {
  if (typeof value !== 'string' || !value.startsWith('data:')) return '';
  const match = /^data:([^;,]+);base64,([a-z\d+/]+={0,2})$/i.exec(value);
  return match && rasterImageMime.test(match[1]) ? value : '';
}

function safeImageSource(value) {
  return safeRasterImage(value) || parseWebUrl(value)?.href || '';
}
