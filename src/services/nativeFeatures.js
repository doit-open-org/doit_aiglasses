import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import NativeLocalStorage from '../../specs/NativeLocalStorage';
import {parseJsonValue, parseNativeBleMessage} from '../utils/nativeBleEvent';

const NATIVE_FEATURE_EVENT = 'callJsNativeFeature';
const CONNECT_DEVICE_WIFI = 1510;
const SAVE_MEDIA_TO_GALLERY = 1511;
const DEVICE_WIFI_RESULT = 2510;
const SAVE_MEDIA_RESULT = 2511;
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

function subscribe(listener) {
  if (Platform.OS === 'ios' && NativeModules?.NativeEventSendModule) {
    NativeModules.NativeEventSendModule.myInit?.();
    const emitter = new NativeEventEmitter(NativeModules.NativeEventSendModule);
    return emitter.addListener(NATIVE_FEATURE_EVENT, listener);
  }
  return DeviceEventEmitter.addListener(NATIVE_FEATURE_EVENT, listener);
}

function requestNativeFeature(type, resultType, data, timeoutMs, errorPrefix) {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return Promise.reject(featureError(`${errorPrefix}_UNSUPPORTED_PLATFORM`));
  }
  if (!NativeLocalStorage?.sendDataByType) {
    return Promise.reject(featureError(`${errorPrefix}_BRIDGE_UNAVAILABLE`));
  }
  const requestId = nextRequestId(errorPrefix.toLowerCase());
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
      if (Number(message?.type) !== resultType) return;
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
    try {
      NativeLocalStorage.sendDataByType(
        JSON.stringify({type, data: {...data, requestId}}),
      );
    } catch (error) {
      fail(featureError(`${errorPrefix}_BRIDGE_FAILED`, error?.message));
    }
  });
}

function connectDeviceHotspot({
  ssid,
  password = '',
  security = 'wpa2',
  bssid = '',
}) {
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
    SAVE_MEDIA_RESULT,
    {localPath, mediaType, deleteSource: true},
    120000,
    'GALLERY',
  );
}

export {connectDeviceHotspot, saveMediaToGallery};
