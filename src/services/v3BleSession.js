import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import NativeLocalStorage from '../../specs/NativeLocalStorage';
import {parseJsonValue, parseNativeBleMessage} from '../utils/nativeBleEvent';
import {validateJdIdentity} from './jdIdentity';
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
  parseDpSetResult,
  parseLogicalPacket,
  parseTlvs,
  parseV3Advertisement,
  resolveV3GattProfile,
  shortUuid,
  splitResultBody,
  utf8ToBytes,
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
const ROLE_SWITCH_TIMEOUT_MS = 45000;
const IOS_DISCONNECT_TIMEOUT_MS = 1500;
const IOS_RECONNECT_SETTLE_MS = 600;
const IOS_PENDING_CONNECT_TIMEOUT_MS = 11000;
const IOS_NOTIFY_READY_TIMEOUT_MS = 5000;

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
  let jdIdentity = null;
  let jdIdentityPromise = null;
  let jdIdentityEpoch = 0;

  function clearJdIdentity() {
    jdIdentityEpoch += 1;
    jdIdentity = null;
    jdIdentityPromise = null;
  }
  let otaResumePromise = null;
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
  const hotspotJoinListeners = new Set();
  const dpListeners = new Set();
  let roleSwitchPromise = null;
  let roleMonitorPromise = null;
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
      clearJdIdentity();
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
    if (Platform.OS === 'ios') {
      console.info('[AiGlasses BLE] protocol RX', JSON.stringify({
        version: packet.version,
        type: packet.type,
        command: packet.command,
        sequence: packet.sequence,
      }));
    }
    if (packet.version !== 3) {
      settleWaiters({kind: 'protocol-version-error', packet});
      return;
    }
    const event = {kind: 'protocol', packet};
    settleWaiters(event);
    if (isAuthenticated && packet.type === MESSAGE_TYPE.NTF && packet.command === COMMAND.EVENT) {
      let id;
      try {
        id = firstTlv(parseTlvs(packet.body), 0x01);
      } catch (_) {
        return;
      }
      if (id?.length === 1 && id[0] === 0x0c) {
        hotspotJoinListeners.forEach(listener => listener());
      }
      return;
    }
    if (
      packet.type === MESSAGE_TYPE.NTF &&
      packet.command === COMMAND.DP_REPORT
    ) {
      try {
        const units = parseDpUnits(packet.body);
        settleWaiters({kind: 'dp-report', units});
        dpListeners.forEach(listener => listener(units));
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
    if ([2007, 2010, 2012].includes(type)) {
      console.info('[AiGlasses BLE] connection event', JSON.stringify({
        type,
        mac: data.mac,
        connectStatus: data.connectStatus,
        errorCode: data.errorCode,
      }));
    }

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
    clearJdIdentity();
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

  function resumeAfterOta() {
    if (otaResumePromise) return otaResumePromise;
    const previousAuthentication = ensureAuthenticationPromise;
    stop();
    const operation = (async () => {
      // Let the interrupted operation unwind before replacing its shared waiters.
      if (previousAuthentication) await previousAuthentication.catch(() => {});
      isConnected = false;
      nativeConnectInProgress = false;
      negotiatedMtu = DEFAULT_MTU;
      gattProfile = resolveV3GattProfile([]);
      lastCapability = null;
      ensureConnectionPromise = null;
      ensureAuthenticationPromise = null;
      start();
      return ensureAuthenticated();
    })();
    otaResumePromise = operation;
    operation.finally(() => {
      if (otaResumePromise === operation) otaResumePromise = null;
    }).catch(() => {});
    return operation;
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
        throw protocolError('BLE_CONNECT_FAILED', event.data);
      }
      setConnection(true);
      await wait(300);
    } finally {
      nativeConnectInProgress = false;
    }
  }

  async function resetStaleIosConnection() {
    if (Platform.OS !== 'ios') return;
    const reply = waitFor(
      event => {
        if (event.kind !== 'native') return false;
        if (event.type === 2012) return true;
        if (event.type !== 2007 && event.type !== 2010) return false;
        return Number(event.data?.connectStatus) !== 3;
      },
      IOS_DISCONNECT_TIMEOUT_MS,
      'BLE_DISCONNECT_TIMEOUT',
    );
    sendNative(1008, {mac});
    await reply.catch(() => undefined);
    nativeConnectInProgress = false;
    await wait(IOS_RECONNECT_SETTLE_MS);
  }

  async function waitForPendingIosConnection() {
    const event = await waitFor(
      value =>
        value.kind === 'native' &&
        ((value.type === 2007 &&
          Number(value.data?.connectStatus) === 1) ||
          value.type === 2008 ||
          value.type === 2012),
      IOS_PENDING_CONNECT_TIMEOUT_MS,
      'BLE_CONNECT_TIMEOUT',
    );
    if (event.type === 2012) {
      throw protocolError('BLE_CONNECT_FAILED', event.data);
    }
    setConnection(true);
    await wait(500);
  }

  async function connectIosWithRecovery(initialState) {
    if (Number(initialState?.data?.connectStatus) === 3) {
      try {
        await waitForPendingIosConnection();
        return;
      } catch (_) {
        const latestState = await refreshConnectionState();
        if (
          isConnected ||
          Number(latestState?.data?.connectStatus) === 1
        ) {
          if (!isConnected) setConnection(true);
          return;
        }
        await resetStaleIosConnection();
      }
    }
    if (isConnected) return;
    try {
      await connectDevice();
      return;
    } catch (error) {
      if (
        error?.code !== 'BLE_CONNECT_TIMEOUT' &&
        error?.code !== 'BLE_CONNECT_FAILED'
      ) {
        throw error;
      }
    }
    await resetStaleIosConnection();
    if (!isConnected) await connectDevice();
  }

  async function ensureConnected() {
    if (!mac) throw protocolError('BLE_MAC_MISSING');
    if (ensureConnectionPromise) return ensureConnectionPromise;
    const operation = (async () => {
      start();
      publishState('connecting');
      const connectionState = !isConnected
        ? await refreshConnectionState()
        : null;
      if (!isConnected && Platform.OS === 'android') {
        await scanForTarget().catch(() => undefined);
      }
      if (!isConnected && Platform.OS === 'ios') {
        await connectIosWithRecovery(connectionState);
      } else if (!isConnected) {
        await connectDevice();
      }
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

  async function requestServicesOnce(timeoutMs = 1200) {
    const reply = waitFor(
      event =>
        event.kind === 'native' &&
        (event.type === 2008 || event.type === 2009),
      timeoutMs,
      'BLE_SERVICES_TIMEOUT',
    );
    sendNative(1004, {mac});
    const event = await reply;
    const profile = resolveV3GattProfile(event.data?.services);
    if (profile.ready) gattProfile = profile;
    return profile;
  }

  async function prepareIosNotify() {
    sendNative(1003, {
      mac,
      serviceUuid: gattProfile.serviceUuid,
      notifyUuid: gattProfile.ctrlRxUuid,
      enable: true,
    });
    const enableDeadline = Date.now() + IOS_NOTIFY_READY_TIMEOUT_MS;
    while (Date.now() < enableDeadline) {
      await wait(250);
      try {
        const profile = await requestServicesOnce();
        if (profile.ctrlRxNotifying) {
          await wait(200);
          return;
        }
      } catch (_) {
        // Retry until the iOS characteristic reports isNotifying=true.
      }
    }
    throw protocolError('BLE_NOTIFY_TIMEOUT');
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
      if (Platform.OS === 'ios') {
        console.info('[AiGlasses BLE] protocol TX', JSON.stringify({
          command, sequence, attempt: attempt + 1,
        }));
      }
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
    if (Platform.OS === 'ios') {
      // Reusing a connected peripheral alone does not restore BabyBluetooth's
      // channel/delegate. The host's prepare path does that without connecting
      // again or subscribing to every characteristic.
      const prepared = waitFor(
        event => event.kind === 'native' &&
          ((event.type === 2007 && Number(event.data?.connectStatus) === 1) ||
            event.type === 2012),
        CONNECT_TIMEOUT_MS,
        'BLE_PREPARE_TIMEOUT',
      );
      console.info('[AiGlasses BLE] preparing native callbacks');
      sendNative(1009, {mac, prepare: true});
      const event = await prepared;
      if (event.type === 2012) {
        throw protocolError('BLE_CONNECT_FAILED', event.data);
      }
    }
    publishState('discovering');
    try {
      await requestServices();
    } catch (error) {
      if (Platform.OS === 'ios') {
        // Older iOS hosts may perform 1004 without forwarding the service list.
        // The CAPABILITY response below remains the end-to-end transport proof.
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
    if (Platform.OS === 'ios') {
      await prepareIosNotify();
    } else {
      sendNative(1003, {
        mac,
        serviceUuid: gattProfile.serviceUuid,
        notifyUuid: gattProfile.ctrlRxUuid,
        enable: true,
      });
      await wait(250);
    }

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
    if (!key) {
      // A bound Android device cannot recover its secret by issuing BIND again.
      // Report missing local credentials instead of presenting a first-bind flow.
      if (Platform.OS === 'android') throw protocolError('V3_KEY_MISSING');
      try {
        await bind(deviceInfo);
        return;
      } catch (error) {
        throw protocolError('V3_KEY_MISSING', {
          rebindErrorCode: error?.code || error?.message,
          rebindDetails: error?.details,
        });
      }
    }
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
      void dpSet(encodeDpUnit(74, DP_TYPE.ENUM, [1])).catch(error => {
        console.warn('[AiGlasses BLE] DP74 panel_mode write failed', error);
      });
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
    const response = parseDpSetResult(packet.body);
    if (response.result !== RESULT.OK) {
      throw protocolError('V3_DP_SET_FAILED', {
        result: response.result,
        failures: response.failures,
      });
    }
    return response;
  }

  async function getJdIdentity() {
    await ensureAuthenticated();
    if (jdIdentity) return {...jdIdentity};
    if (jdIdentityPromise) return {...await jdIdentityPromise};
    const epoch = jdIdentityEpoch;
    const operation = readJdIdentity().then(identity => {
      if (epoch !== jdIdentityEpoch || !isConnected || !isAuthenticated || stopped) {
        throw protocolError('JD_DEVICE_CHANGED');
      }
      jdIdentity = identity;
      return identity;
    });
    jdIdentityPromise = operation;
    try {
      return {...await operation};
    } finally {
      if (jdIdentityPromise === operation) jdIdentityPromise = null;
    }
  }

  async function readJdIdentity() {
    const packet = await request(COMMAND.GET_JD_IDENTITY, new Uint8Array());
    const result = splitResultBody(packet.body);
    if (result.result !== 0) {
      // Do not include the response body: it may contain an AI device key.
      throw protocolError('JD_IDENTITY_REJECTED', {result: result.result});
    }
    const tlvs = parseTlvs(result.remaining);
    return validateJdIdentity({
      clientId: bytesToUtf8(firstTlv(tlvs, 1) || []),
      deviceId: bytesToUtf8(firstTlv(tlvs, 2) || []),
      deviceKey: bytesToUtf8(firstTlv(tlvs, 3) || []),
      product: lastDeviceInfo.pid,
      fwVer: lastDeviceInfo.firmwareVersion,
    });
  }

  async function dpGet(ids) {
    await ensureAuthenticated();
    const packet = await request(COMMAND.DP_GET, encodeTlv(0x01, ids));
    return parseDpUnits(requireSuccess(packet));
  }

  function unitValue(units, id) {
    return units.find(item => item.id === id)?.value;
  }

  async function readConfiguration(linkStatusOnly = false) {
    const units = await dpGet(linkStatusOnly ? [71, 72, 73] : [1, 9, 11, 44, 50, 64, 65, 67, 68, 70, 71, 72, 73]);
    const batteryValue = Number(unitValue(units, 1));
    const cameraStateValue = Number(unitValue(units, 50));
    const videoTypeValue = Number(unitValue(units, 64));
    const timelapseSceneValue = Number(unitValue(units, 65));
    const roleStatusValue = Number(unitValue(units, 67));
    const autoRecord = units.find(unit => unit.id === 68 && unit.type === DP_TYPE.BOOL);
    const recordingState = Number(unitValue(units, 44));
    return {
      cameraMode: (() => {
        const unit = units.find(item => item.id === 70 && item.type === DP_TYPE.ENUM);
        return unit && [0, 1].includes(unit.value) ? unit.value : null;
      })(),
      cameraChipState: unitValue(units, 9) ?? null,
      mainFirmwareVersion: unitValue(units, 11),
      connectionUnits: units.filter(unit => unit.id >= 71 && unit.id <= 73),
      callAutoRecord: autoRecord && (autoRecord.value === 0 || autoRecord.value === 1)
        ? autoRecord.value === 1 : null,
      recordingState: [0, 1, 2].includes(recordingState) ? recordingState : null,
      battery:
        Number.isInteger(batteryValue) && batteryValue >= 0 && batteryValue <= 100
          ? batteryValue
          : null,
      cameraState:
        Number.isInteger(cameraStateValue) && cameraStateValue >= 0
          ? cameraStateValue
          : null,
      videoType:
        videoTypeValue === 0 || videoTypeValue === 1 ? videoTypeValue : null,
      timelapseScene:
        Number.isInteger(timelapseSceneValue) && timelapseSceneValue >= 1
          ? timelapseSceneValue
          : null,
      roleStatus:
        Number.isInteger(roleStatusValue) && roleStatusValue >= 0 && roleStatusValue <= 4
          ? roleStatusValue
          : null,
      deviceInfo: lastDeviceInfo,
    };
  }

  async function getRoleStatus() {
    const units = await dpGet([67]);
    const status = Number(unitValue(units, 67));
    return Number.isInteger(status) && status >= 0 && status <= 4
      ? status
      : null;
  }

  async function setCallAutoRecord(enabled) {
    if (typeof enabled !== 'boolean') throw protocolError('V3_CALL_RECORD_INVALID');
    await dpSet(encodeDpUnit(68, DP_TYPE.BOOL, [enabled ? 1 : 0]));
    return enabled;
  }

  async function getRecordingState() {
    const units = await dpGet([44]);
    const state = Number(unitValue(units, 44));
    return [0, 1, 2].includes(state) ? state : null;
  }

  async function waitForRoleCompletion() {
    if (roleMonitorPromise) return roleMonitorPromise;
    const operation = (async () => {
      const deadline = Date.now() + ROLE_SWITCH_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const status = await getRoleStatus();
        if (status === 2 || status === 3 || status === 4) return status;
        await wait(Math.min(2000, Math.max(1, deadline - Date.now())));
      }
      const status = await getRoleStatus();
      if (status === 2 || status === 3 || status === 4) return status;
      throw protocolError('V3_ROLE_SWITCH_TIMEOUT', {status});
    })();
    roleMonitorPromise = operation;
    try {
      return await operation;
    } finally {
      if (roleMonitorPromise === operation) roleMonitorPromise = null;
    }
  }

  function isBusyDpError(error, dpid) {
    if (error?.code !== 'V3_DP_SET_FAILED') return false;
    if (Number(error.details?.result) === 0x07) return true;
    return (error.details?.failures || []).some(
      failure => Number(failure.id) === dpid && Number(failure.errorCode) === 0x07,
    );
  }

  async function ensureRecordingStopped() {
    const units = await dpGet([50]);
    const state = Number(unitValue(units, 50));
    if (state === 1) throw protocolError('V3_RECORDING_BUSY', {state});
    return state;
  }

  async function setVideoType(value) {
    const next = Number(value);
    if (next !== 0 && next !== 1) {
      throw protocolError('V3_VIDEO_TYPE_INVALID', next);
    }
    await ensureRecordingStopped();
    try {
      await dpSet(encodeDpUnit(64, DP_TYPE.ENUM, [next]));
      return next;
    } catch (error) {
      if (isBusyDpError(error, 64)) {
        throw protocolError('V3_RECORDING_BUSY', error.details);
      }
      throw error;
    }
  }

  async function setCameraMode(value) {
    if (value !== 0 && value !== 1) throw protocolError('V3_CAMERA_MODE_INVALID');
    try {
      await dpSet(encodeDpUnit(70, DP_TYPE.ENUM, [value]));
    } catch (error) {
      if (isBusyDpError(error, 70)) throw protocolError('V3_CAMERA_MODE_BUSY', error.details);
      throw error;
    }
    return value;
  }

  async function getCameraChipState() {
    return unitValue(await dpGet([9]), 9) ?? null;
  }

  async function setTimelapseScene(value) {
    const next = Number(value);
    if (!Number.isInteger(next) || next < 1 || next > 255) {
      throw protocolError('V3_TIMELAPSE_SCENE_INVALID', next);
    }
    await ensureRecordingStopped();
    try {
      await dpSet(encodeDpUnit(65, DP_TYPE.ENUM, [next]));
      return next;
    } catch (error) {
      if (isBusyDpError(error, 65)) {
        throw protocolError('V3_RECORDING_BUSY', error.details);
      }
      throw error;
    }
  }

  async function selectCharacter(characterId) {
    if (roleSwitchPromise) return roleSwitchPromise;
    const encoded = utf8ToBytes(String(characterId || ''));
    if (encoded.length < 1 || encoded.length > 96) {
      throw protocolError('V3_CHARACTER_ID_INVALID', {
        byteLength: encoded.length,
      });
    }

    const operation = (async () => {
      await ensureAuthenticated();
      const terminalReport = waitFor(
        event => {
          if (event.kind !== 'dp-report') return false;
          const status = Number(unitValue(event.units, 67));
          return status === 2 || status === 3 || status === 4;
        },
        ROLE_SWITCH_TIMEOUT_MS,
        'V3_ROLE_SWITCH_TIMEOUT',
      );
      terminalReport.catch(() => undefined);
      await dpSet(encodeDpUnit(66, DP_TYPE.STRING, encoded));
      const deadline = Date.now() + ROLE_SWITCH_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const delayMs = Math.min(2000, Math.max(1, deadline - Date.now()));
        let report = null;
        try {
          report = await Promise.race([
            terminalReport,
            wait(delayMs).then(() => null),
          ]);
        } catch (error) {
          if (error?.code !== 'V3_ROLE_SWITCH_TIMEOUT') throw error;
          break;
        }
        if (report) return Number(unitValue(report.units, 67));
        const status = await getRoleStatus();
        if (status === 2 || status === 3 || status === 4) return status;
      }
      const finalStatus = await getRoleStatus();
      if (finalStatus === 2 || finalStatus === 3 || finalStatus === 4) {
        return finalStatus;
      }
      throw protocolError('V3_ROLE_SWITCH_TIMEOUT', {status: finalStatus});
    })();
    roleSwitchPromise = operation;
    try {
      return await operation;
    } finally {
      if (roleSwitchPromise === operation) roleSwitchPromise = null;
    }
  }

  async function waitForApReady() {
    publishState('checking-ap-state', {deviceInfo: lastDeviceInfo});
    let reportedState = null;
    let state = null;
    const onReport = units => {
      const unit = units.find(item => item.id === 33);
      if (unit && [2, 3].includes(Number(unit.value))) reportedState = Number(unit.value);
    };
    dpListeners.add(onReport);
    try {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const current = await dpGet([33]);
        state = reportedState ?? Number(unitValue(current, 33));
        console.info('[AiGlasses BLE] hotspot state', JSON.stringify({state}));
        if (state === 2) return;
        if (state === 3) throw protocolError('V3_AP_FAILED', {state});
        publishState('waiting-ap', {deviceInfo: lastDeviceInfo});
        await wait(Math.min(1000, Math.max(1, deadline - Date.now())));
        if (reportedState === 2) return;
        if (reportedState === 3) throw protocolError('V3_AP_FAILED', {state: reportedState});
        // Poll again: a merged/lost DP_REPORT must not turn a ready AP into a timeout.
        reportedState = null;
      }
      throw protocolError('V3_AP_TIMEOUT', {state});
    } finally {
      dpListeners.delete(onReport);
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

  async function setHotspotActivity(value) {
    if (value !== 0 && value !== 1) {
      throw protocolError('V3_HOTSPOT_ACTIVITY_INVALID');
    }
    // Ending activity must never reconnect or rebind a lost device just to send 0.
    if (value === 0 && (!isConnected || !isAuthenticated || stopped)) return;
    await ensureAuthenticated();
    const units = await dpGet([33]);
    const state = Number(unitValue(units, 33));
    if (state !== 2) {
      if (value === 0) return;
      throw protocolError('V3_AP_NOT_READY', {state});
    }
    try {
      await dpSet(encodeDpUnit(69, DP_TYPE.ENUM, [value]));
    } catch (error) {
      if (isBusyDpError(error, 69)) {
        throw protocolError('V3_AP_NOT_READY', error.details);
      }
      throw error;
    }
  }

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  function onConnectionChange(listener) {
    connectionListeners.add(listener);
    return () => connectionListeners.delete(listener);
  }

  function onDpChange(listener) {
    dpListeners.add(listener);
    return () => dpListeners.delete(listener);
  }

  return {
    bootstrapAp,
    ensureAuthenticated,
    getDeviceInfo: () => lastDeviceInfo,
    getJdIdentity,
    getRoleStatus,
    getRecordingState,
    isAuthenticated: () => isAuthenticated,
    isConnected: () => isConnected,
    onConnectionChange,
    onDpChange,
    onHotspotJoin(listener) {
      hotspotJoinListeners.add(listener);
      return () => { hotspotJoinListeners.delete(listener); };
    },
    onStateChange,
    start,
    stop,
    resumeAfterOta,
    readConfiguration,
    selectCharacter,
    setTimelapseScene,
    setVideoType,
    setCameraMode,
    getCameraChipState,
    setCallAutoRecord,
    setHotspotActivity,
    waitForRoleCompletion,
  };
}

export {createV3BleSession};
