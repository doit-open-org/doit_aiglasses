import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import NativeLocalStorage from '../../specs/NativeLocalStorage';
import {parseJsonValue, parseNativeBleMessage} from '../utils/nativeBleEvent';
import {buildMediaUrl, safeLocalFileName} from '../utils/protocol';

const NATIVE_FEATURE_EVENT = 'callJsNativeFeature';
const CONNECT_DEVICE_WIFI = 1510;
const SAVE_MEDIA_TO_GALLERY = 1511;
const DOWNLOAD_MEDIA = 1515;
const DEVICE_WIFI_RESULT = 2510;
const SAVE_MEDIA_RESULT = 2511;
const DOWNLOAD_MEDIA_RESULT = 2513;
const DOWNLOAD_INACTIVITY_TIMEOUT_MS = 60000;
let requestSequence = 0;

function featureError(code, details) {
  const error = new Error(code);
  error.code = code;
  error.details = details;
  return error;
}

function nextRequestId(prefix) {
  requestSequence = (requestSequence + 1) % 1000000;
  return `${prefix}-${Date.now()}-${requestSequence}`;
}

function sendBridgeRequest(payload, onFailure, onSuccess) {
  try {
    Promise.resolve(
      NativeLocalStorage.sendDataByType(JSON.stringify(payload)),
    ).then(
      raw => {
        const result = parseJsonValue(raw);
        if (result && String(result.ret) === '0') {
          onFailure(featureError('DOWNLOAD_BRIDGE_REJECTED', result));
        } else {
          onSuccess?.(result);
        }
      },
      error =>
        onFailure(
          featureError('DOWNLOAD_BRIDGE_FAILED', {
            code: error?.code,
            message: error?.message,
          }),
        ),
    );
  } catch (error) {
    onFailure(
      featureError('DOWNLOAD_BRIDGE_FAILED', {
        code: error?.code,
        message: error?.message,
      }),
    );
  }
}

function subscribe(listener) {
  if (Platform.OS === 'ios' && NativeModules?.NativeEventSendModule) {
    NativeModules.NativeEventSendModule.myInit?.();
    const emitter = new NativeEventEmitter(NativeModules.NativeEventSendModule);
    return emitter.addListener(NATIVE_FEATURE_EVENT, listener);
  }
  return DeviceEventEmitter.addListener(NATIVE_FEATURE_EVENT, listener);
}

function requestNativeFeature(type, resultTypes, data, timeoutMs, errorPrefix) {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return Promise.reject(featureError(`${errorPrefix}_UNSUPPORTED_PLATFORM`));
  }
  if (!NativeLocalStorage?.sendDataByType) {
    return Promise.reject(featureError(`${errorPrefix}_BRIDGE_UNAVAILABLE`));
  }
  const requestId = nextRequestId(errorPrefix.toLowerCase());
  const acceptedResultTypes = new Set(
    (Array.isArray(resultTypes) ? resultTypes : [resultTypes]).map(Number),
  );
  return new Promise((resolve, reject) => {
    let settled = false;
    let subscription;
    const finish = callback => value => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      subscription?.remove();
      callback(value);
    };
    const succeed = finish(resolve);
    const fail = finish(reject);
    subscription = subscribe(raw => {
      const message = parseNativeBleMessage(raw);
      if (!acceptedResultTypes.has(Number(message?.type))) return;
      const result = parseJsonValue(message?.data) || {};
      if (String(result.requestId || '') !== requestId) return;
      if (result.success === true) {
        succeed(result);
      } else {
        fail(
          featureError(
            `${errorPrefix}_${result.errorCode || 'FAILED'}`,
            result,
          ),
        );
      }
    });
    const timeout = setTimeout(
      () => fail(featureError(`${errorPrefix}_TIMEOUT`)),
      timeoutMs,
    );
    sendBridgeRequest({type, data: {...data, requestId}}, error =>
      fail(featureError(`${errorPrefix}_BRIDGE_FAILED`, error.details)),
    );
  });
}

function connectDeviceHotspot({
  ssid,
  password = '',
  security = 'wpa2',
  bssid = '',
}) {
  if (Platform.OS === 'ios') {
    if (!NativeLocalStorage?.sendDataByType) {
      return Promise.reject(featureError('DEVICE_WIFI_BRIDGE_UNAVAILABLE'));
    }
    // iOS 1510 only opens Settings and resolves its Promise; it emits no 2510.
    // This acknowledges the settings request, not a successful Wi-Fi connection.
    // The page verifies the glasses HTTP API after returning to the foreground.
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(featureError('DEVICE_WIFI_TIMEOUT')),
        45000,
      );
      sendBridgeRequest(
        {
          type: CONNECT_DEVICE_WIFI,
          data: {
            ssid,
            password,
            security,
            bssid,
            requestId: nextRequestId('device_wifi'),
          },
        },
        error => {
          clearTimeout(timeout);
          reject(featureError('DEVICE_WIFI_BRIDGE_FAILED', error.details));
        },
        () => {
          clearTimeout(timeout);
          resolve({settingsOpened: true});
        },
      );
    });
  }
  return requestNativeFeature(
    CONNECT_DEVICE_WIFI,
    DEVICE_WIFI_RESULT,
    {ssid, password, security, bssid},
    45000,
    'DEVICE_WIFI',
  );
}

function saveMediaToGallery(localPath, mediaType) {
  return requestNativeFeature(
    SAVE_MEDIA_TO_GALLERY,
    [SAVE_MEDIA_RESULT, SAVE_MEDIA_TO_GALLERY],
    {localPath, mediaType, deleteSource: true},
    120000,
    'GALLERY',
  );
}

function startNativeMediaDownload(fileName, onProgress, baseUrl) {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    throw featureError('DOWNLOAD_UNSUPPORTED_PLATFORM');
  }
  if (!NativeLocalStorage?.sendDataByType) {
    throw featureError('DOWNLOAD_BRIDGE_UNAVAILABLE');
  }

  const safeName = safeLocalFileName(fileName);
  const requestId = nextRequestId('media-download');
  const url = buildMediaUrl(baseUrl, fileName);
  const promise = new Promise((resolve, reject) => {
    let settled = false;
    let timeout;
    let subscription;

    const sendCancel = () => {
      sendBridgeRequest(
        {type: DOWNLOAD_MEDIA, data: {action: 'cancel', requestId}},
        () => {},
      );
    };
    const armTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        sendCancel();
        fail(featureError('TIMEOUT'));
      }, DOWNLOAD_INACTIVITY_TIMEOUT_MS);
    };
    const finish = callback => value => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      subscription?.remove();
      callback(value);
    };
    const succeed = finish(resolve);
    const fail = finish(reject);

    subscription = subscribe(raw => {
      const message = parseNativeBleMessage(raw);
      if (Number(message?.type) !== DOWNLOAD_MEDIA_RESULT) return;
      const result = parseJsonValue(message?.data) || {};
      if (String(result.requestId || '') !== requestId) return;

      const state = String(result.state || '');
      if (state === 'started') {
        armTimeout();
      } else if (state === 'progress') {
        armTimeout();
        onProgress?.(
          Number(result.progress || 0),
          Number(result.bytesWritten || 0),
          Number(result.totalBytes || 0),
        );
      } else if (state === 'completed') {
        if (typeof result.localPath !== 'string' || !result.localPath) {
          fail(featureError('DOCUMENT_INVALID_LOCAL_PATH', result));
          return;
        }
        succeed({
          path: result.localPath,
          size: Number(result.bytesWritten || 0),
        });
      } else if (state === 'cancelled') {
        fail(featureError('CANCELLED', result));
      } else if (state === 'error') {
        fail(featureError(result.code || 'DOWNLOAD_FAILED', result));
      }
    });

    armTimeout();
    sendBridgeRequest(
      {
        type: DOWNLOAD_MEDIA,
        data: {action: 'start', requestId, url, fileName: safeName},
      },
      fail,
    );
  });

  return {jobId: requestId, promise};
}

function stopNativeMediaDownload(requestId) {
  if ((Platform.OS !== 'android' && Platform.OS !== 'ios') || !requestId) return;
  sendBridgeRequest(
    {type: DOWNLOAD_MEDIA, data: {action: 'cancel', requestId}},
    () => {},
  );
}

export {
  connectDeviceHotspot,
  saveMediaToGallery,
  startNativeMediaDownload,
  stopNativeMediaDownload,
};
