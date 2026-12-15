import * as DocumentPicker from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import {getExtension} from '../utils/protocol';
import {OPUS_PACKET_BYTES, createFixedOpusMuxer} from '../utils/opusOgg';
import {decodeBase64, encodeBase64} from '../utils/audioBase64';

const MAX_AUDIO_SOURCE_BYTES = 16 * 1024 * 1024;

function exportError(code, details) {
  const error = new Error(code);
  error.code = code;
  error.details = details;
  return error;
}

function normalizeLocalPath(value) {
  if (typeof value !== 'string' || !value) {
    throw exportError('DOCUMENT_INVALID_LOCAL_PATH');
  }
  let path = value;
  if (path.startsWith('file://')) {
    try {
      path = decodeURIComponent(path.slice(7));
    } catch (error) {
      throw exportError('DOCUMENT_INVALID_LOCAL_PATH', error?.message);
    }
  }
  if (!path.startsWith('/') || /[\x00]/.test(path)) {
    throw exportError('DOCUMENT_INVALID_LOCAL_PATH');
  }
  return path;
}

function toFileUri(localPath) {
  return `file://${normalizeLocalPath(localPath)
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}

function fileNameFor(file, path) {
  const name = file?.fileName || path.slice(path.lastIndexOf('/') + 1);
  if (
    typeof name !== 'string' ||
    !name ||
    name === '.' ||
    name.includes('..') ||
    /[/\\\x00-\x1f\x7f]/.test(name)
  ) {
    throw exportError('DOCUMENT_INVALID_ARGUMENT', 'Invalid file name');
  }
  return name;
}

function createReader(path, size) {
  let cachedBytes;
  return async (length, position) => {
    try {
      if (!cachedBytes) {
        cachedBytes = decodeBase64(await RNFS.readFile(path, 'base64'));
        if (cachedBytes.length !== size) {
          throw exportError('DOCUMENT_OPUS_TRUNCATED', {
            expected: size,
            actual: cachedBytes.length,
          });
        }
      }
      const bytes = cachedBytes.subarray(position, position + length);
      if (bytes.length !== length) {
        throw exportError('DOCUMENT_OPUS_TRUNCATED', {
          position,
          expected: length,
          actual: bytes.length,
        });
      }
      return bytes;
    } catch (error) {
      if (String(error?.code || '').startsWith('DOCUMENT_')) throw error;
      throw exportError('DOCUMENT_SOURCE_UNREADABLE', {
        stage: 'readFile',
        message: error?.message,
        code: error?.code,
      });
    }
  };
}

async function prepareOpusFile(file, {shouldCancel = () => false} = {}) {
  const sourcePath = normalizeLocalPath(file?.path || file?.localPath);
  const fileName = fileNameFor(file, sourcePath);
  let stat;
  try {
    stat = await RNFS.stat(sourcePath);
  } catch (error) {
    throw exportError('DOCUMENT_SOURCE_UNREADABLE', {
      stage: 'stat',
      message: error?.message,
      code: error?.code,
    });
  }
  const size = Number(stat.size);
  if (!stat.isFile() || !Number.isSafeInteger(size) || size < 1) {
    throw exportError('DOCUMENT_OPUS_INVALID');
  }
  if (shouldCancel()) throw exportError('CANCELLED');
  if (size > MAX_AUDIO_SOURCE_BYTES) {
    throw exportError('DOCUMENT_AUDIO_TOO_LARGE', {
      size,
      maxBytes: MAX_AUDIO_SOURCE_BYTES,
    });
  }

  const readBytes = createReader(sourcePath, size);
  const signature = await readBytes(Math.min(4, size), 0);
  if (
    signature.length === 4 &&
    signature[0] === 79 &&
    signature[1] === 103 &&
    signature[2] === 103 &&
    signature[3] === 83
  ) {
    return {...file, fileName, path: sourcePath, temporaryPath: ''};
  }
  if (size % OPUS_PACKET_BYTES !== 0) {
    throw exportError('DOCUMENT_OPUS_PACKET_SIZE_MISMATCH', {size});
  }

  const directory = `${RNFS.CachesDirectoryPath}/OpusExports/${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}`;
  const exportPath = `${directory}/${fileName}`;
  try {
    const muxer = createFixedOpusMuxer();
    await RNFS.mkdir(directory);
    await RNFS.writeFile(exportPath, encodeBase64(muxer.headers), 'base64');
    const readLength = OPUS_PACKET_BYTES * 1024;
    for (let position = 0; position < size; ) {
      if (shouldCancel()) throw exportError('CANCELLED');
      const length = Math.min(readLength, size - position);
      const bytes = await readBytes(length, position);
      position += length;
      const pages = muxer.muxChunk(bytes, position === size);
      await RNFS.appendFile(exportPath, encodeBase64(pages), 'base64');
    }
    return {
      ...file,
      fileName,
      path: exportPath,
      temporaryPath: exportPath,
      temporaryDirectory: directory,
      durationSeconds: muxer.durationSeconds,
    };
  } catch (error) {
    await RNFS.unlink(directory).catch(() => {});
    const code = String(error?.code || error?.message || '');
    if (code === 'CANCELLED' || code.startsWith('DOCUMENT_')) {
      throw exportError(code.split(':')[0], {
        stage: 'prepare',
        message: error?.message,
        details: error?.details,
      });
    }
    throw exportError('DOCUMENT_PREPARE_FAILED', {
      stage: 'prepare',
      message: error?.message,
      code: error?.code,
    });
  }
}

async function removeLocalFiles(files) {
  await Promise.all(
    files.map(async file => {
      try {
        const path = normalizeLocalPath(file?.path);
        if (await RNFS.exists(path)) await RNFS.unlink(path);
      } catch (_) {
        // Cleanup must not turn a successful save into a failure.
      }
    }),
  );
}

async function saveAudioDocuments(
  files,
  {shouldCancel = () => false, onBeforeSave = () => {}} = {},
) {
  if (!Array.isArray(files) || files.length === 0) {
    throw exportError('DOCUMENT_INVALID_ARGUMENT');
  }
  if (typeof DocumentPicker.saveDocuments !== 'function') {
    throw exportError(
      'DOCUMENT_EXPORT_UNAVAILABLE',
      '@react-native-documents/picker.saveDocuments is missing',
    );
  }

  const prepared = [];
  let saved = false;
  try {
    for (const file of files) {
      if (shouldCancel()) throw exportError('CANCELLED');
      const path = normalizeLocalPath(file?.path || file?.localPath);
      const fileName = fileNameFor(file, path);
      prepared.push(
        getExtension(fileName) === 'opus'
          ? await prepareOpusFile({...file, path, fileName}, {shouldCancel})
          : {...file, path, fileName, temporaryPath: ''},
      );
    }
    if (shouldCancel()) throw exportError('CANCELLED');
    await onBeforeSave();
    if (shouldCancel()) throw exportError('CANCELLED');

    const results = await DocumentPicker.saveDocuments({
      sourceUris: prepared.map(file => toFileUri(file.path)),
      copy: true,
    });
    if (
      !Array.isArray(results) ||
      results.length !== prepared.length ||
      results.some(item => !item || item.error || !item.uri)
    ) {
      throw exportError('DOCUMENT_SAVE_FAILED', {stage: 'save', results});
    }
    saved = true;
    return results;
  } catch (error) {
    if (
      DocumentPicker.isErrorWithCode?.(error) &&
      error.code === DocumentPicker.errorCodes?.OPERATION_CANCELED
    ) {
      throw exportError('CANCELLED');
    }
    if (
      String(error?.code || '').startsWith('DOCUMENT_') ||
      error?.code === 'CANCELLED'
    ) {
      throw error;
    }
    throw exportError('DOCUMENT_SAVE_FAILED', {
      stage: 'picker',
      message: error?.message,
      code: error?.code,
    });
  } finally {
    if (saved) {
      await removeLocalFiles(
        files.map(file => ({path: file.path || file.localPath})),
      );
    }
    await removeLocalFiles(
      prepared
        .filter(file => file.temporaryPath)
        .map(file => ({path: file.temporaryDirectory || file.temporaryPath})),
    );
  }
}

export {
  MAX_AUDIO_SOURCE_BYTES,
  prepareOpusFile,
  removeLocalFiles,
  saveAudioDocuments,
};
