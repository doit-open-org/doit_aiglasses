const SUPPORTED_EXTENSIONS = Object.freeze({
  avi: 'video',
  jpg: 'image',
  jpeg: 'image',
  wav: 'audio',
  opus: 'audio',
});

function parseQuery(query) {
  return String(query || '')
    .split('&')
    .reduce((result, pair) => {
      const separator = pair.indexOf('=');
      if (separator < 0) {
        return result;
      }
      const decode = value => {
        try {
          return decodeURIComponent(value.replace(/\+/g, ' '));
        } catch (_) {
          return value;
        }
      };
      result[decode(pair.slice(0, separator))] = decode(
        pair.slice(separator + 1),
      );
      return result;
    }, {});
}

function normalizeMediaFileName(value) {
  const name = String(value || '').trim();
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(name)
  ) {
    return '';
  }
  return name;
}

function getExtension(fileName) {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

function getMediaKind(fileName) {
  return SUPPORTED_EXTENSIONS[getExtension(fileName)] || 'file';
}

function parseMediaList(value) {
  return Array.from(
    new Set(
      String(value || '')
        .split(/\r?\n/)
        .map(normalizeMediaFileName)
        .filter(Boolean),
    ),
  );
}

function normalizeBaseUrl(value) {
  const raw = String(value || '').trim();
  const url = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  if (!/^https?:\/\/[^/]+/i.test(url)) {
    throw new Error('INVALID_BASE_URL');
  }
  return url.replace(/\/+$/, '');
}

function buildMediaUrl(baseUrl, fileName) {
  const normalized = normalizeMediaFileName(fileName);
  if (!normalized) {
    throw new Error('INVALID_FILE_NAME');
  }
  return `${normalizeBaseUrl(baseUrl)}/files/${encodeURIComponent(normalized)}`;
}

function safeLocalFileName(value) {
  const normalized = normalizeMediaFileName(value);
  if (!normalized) {
    throw new Error('INVALID_FILE_NAME');
  }
  return normalized.replace(/[^A-Za-z0-9._-]/g, '_');
}

module.exports = {
  buildMediaUrl,
  getExtension,
  getMediaKind,
  normalizeMediaFileName,
  normalizeBaseUrl,
  parseMediaList,
  parseQuery,
  safeLocalFileName,
};
