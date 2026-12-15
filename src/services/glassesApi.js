import {Platform} from 'react-native';
import RNFS from 'react-native-fs';
import binaryToBase64 from 'react-native/Libraries/Utilities/binaryToBase64';
import {
  startNativeMediaDownload,
  stopNativeMediaDownload,
} from './nativeFeatures';
import {
  buildMediaUrl,
  normalizeBaseUrl,
  parseMediaList,
  safeLocalFileName,
} from '../utils/protocol';
import {createHotspotActivity} from './hotspotActivity';

const DEVICE_HOST = '192.168.169.1';
const DEFAULT_BASE_URL = `http://${DEVICE_HOST}`;
const REQUEST_TIMEOUT_MS = 6000;
const DOWNLOAD_CHUNK_SIZE = 512 * 1024;
const DOWNLOAD_CHUNK_TIMEOUT_MS = 30000;
const MAX_NON_RANGE_DOWNLOAD_SIZE = 16 * 1024 * 1024;
const DOWNLOAD_DIRECTORY = `${RNFS.DocumentDirectoryPath}/AiGlasses`;
let nextDownloadJobId = 1;
const activeDownloads = new Map();

function createApiError(code, details) {
  const error = new Error(code);
  error.code = code;
  error.details = details;
  return error;
}

async function fetchText(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {Accept: 'text/plain, application/json'},
    });
    if (!response.ok) {
      throw createApiError('HTTP_ERROR', response.status);
    }
    return await response.text();
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw createApiError('TIMEOUT');
    }
    if (error?.code) {
      throw error;
    }
    throw createApiError('NETWORK_ERROR', error?.message);
  } finally {
    clearTimeout(timeout);
  }
}

function parseProductInfo(value) {
  const text = String(value || '').trim();
  if (!text) {
    return '';
  }
  try {
    const data = JSON.parse(text);
    return String(
      data.productName ||
        data.product_name ||
        data.deviceName ||
        data.device_name ||
        data.model ||
        '',
    );
  } catch (_) {
    return text.slice(0, 80);
  }
}

async function getDeviceSnapshot(baseUrl = DEFAULT_BASE_URL) {
  const root = normalizeBaseUrl(baseUrl);
  const productInfoText = await fetchText(`${root}/app/getproductinfo`);
  const mediaConfigText = await fetchText(`${root}/files/media.config`);
  return {
    productName: parseProductInfo(productInfoText),
    files: parseMediaList(mediaConfigText),
  };
}

async function getMediaFiles(baseUrl = DEFAULT_BASE_URL) {
  const root = normalizeBaseUrl(baseUrl);
  return parseMediaList(await fetchText(`${root}/files/media.config`));
}

async function getUniqueDestination(fileName) {
  await RNFS.mkdir(DOWNLOAD_DIRECTORY);
  const safeName = safeLocalFileName(fileName);
  const dot = safeName.lastIndexOf('.');
  const base = dot > 0 ? safeName.slice(0, dot) : safeName;
  const extension = dot > 0 ? safeName.slice(dot) : '';
  let destination = `${DOWNLOAD_DIRECTORY}/${safeName}`;
  let suffix = 1;
  while (await RNFS.exists(destination)) {
    destination = `${DOWNLOAD_DIRECTORY}/${base}-${suffix}${extension}`;
    suffix += 1;
  }
  return destination;
}

async function startJsMediaDownload(
  fileName,
  onProgress,
  baseUrl = DEFAULT_BASE_URL,
) {
  let destination;
  try {
    destination = await getUniqueDestination(fileName);
  } catch (error) {
    throw createApiError('STORAGE_ERROR', error?.message);
  }

  const temporaryPath = `${destination}.part`;
  try {
    if (await RNFS.exists(temporaryPath)) {
      await RNFS.unlink(temporaryPath);
    }
  } catch (error) {
    throw createApiError('STORAGE_ERROR', error?.message);
  }

  let expectedSize = -1;
  const jobId = nextDownloadJobId++;
  const job = {cancelled: false, controller: null};
  activeDownloads.set(jobId, job);
  const sourceUrl = buildMediaUrl(baseUrl, fileName);

  const fetchChunk = async (start, end) => {
    if (job.cancelled) throw createApiError('CANCELLED');
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;
      let earlyError = null;
      let responseTotal = -1;
      const finish = callback => value => {
        if (settled) return;
        settled = true;
        if (job.controller === xhr) job.controller = null;
        callback(value);
      };
      const succeed = finish(resolve);
      const fail = finish(reject);
      job.controller = xhr;
      xhr.open('GET', sourceUrl, true);
      xhr.responseType = 'arraybuffer';
      xhr.timeout = DOWNLOAD_CHUNK_TIMEOUT_MS;
      xhr.setRequestHeader('Range', `bytes=${start}-${end}`);
      xhr.onreadystatechange = () => {
        if (xhr.readyState !== xhr.HEADERS_RECEIVED) return;
        const contentRange = xhr.getResponseHeader('content-range') || '';
        const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(contentRange);
        responseTotal = match
          ? Number(match[1])
          : Number(xhr.getResponseHeader('content-length') || -1);
        if (
          xhr.status === 200 &&
          responseTotal > MAX_NON_RANGE_DOWNLOAD_SIZE
        ) {
          earlyError = createApiError('RANGE_UNSUPPORTED', responseTotal);
          xhr.abort();
        }
      };
      xhr.onprogress = event => {
        const total = responseTotal > 0 ? responseTotal : Number(event.total);
        if (total <= 0) return;
        const loaded = xhr.status === 206 ? start + event.loaded : event.loaded;
        onProgress?.(
          Math.max(1, Math.min(99, Math.round((loaded / total) * 100))),
          loaded,
          total,
        );
      };
      xhr.onload = () => {
        const buffer = xhr.response;
        succeed({
          response: {
            status: xhr.status,
            headers: {get: name => xhr.getResponseHeader(name)},
          },
          read: async () => buffer,
          cancel: () => undefined,
        });
      };
      xhr.onerror = () => fail(createApiError('NETWORK_ERROR'));
      xhr.ontimeout = () => fail(createApiError('TIMEOUT'));
      xhr.onabort = () =>
        fail(
          earlyError ||
            createApiError(job.cancelled ? 'CANCELLED' : 'NETWORK_ERROR'),
        );
      try {
        xhr.send();
      } catch (error) {
        fail(createApiError('NETWORK_ERROR', error?.message));
      }
    });
  };

  const promise = (async () => {
    let bytesWritten = 0;
    let pendingChunk = await fetchChunk(0, DOWNLOAD_CHUNK_SIZE - 1);
    let response = pendingChunk.response;
    if (response.status !== 200 && response.status !== 206) {
      pendingChunk.cancel();
      throw createApiError('HTTP_ERROR', response.status);
    }

    const contentRange = response.headers.get('content-range') || '';
    const rangeMatch = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(contentRange);
    const supportsRange = response.status === 206 && Boolean(rangeMatch);
    expectedSize = supportsRange
      ? Number(rangeMatch[1])
      : Number(response.headers.get('content-length') || -1);

    if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) {
      pendingChunk.cancel();
      throw createApiError('SIZE_UNKNOWN');
    }
    if (!supportsRange && expectedSize > MAX_NON_RANGE_DOWNLOAD_SIZE) {
      pendingChunk.cancel();
      throw createApiError('RANGE_UNSUPPORTED', expectedSize);
    }

    const fsInfo = await RNFS.getFSInfo();
    if (Number(fsInfo?.freeSpace || 0) < expectedSize + DOWNLOAD_CHUNK_SIZE) {
      pendingChunk.cancel();
      throw createApiError('NO_SPACE', expectedSize);
    }

    while (true) {
      if (job.cancelled) throw createApiError('CANCELLED');
      const chunk = await pendingChunk.read();
      if (chunk.byteLength === 0 && bytesWritten < expectedSize) {
        throw createApiError('SIZE_MISMATCH');
      }
      const encoded = binaryToBase64(chunk);
      if (bytesWritten === 0) {
        await RNFS.writeFile(temporaryPath, encoded, 'base64');
      } else {
        await RNFS.appendFile(temporaryPath, encoded, 'base64');
      }
      bytesWritten += chunk.byteLength;
      onProgress?.(
        Math.min(100, Math.round((bytesWritten / expectedSize) * 100)),
        bytesWritten,
        expectedSize,
      );
      if (bytesWritten >= expectedSize) break;
      if (!supportsRange) throw createApiError('SIZE_MISMATCH');
      pendingChunk = await fetchChunk(
        bytesWritten,
        Math.min(bytesWritten + DOWNLOAD_CHUNK_SIZE - 1, expectedSize - 1),
      );
      response = pendingChunk.response;
      if (response.status !== 206) {
        pendingChunk.cancel();
        throw createApiError('RANGE_UNSUPPORTED', expectedSize);
      }
    }

    const stat = await RNFS.stat(temporaryPath);
    const actualSize = Number(stat.size || 0);
    if (actualSize !== expectedSize || bytesWritten !== expectedSize) {
      throw createApiError('SIZE_MISMATCH');
    }
    await RNFS.moveFile(temporaryPath, destination);
    onProgress?.(100, actualSize, actualSize);
    return {path: destination, size: actualSize};
  })()
    .catch(async error => {
      try {
        if (await RNFS.exists(temporaryPath)) {
          await RNFS.unlink(temporaryPath);
        }
      } catch (_) {
        // Preserve the original download error when cleanup also fails.
      }
      const message = String(error?.message || '');
      if (/cancel|abort/i.test(message)) {
        throw createApiError('CANCELLED');
      }
      if (error?.code) {
        throw error;
      }
      throw createApiError('NETWORK_ERROR', message);
    })
    .finally(() => {
      activeDownloads.delete(jobId);
    });

  return {jobId, promise};
}

function stopJsMediaDownload(jobId) {
  const job = activeDownloads.get(jobId);
  if (!job) return;
  job.cancelled = true;
  job.controller?.abort();
}

function startMediaDownload(fileName, onProgress, baseUrl = DEFAULT_BASE_URL) {
  if (Platform.OS === 'android' || Platform.OS === 'ios') {
    return startNativeMediaDownload(fileName, onProgress, baseUrl);
  }
  return startJsMediaDownload(fileName, onProgress, baseUrl);
}

function stopMediaDownload(jobId) {
  if (typeof jobId === 'string') {
    stopNativeMediaDownload(jobId);
    return;
  }
  stopJsMediaDownload(jobId);
}

function createHotspotMediaClient(ble) {
  let activity;
  function getActivity() {
    if (!activity) activity = createHotspotActivity({
      write: value => ble.setHotspotActivity(value),
      onError: error => console.warn('[AiGlassesPanel] hotspot activity update failed', error),
    });
    return activity;
  }
  return {
    getDeviceSnapshot: baseUrl => getActivity().run(() => getDeviceSnapshot(baseUrl)),
    getMediaFiles: baseUrl => getActivity().run(() => getMediaFiles(baseUrl)),
    async startMediaDownload(fileName, onProgress, baseUrl) {
      const release = await getActivity().begin();
      try {
        const task = await startMediaDownload(fileName, onProgress, baseUrl);
        return {...task, promise: task.promise.finally(release)};
      } catch (error) {
        await release();
        throw error;
      }
    },
    dispose() {
      const previous = activity;
      activity = null;
      return previous ? previous.dispose() : Promise.resolve();
    },
  };
}

export {
  DEVICE_HOST,
  DEFAULT_BASE_URL,
  DOWNLOAD_DIRECTORY,
  getDeviceSnapshot,
  getMediaFiles,
  startMediaDownload,
  stopMediaDownload,
  createHotspotMediaClient,
};
