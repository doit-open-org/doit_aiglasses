import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import NativeLocalStorage from '../../specs/NativeLocalStorage';
import {parseJsonValue, parseNativeBleMessage} from '../utils/nativeBleEvent';
import {
  COMMAND,
  DP_TYPE,
  MESSAGE_TYPE,
  RESULT,
  bytesToHex,
  bytesToUtf8,
  createControlReassembler,
  encodeDpUnit,
  encodeRequest,
  encodeTlv,
  firstTlv,
  fragmentControlPacket,
  hexToBytes,
  parseDpUnits,
  parseLogicalPacket,
  parseTlvs,
  parseV3Advertisement,
  resolveV3GattProfile,
  shortUuid,
  splitResultBody,
} from '../utils/v3Protocol';

const NATIVE_EVENT = 'callJsRnBle';
const PREFERRED_MTU = 247;
const DEFAULT_MTU = 23;
const CONNECT_TIMEOUT_MS = 12000;
const SCAN_TIMEOUT_MS = 7000;
const REQUEST_TIMEOUT_MS = 2200;
const MAX_REQUEST_ATTEMPTS = 3;
const MAX_RECONNECT_ATTEMPTS = 3;
const SERVICE_DISCOVERY_TIMEOUT_MS = 6500;

function wait(delayMs) {
  return new Promise(resolve => setTimeout(resolve, delayMs));
}

// USER_TAG is an opaque 8-byte binding identifier, not an authentication key.
function createUserTag() {
  const bytes = new Uint8Array(8);
  const timestamp = Date.now();
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] =
      (Math.floor(Math.random() * 256) ^
        ((timestamp >> (index % 29)) & 0xff)) &
      0xff;
  }
  return bytes;
}

function normalizeMac(value) {
  return String(value || '')
    .replace(/[^0-9a-f]/gi, '')
    .toUpperCase();
}

function sameMac(left, right) {
  return normalizeMac(left) === normalizeMac(right);
}

function protocolError(code, details) {
  const error = new Error(code);
  error.code = code;
  error.details = details;
  return error;
}

function readUint16(value) {
  return value && value.length >= 2 ? (value[0] << 8) | value[1] : 0;
}

function createV3BleSession({
  mac,
  connected = false,
  broadcastData = '',
}) {
  let isConnected = Boolean(connected);
  let isAuthenticated = false;
  let negotiatedMtu = DEFAULT_MTU;
  let subscription = null;
  let iosEmitter = null;
  let stopped = false;
  let waiters = [];
  let requestSequence = 0;
  let packetId = 0;
  let ensureConnectionPromise = null;
  let ensureAuthenticationPromise = null;
  let nativeConnectInProgress = false;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let lastDeviceInfo = null;
  let lastCapability = null;
  let currentStage = 'idle';
  let gattProfile = resolveV3GattProfile([]);
  const reassembler = createControlReassembler();
  const stateListeners = new Set();
  const connectionListeners = new Set();
  let advertisement = null;
  try {
    advertisement = parseV3Advertisement(broadcastData);
  } catch (_) {
    // DEVICE_INFO remains the authoritative identity check.
  }

  function publishState(stage, details = {}) {
    if (stage !== 'error') currentStage = stage;
    const state = {
      stage,
      connected: isConnected,
      authenticated: isAuthenticated,
      ...details,
    };
    stateListeners.forEach(listener => listener(state));
  }

  function sendNative(type, data) {
    if (stopped) throw protocolError('SESSION_STOPPED');
    if (!NativeLocalStorage?.sendThirdBleData) {
      throw protocolError('BLE_BRIDGE_UNAVAILABLE');
    }
    NativeLocalStorage.sendThirdBleData(JSON.stringify({type, data}));
  }

  function waitFor(predicate, timeoutMs, timeoutCode) {
    return new Promise((resolve, reject) => {
      const waiter = {predicate, resolve, reject};
      waiter.timer = setTimeout(() => {
        waiters = waiters.filter(item => item !== waiter);
        reject(protocolError(timeoutCode || 'BLE_TIMEOUT'));
      }, timeoutMs);
      waiters.push(waiter);
    });
  }

  function settleWaiters(event) {
    waiters = waiters.filter(waiter => {
      if (!waiter.predicate(event)) return true;
      clearTimeout(waiter.timer);
      waiter.resolve(event);
      return false;
    });
  }

  function rejectWaiters(error) {
    const pending = waiters;
    waiters = [];
    pending.forEach(waiter => {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    });
  }

  function scheduleReconnect() {
    if (
      stopped ||
      reconnectTimer ||
      reconnectAttempts >= MAX_RECONNECT_ATTEMPTS
    ) {
      return;
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void ensureAuthenticated()
        .then(() => {
          reconnectAttempts = 0;
        })
        .catch(error => {
          reconnectAttempts += 1;
          publishState('error', {error, failedStage: currentStage});
          scheduleReconnect();
        });
    }, reconnectAttempts === 0 ? 500 : 1500);
  }

  function setConnection(next) {
    const value = Boolean(next);
    if (isConnected === value) return;
    isConnected = value;
    if (!value) {
      isAuthenticated = false;
      negotiatedMtu = DEFAULT_MTU;
      reassembler.reset();
      gattProfile = resolveV3GattProfile([]);
      rejectWaiters(protocolError('BLE_DISCONNECTED'));
      publishState('disconnected');
      scheduleReconnect();
    } else {
      reconnectAttempts = 0;
      publishState('connected');
      scheduleReconnect();
    }
    connectionListeners.forEach(listener => listener(value));
  }

  function handleLogicalPacket(bytes) {
    let packet;
    try {
      packet = parseLogicalPacket(bytes);
    } catch (_) {
      return;
    }
    if (packet.version !== 3) {
      settleWaiters({kind: 'protocol-version-error', packet});
      return;
    }
    const event = {kind: 'protocol', packet};
    settleWaiters(event);
    if (
      packet.type === MESSAGE_TYPE.NTF &&
      packet.command === COMMAND.DP_REPORT
    ) {
      try {
        settleWaiters({kind: 'dp-report', units: parseDpUnits(packet.body)});
      } catch (_) {
        // Ignore malformed unsolicited reports; explicit requests can retry.
      }
    }
  }

  function handleNativeEvent(raw) {
    const message = parseNativeBleMessage(raw);
    const data = parseJsonValue(message?.data) || {};
    if (!message || (data.mac && mac && !sameMac(data.mac, mac))) return;
    const type = Number(message.type);
    const nativeEvent = {kind: 'native', type, data};

    if (type === 2007 || type === 2010) {
      const status = Number(data.connectStatus);
      if (status === 3) {
        nativeConnectInProgress = true;
      } else if (status === 1) {
        nativeConnectInProgress = false;
        setConnection(true);
      } else if (!nativeConnectInProgress) {
        setConnection(false);
      }
    } else if (type === 2012) {
      setConnection(false);
    } else if ([2008, 2009, 2200, 2205].includes(type)) {
      if (!isConnected) setConnection(true);
    }

    if (type === 2008 || type === 2009) {
      const discovered = resolveV3GattProfile(data.services);
      if (discovered.ready || discovered.observedServices.length > 0) {
        gattProfile = discovered;
      }
    }

    if (type === 2205 && Number(data.mtu) >= DEFAULT_MTU) {
      negotiatedMtu = Number(data.mtu);
    }

    if (
      type === 2200 &&
      shortUuid(data.serviceUuid) === 'ff00' &&
      shortUuid(data.chacUuid) === 'ff02'
    ) {
      try {
        const logical = reassembler.push(hexToBytes(data.pkg));
        if (logical) handleLogicalPacket(logical);
      } catch (_) {
        reassembler.reset();
      }
    }
    settleWaiters(nativeEvent);
  }

  function start() {
    if (subscription) return;
    stopped = false;
    const iosModule = NativeModules?.NativeEventSendModule;
    if (Platform.OS === 'ios' && iosModule) {
      iosModule.myInit?.();
      iosEmitter = new NativeEventEmitter(iosModule);
      subscription = iosEmitter.addListener(NATIVE_EVENT, handleNativeEvent);
    } else {
      subscription = DeviceEventEmitter.addListener(
        NATIVE_EVENT,
        handleNativeEvent,
      );
    }
  }

  function stop() {
    stopped = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    subscription?.remove();
    subscription = null;
    iosEmitter = null;
    isAuthenticated = false;
    reassembler.reset();
    rejectWaiters(protocolError('SESSION_STOPPED'));
  }

  async function refreshConnectionState() {
    const reply = waitFor(
      event => event.kind === 'native' && event.type === 2010,
      1500,
      'BLE_STATE_TIMEOUT',
    );
    sendNative(1007, {mac});
    try {
      return await reply;
    } catch (_) {
      return null;
    }
  }

  async function scanForTarget() {
    if (Platform.OS !== 'android') return;
    publishState('scanning');
    const reply = waitFor(
      event =>
        event.kind === 'native' &&
        event.type === 2013 &&
        sameMac(event.data?.mac, mac),
      SCAN_TIMEOUT_MS + 500,
      'BLE_SCAN_TIMEOUT',
    );
    sendNative(1013, {enable: true, timeout: SCAN_TIMEOUT_MS});
    try {
      await reply;
    } finally {
      sendNative(1013, {enable: false, timeout: 0});
      await wait(200);
    }
  }

  async function connectDevice() {
    const reply = waitFor(
      event =>
        event.kind === 'native' &&
        ((event.type === 2007 && Number(event.data?.connectStatus) === 1) ||
          event.type === 2012 ||
          event.type === 2008),
      CONNECT_TIMEOUT_MS,
      'BLE_CONNECT_TIMEOUT',
    );
    nativeConnectInProgress = true;
    try {
      sendNative(1009, {mac, timeout: 10000});
      const event = await reply;
      if (event.type === 2012) {
        throw protocolError('BLE_CONNECT_FAILED');
      }
      setConnection(true);
      await wait(300);
    } finally {
      nativeConnectInProgress = false;
    }
  }

  async function ensureConnected() {
    if (!mac) throw protocolError('BLE_MAC_MISSING');
    if (ensureConnectionPromise) return ensureConnectionPromise;
    const operation = (async () => {
      start();
      publishState('connecting');
      if (!isConnected) await refreshConnectionState();
      if (!isConnected && Platform.OS === 'android') {
        await scanForTarget().catch(() => undefined);
      }
      if (!isConnected) await connectDevice();
      if (!isConnected) throw protocolError('BLE_CONNECT_FAILED');
      return true;
    })();
    ensureConnectionPromise = operation;
    try {
      return await operation;
    } finally {
      if (ensureConnectionPromise === operation) ensureConnectionPromise = null;
    }
  }

  async function requestServices() {
    if (gattProfile.ready) return gattProfile;
    const deadline = Date.now() + SERVICE_DISCOVERY_TIMEOUT_MS;
    let latest = gattProfile;
    while (Date.now() < deadline) {
      const reply = waitFor(
        event =>
          event.kind === 'native' &&
          (event.type === 2008 || event.type === 2009),
        1000,
        'BLE_SERVICES_TIMEOUT',
      );
      sendNative(1004, {mac});
      try {
        const event = await reply;
        latest = resolveV3GattProfile(event.data?.services);
        if (latest.ready) {
          gattProfile = latest;
          return gattProfile;
        }
        if (latest.observedServices.length > 0) {
          gattProfile = latest;
        }
      } catch (_) {
        if (gattProfile.ready) return gattProfile;
      }
      await wait(250);
    }
    throw protocolError('V3_SERVICE_MISSING', {
      missing: latest.missing,
      services: latest.observedServices,
      characteristics: latest.observedCharacteristics,
    });
  }

  function nextSequence() {
    requestSequence = (requestSequence % 0xff) + 1;
    return requestSequence;
  }

  function writeLogicalPacket(logical) {
    packetId = (packetId + 1) & 0x3f;
    const fragments = fragmentControlPacket(logical, negotiatedMtu, packetId);
    sendNative(1000, {
      mac,
      serviceUuid: gattProfile.serviceUuid,
      chacUuid: gattProfile.ctrlTxUuid,
      pkgs: fragments.map(bytesToHex),
      sn: `aig-v3-${Date.now()}-${requestSequence}`,
      mtu: negotiatedMtu,
      timeout: 1800,
      needFaq: false,
      fastMode: false,
    });
  }

  async function request(command, body, options = {}) {
    const sequence = options.sequence || nextSequence();
    const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;
    const attempts = options.attempts || MAX_REQUEST_ATTEMPTS;
    const logical = encodeRequest(command, sequence, body);
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const response = waitFor(
        event =>
          (event.kind === 'protocol' ||
            event.kind === 'protocol-version-error') &&
          event.packet.type === MESSAGE_TYPE.RSP &&
          event.packet.command === command &&
          event.packet.sequence === sequence,
        timeoutMs,
        'V3_RESPONSE_TIMEOUT',
      );
      try {
        writeLogicalPacket(logical);
      } catch (error) {
        response.catch(() => undefined);
        throw error;
      }
      try {
        const event = await response;
        if (event.kind === 'protocol-version-error') {
          throw protocolError('V3_VERSION_MISMATCH', event.packet.version);
        }
        return event.packet;
      } catch (error) {
        lastError = error;
        if (!isConnected) throw protocolError('BLE_DISCONNECTED');
        if (attempt + 1 < attempts) {
          sendNative(1003, {
            mac,
            serviceUuid: gattProfile.serviceUuid,
            notifyUuid: gattProfile.ctrlRxUuid,
            enable: true,
          });
          await wait(attempt === 0 ? 200 : 500);
        }
      }
    }
    throw lastError || protocolError('V3_RESPONSE_TIMEOUT');
  }

  function requireSuccess(packet) {
    const response = splitResultBody(packet.body);
    if (response.result !== RESULT.OK) {
      throw protocolError('V3_DEVICE_ERROR', {
        code: response.result,
        command: packet.command,
        response: bytesToHex(response.remaining),
      });
    }
    return response.remaining;
  }

  async function prepareTransport() {
    await ensureConnected();
    publishState('discovering');
    try {
      await requestServices();
    } catch (error) {
      if (Platform.OS === 'ios') {
        // Older iOS hosts may perform 1004 without forwarding 2009. The
        // CAPABILITY response below remains the end-to-end transport proof.
      } else {
        // A launch-time connected flag can be stale after process recreation.
        // Rebuild the native scan/GATT cache once before reporting a mismatch.
        setConnection(false);
        await ensureConnected();
        await requestServices();
      }
    }

    const mtuReply = waitFor(
      event => event.kind === 'native' && event.type === 2205,
      1600,
      'BLE_MTU_TIMEOUT',
    );
    sendNative(1006, {mac, size: PREFERRED_MTU});
    await mtuReply.catch(() => undefined);

    publishState('subscribing');
    sendNative(1003, {
      mac,
      serviceUuid: gattProfile.serviceUuid,
      notifyUuid: gattProfile.ctrlRxUuid,
      enable: true,
    });
    await wait(Platform.OS === 'ios' ? 700 : 250);

    publishState('negotiating');
    const packet = await request(
      COMMAND.CAPABILITY,
      encodeTlv(0x01, [0x03]),
    );
    const tlvs = parseTlvs(requireSuccess(packet));
    const protocolVersion = readUint16(firstTlv(tlvs, 0x01));
    if ((protocolVersion >> 8) !== 3) {
      throw protocolError('V3_VERSION_MISMATCH', protocolVersion);
    }
    lastCapability = {
      protocolVersion,
      capabilityBitmap: bytesToHex(firstTlv(tlvs, 0x02) || []),
      mtuMax: readUint16(firstTlv(tlvs, 0x03)),
      mtuCurrent: readUint16(firstTlv(tlvs, 0x04)),
      maxPdu: readUint16(firstTlv(tlvs, 0x05)),
    };
    return lastCapability;
  }

  async function readDeviceInfo() {
    const packet = await request(COMMAND.DEVICE_INFO, new Uint8Array());
    const tlvs = parseTlvs(requireSuccess(packet));
    const pid = bytesToUtf8(firstTlv(tlvs, 0x01) || []);
    const deviceId = bytesToHex(firstTlv(tlvs, 0x02) || []).toUpperCase();
    const boundValue = firstTlv(tlvs, 0x06);
    const bound = boundValue?.length
      ? boundValue[0] === 1
      : advertisement?.bound;
    if (!pid || deviceId.length !== 12 || bound === undefined) {
      throw protocolError('V3_DEVICE_INFO_INVALID', {
        pid,
        deviceId,
        hasBoundField: Boolean(boundValue?.length),
      });
    }
    if (advertisement?.pid && advertisement.pid !== pid) {
      throw protocolError('V3_IDENTITY_MISMATCH', {
        field: 'PID',
        expected: advertisement.pid,
        actual: pid,
      });
    }
    if (advertisement?.deviceId && advertisement.deviceId !== deviceId) {
      throw protocolError('V3_IDENTITY_MISMATCH', {
        field: 'DEVICE_ID',
        expected: advertisement.deviceId,
        actual: deviceId,
      });
    }
    lastDeviceInfo = {
      pid,
      deviceId,
      serialNumber: bytesToUtf8(firstTlv(tlvs, 0x03) || []),
      firmwareVersion: bytesToUtf8(firstTlv(tlvs, 0x04) || []),
      hardwareVersion: bytesToUtf8(firstTlv(tlvs, 0x05) || []),
      bound,
    };
    return lastDeviceInfo;
  }

  function keyStorageNames(deviceId) {
    return Array.from(
      new Set(
        [`ble_v3_key_${deviceId}`, `ble_v3_key_${normalizeMac(mac)}`].filter(
          value => !value.endsWith('_'),
        ),
      ),
    );
  }

  function loadStoredKey(deviceId) {
    for (const name of keyStorageNames(deviceId)) {
      const value = NativeLocalStorage?.getItem?.(name);
      if (/^[0-9a-f]{32}$/i.test(String(value || ''))) {
        return hexToBytes(value);
      }
    }
    return null;
  }

  function saveKey(deviceId, key) {
    const encoded = bytesToHex(key).toUpperCase();
    keyStorageNames(deviceId).forEach(name => {
      NativeLocalStorage?.setItem?.(name, encoded);
    });
  }

  async function bind(deviceInfo) {
    publishState('binding', {deviceInfo});
    const packet = await request(
      COMMAND.BIND,
      encodeTlv(0x01, createUserTag()),
    );
    const tlvs = parseTlvs(requireSuccess(packet));
    const key = firstTlv(tlvs, 0x01);
    if (!key || key.length !== 16) throw protocolError('V3_BIND_KEY_INVALID');
    saveKey(deviceInfo.deviceId, key);
  }

  async function authenticate(deviceInfo) {
    const key = loadStoredKey(deviceInfo.deviceId);
    if (!key) throw protocolError('V3_KEY_MISSING');
    publishState('authenticating', {deviceInfo});
    const packet = await request(COMMAND.AUTH, encodeTlv(0x01, key), {
      attempts: 1,
    });
    requireSuccess(packet);
  }

  async function ensureAuthenticated() {
    if (isAuthenticated && isConnected) return lastDeviceInfo;
    if (ensureAuthenticationPromise) return ensureAuthenticationPromise;
    const operation = (async () => {
      await prepareTransport();
      publishState('identifying');
      const deviceInfo = await readDeviceInfo();
      if (deviceInfo.bound) {
        await authenticate(deviceInfo);
      } else {
        await bind(deviceInfo);
      }
      isAuthenticated = true;
      publishState('authenticated', {deviceInfo, capability: lastCapability});
      return deviceInfo;
    })();
    ensureAuthenticationPromise = operation;
    try {
      return await operation;
    } catch (error) {
      isAuthenticated = false;
      publishState('error', {error, failedStage: currentStage});
      throw error;
    } finally {
      if (ensureAuthenticationPromise === operation) {
        ensureAuthenticationPromise = null;
      }
    }
  }

  async function dpSet(units) {
    await ensureAuthenticated();
    const packet = await request(COMMAND.DP_SET, units);
    requireSuccess(packet);
  }

  async function dpGet(ids) {
    await ensureAuthenticated();
    const packet = await request(COMMAND.DP_GET, encodeTlv(0x01, ids));
    return parseDpUnits(requireSuccess(packet));
  }

  function unitValue(units, id) {
    return units.find(item => item.id === id)?.value;
  }

  async function waitForApReady() {
    publishState('checking-ap-state', {deviceInfo: lastDeviceInfo});
    const current = await dpGet([33]);
    const currentState = Number(unitValue(current, 33));
    if (currentState === 2) return;
    if (currentState === 3) {
      throw protocolError('V3_AP_FAILED', {state: currentState});
    }
    publishState('waiting-ap', {deviceInfo: lastDeviceInfo});
    const report = await waitFor(
      event => {
        if (event.kind !== 'dp-report') return false;
        const state = Number(unitValue(event.units, 33));
        return state === 2 || state === 3;
      },
      20000,
      'V3_AP_TIMEOUT',
    );
    const reportedState = Number(unitValue(report.units, 33));
    if (reportedState !== 2) {
      throw protocolError('V3_AP_FAILED', {state: reportedState});
    }
  }

  async function bootstrapAp() {
    await ensureAuthenticated();
    publishState('starting-ap', {deviceInfo: lastDeviceInfo});
    await dpSet(encodeDpUnit(32, DP_TYPE.ENUM, [1]));
    await waitForApReady();
    publishState('reading-ap-info', {deviceInfo: lastDeviceInfo});
    const units = await dpGet([34, 35, 36, 37, 38]);
    const password = String(unitValue(units, 35) || '');
    const securityValue = unitValue(units, 37);
    const apInfo = {
      ssid: String(unitValue(units, 34) || ''),
      password,
      baseUrl: String(unitValue(units, 36) || '').replace(/\/+$/, ''),
      security:
        securityValue === 2
          ? 'wpa3'
          : securityValue === 0 || !password
          ? 'open'
          : 'wpa2',
      bssid: String(unitValue(units, 38) || ''),
    };
    if (!apInfo.ssid || !/^https?:\/\//i.test(apInfo.baseUrl)) {
      throw protocolError('V3_AP_INFO_INVALID', apInfo);
    }
    publishState('ap-ready', {deviceInfo: lastDeviceInfo, apInfo});
    return apInfo;
  }

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  function onConnectionChange(listener) {
    connectionListeners.add(listener);
    return () => connectionListeners.delete(listener);
  }

  return {
    bootstrapAp,
    ensureAuthenticated,
    isAuthenticated: () => isAuthenticated,
    isConnected: () => isConnected,
    onConnectionChange,
    onStateChange,
    start,
    stop,
  };
}

export {createV3BleSession};
