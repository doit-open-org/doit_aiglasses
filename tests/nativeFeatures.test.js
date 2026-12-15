const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('firmware entry sends existing host type 99 and times out an unresolved bridge', async () => {
  const source = fs.readFileSync(require.resolve('../src/services/host.js'), 'utf8')
    .replace(/import[^;]+;/g, '').replace(/export\s*\{[\s\S]*?\};?/, '');
  let request;
  let expire;
  const context = vm.createContext({
    NativeLocalStorage: {sendDataByType: raw => {
      request = JSON.parse(raw);
      return new Promise(() => {});
    }},
    setTimeout: (callback, delay) => { assert.equal(delay, 8000); expire = callback; return 1; },
    clearTimeout() {},
  });
  vm.runInContext(source, context);
  const pending = context.openFirmwareUpgrade('device');
  assert.deepEqual(request, {cmd: 3, type: '99', device_id: 'device', msg: {}});
  expire();
  await assert.rejects(pending, /OTA_PAGE_UNAVAILABLE/);
});
const {parseJsonValue, parseNativeBleMessage} = require('../src/utils/nativeBleEvent');

function loadBridge(os, send) {
  const listeners = new Set();
  const emitter = {
    addListener(_event, listener) {
      listeners.add(listener);
      return {remove: () => listeners.delete(listener)};
    },
  };
  const source = fs.readFileSync(require.resolve('../src/services/nativeFeatures.js'), 'utf8')
    .replace(/import[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/export\s*\{[\s\S]*?\};?/, '');
  const context = vm.createContext({
    Platform: {OS: os}, NativeLocalStorage: {sendDataByType: send},
    NativeModules: {}, DeviceEventEmitter: emitter,
    parseJsonValue, parseNativeBleMessage, setTimeout, clearTimeout,
  });
  vm.runInContext(source, context);
  return {connect: context.connectDeviceHotspot, listeners};
}

test('iOS settings Promise acknowledgement completes without a 2510 event', async () => {
  let request;
  const bridge = loadBridge('ios', payload => {
    request = JSON.parse(payload);
    return Promise.resolve({ret: '1'});
  });
  const result = await bridge.connect({ssid: 'Glasses'});
  assert.equal(request.type, 1510);
  assert.equal(result.settingsOpened, true);
  assert.equal(result.success, undefined); // Opening Settings does not prove connection.
  assert.equal(bridge.listeners.size, 0);
});

test('iOS propagates settings bridge rejection', async () => {
  const bridge = loadBridge('ios', () => Promise.reject(new Error('unavailable')));
  await assert.rejects(bridge.connect({ssid: 'Glasses'}), {code: 'DEVICE_WIFI_BRIDGE_FAILED'});
});

test('iOS does not accept ret=0 as a successful settings request', async () => {
  const bridge = loadBridge('ios', () => Promise.resolve({ret: '0'}));
  await assert.rejects(bridge.connect({ssid: 'Glasses'}), {code: 'DEVICE_WIFI_BRIDGE_FAILED'});
});

test('Android still waits for 2510 with the matching requestId', async () => {
  let request;
  const bridge = loadBridge('android', payload => {
    request = JSON.parse(payload);
    return Promise.resolve({ret: '1'});
  });
  let completed = false;
  const pending = bridge.connect({ssid: 'Glasses'}).then(result => {
    completed = true;
    return result;
  });
  await Promise.resolve();
  assert.equal(completed, false);
  for (const listener of bridge.listeners) {
    listener({type: 2510, data: {requestId: 'other-request', success: true}});
  }
  await Promise.resolve();
  assert.equal(completed, false);
  for (const listener of bridge.listeners) {
    listener({type: 2510, data: {requestId: request.data.requestId, success: true}});
  }
  assert.equal((await pending).success, true);
  assert.equal(bridge.listeners.size, 0);
});
