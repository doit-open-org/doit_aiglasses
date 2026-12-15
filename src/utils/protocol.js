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

function getMediaTimestampKey(fileName) {
  const matches = String(fileName || '').match(/(?:19|20)\d{12}/g) || [];
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const value = matches[index];
    const month = Number(value.slice(4, 6));
    const day = Number(value.slice(6, 8));
    const hour = Number(value.slice(8, 10));
    const minute = Number(value.slice(10, 12));
    const second = Number(value.slice(12, 14));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour <= 23 &&
      minute <= 59 &&
      second <= 59
    ) {
      return value;
    }
  }
  return '';
}

function sortMediaFiles(files) {
  return [...files].sort((left, right) => {
    const leftTime = getMediaTimestampKey(left);
    const rightTime = getMediaTimestampKey(right);
    if (leftTime && rightTime && leftTime !== rightTime) {
      return rightTime.localeCompare(leftTime);
    }
    if (leftTime) return -1;
    if (rightTime) return 1;
    return right.localeCompare(left, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });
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

function formatFileSize(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 0) return '--';
  if (size < 1024) return `${Math.floor(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

module.exports = {
  formatFileSize,
  buildMediaUrl,
  getExtension,
  getMediaKind,
  getMediaTimestampKey,
  normalizeMediaFileName,
  normalizeBaseUrl,
  parseMediaList,
  parseQuery,
  safeLocalFileName,
  sortMediaFiles,
};
