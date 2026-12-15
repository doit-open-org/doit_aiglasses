const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const protocol = require('../src/utils/v3Protocol');
const events = require('../src/utils/nativeBleEvent');
const {validateJdIdentity} = require('../src/services/jdIdentity');

test('DP69 checks DP33 and writes a one-byte ENUM, including per-DP BUSY handling', async () => {
  let listener;
  let apState = 2;
  let apPollStates = [];
  let busy = false;
  let emptyIdentity = false;
  let identityReads = 0;
  let capabilityCount = 0;
  let boundState = 0;
  let bindCount = 0;
  const written = [];
  const emit = (type, data) => queueMicrotask(() => listener?.({type, data}));
  const native = {sendThirdBleData(raw) {
    const {type, data} = JSON.parse(raw);
    if (type === 1007) emit(2010, {connectStatus: 1});
    if (type === 1004) emit(2009, {services: [{uuid: 'FF00', chacs: [
      {uuid: 'FF01'}, {uuid: 'FF02', isNotifying: true},
    ]}]});
    if (type === 1006) emit(2205, {mtu: 247});
    if (type !== 1000) return;
    const request = protocol.parseLogicalPacket(protocol.hexToBytes(data.pkgs[0]).slice(2));
    let body = protocol.encodeTlv(0, [0]);
    const append = extra => { body = protocol.concatBytes(body, extra); };
    if (request.command === protocol.COMMAND.CAPABILITY) {
      capabilityCount += 1;
      append(protocol.encodeTlv(1, [3, 0]));
    }
    if (request.command === protocol.COMMAND.DEVICE_INFO) {
      append(protocol.encodeTlv(1, protocol.utf8ToBytes('glasses')));
      append(protocol.encodeTlv(2, [1, 2, 3, 4, 5, 6]));
      append(protocol.encodeTlv(6, [boundState]));
    }
    if (request.command === protocol.COMMAND.BIND) {
      bindCount += 1;
      append(protocol.encodeTlv(1, Array(16).fill(1)));
    }
    if (request.command === protocol.COMMAND.GET_JD_IDENTITY) {
      identityReads += 1;
      assert.equal(request.body.length, 0);
      if (!emptyIdentity) {
        append(protocol.encodeTlv(1, protocol.utf8ToBytes('12345678-1234-1234-1234-123456789abc')));
        append(protocol.encodeTlv(2, protocol.utf8ToBytes('12345678060504030201')));
        append(protocol.encodeTlv(3, protocol.utf8ToBytes('1'.repeat(32))));
      }
    }
    if (request.command === protocol.COMMAND.DP_GET) {
      const ids = Array.from(protocol.firstTlv(protocol.parseTlvs(request.body), 1));
      for (const id of ids) {
        if (id === 33) append(protocol.encodeDpUnit(33, protocol.DP_TYPE.ENUM, [apPollStates.length ? apPollStates.shift() : apState]));
        if (id === 34) append(protocol.encodeDpUnit(34, protocol.DP_TYPE.STRING, protocol.utf8ToBytes('TestGlasses')));
        if (id === 35) append(protocol.encodeDpUnit(35, protocol.DP_TYPE.STRING, protocol.utf8ToBytes('test-pass')));
        if (id === 36) append(protocol.encodeDpUnit(36, protocol.DP_TYPE.STRING, protocol.utf8ToBytes('http://192.168.169.1')));
        if (id === 37) append(protocol.encodeDpUnit(37, protocol.DP_TYPE.ENUM, [1]));
        if (id === 68) append(protocol.encodeDpUnit(68, protocol.DP_TYPE.BOOL, [1]));
        if ([71, 72, 73].includes(id)) append(protocol.encodeDpUnit(id, protocol.DP_TYPE.BOOL, [id === 73 ? 0 : 1]));
        if (id === 11) append(protocol.encodeDpUnit(11, protocol.DP_TYPE.STRING, protocol.utf8ToBytes('0.0.1')));
        if (id === 70) append(protocol.encodeDpUnit(70, protocol.DP_TYPE.ENUM, [1]));
        if (id === 9) append(protocol.encodeDpUnit(9, protocol.DP_TYPE.ENUM, [2]));
        if (id === 44) append(protocol.encodeDpUnit(44, protocol.DP_TYPE.ENUM, [2]));
      }
    }
    if (request.command === protocol.COMMAND.DP_SET) {
      written.push(Array.from(request.body));
      if (busy) body = protocol.concatBytes(protocol.encodeTlv(0, [1]), protocol.encodeTlv(1, [request.body[0], 7]));
    }
    const response = protocol.concatBytes([0x31, request.command, request.sequence], body);
    for (const fragment of protocol.fragmentControlPacket(response,
      request.command === protocol.COMMAND.GET_JD_IDENTITY ? 23 : 247, 1)) {
      emit(2200, {serviceUuid: 'FF00', chacUuid: 'FF02', pkg: protocol.bytesToHex(fragment)});
    }
  }};
  const source = fs.readFileSync(require.resolve('../src/services/v3BleSession.js'), 'utf8')
    .replace(/import[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/export\s*\{[\s\S]*?\};?/, '');
  const context = vm.createContext({...protocol, ...events, validateJdIdentity,
    Platform: {OS: 'android'}, NativeLocalStorage: native, NativeModules: {},
    DeviceEventEmitter: {addListener(_event, fn) { listener = fn; return {remove() { listener = null; }}; }},
    setTimeout, clearTimeout,
  });
  vm.runInContext(source, context);
  const session = context.createV3BleSession({mac: 'test-device', connected: true});
  try {
    await session.setHotspotActivity(1);
    const [identity, sharedIdentity] = await Promise.all([session.getJdIdentity(), session.getJdIdentity()]);
    assert.equal(sharedIdentity.deviceId, identity.deviceId);
    assert.equal(identityReads, 1);
    assert.equal(identity.aiMac, '06:05:04:03:02:01');
    assert.equal(identity.deviceKey.length, 32);
    emptyIdentity = true;
    assert.equal((await session.getJdIdentity()).deviceId, identity.deviceId);
    assert.equal(identityReads, 1);
    await session.setHotspotActivity(0);
    assert.deepEqual(written.shift(), [74, 3, 0, 1, 1]);
    assert.deepEqual(written, [[69, 3, 0, 1, 1], [69, 3, 0, 1, 0]]);
    const config = await session.readConfiguration();
    assert.equal(config.callAutoRecord, true);
    assert.equal(config.recordingState, 2);
    assert.equal(config.mainFirmwareVersion, '0.0.1');
    assert.equal(config.cameraMode, 1);
    assert.deepEqual(Array.from(config.connectionUnits, unit => [unit.id, unit.value]), [[71, 1], [72, 1], [73, 0]]);
    assert.equal(config.cameraChipState, 2);
    assert.equal(await session.getCameraChipState(), 2);
    assert.equal(await session.getRecordingState(), 2);
    await session.setCallAutoRecord(true);
    await session.setCallAutoRecord(false);
    assert.deepEqual(written.splice(2), [[68, 1, 0, 1, 1], [68, 1, 0, 1, 0]]);
    assert.equal(await session.setCameraMode(0), 0);
    assert.equal(await session.setCameraMode(1), 1);
    assert.deepEqual(written.splice(2), [[70, 3, 0, 1, 0], [70, 3, 0, 1, 1]]);
    await assert.rejects(session.setCameraMode(2), {code: 'V3_CAMERA_MODE_INVALID'});
    busy = true;
    await assert.rejects(session.setCameraMode(0), {code: 'V3_CAMERA_MODE_BUSY'});
    busy = false;
    written.splice(2);
    await assert.rejects(session.setCallAutoRecord(1), {code: 'V3_CALL_RECORD_INVALID'});
    session.stop();
    const restoring = session.resumeAfterOta();
    assert.equal(session.resumeAfterOta(), restoring);
    await restoring;
    assert.equal(session.isAuthenticated(), true);
    assert.equal(capabilityCount, 2); // A new handshake, never reuse pre-OTA GATT/auth.
    await assert.rejects(session.getJdIdentity(), {code: 'JD_IDENTITY_INVALID'});
    assert.equal(identityReads, 2);
    emptyIdentity = false;
    assert.equal((await session.getJdIdentity()).deviceId, identity.deviceId);
    assert.equal(identityReads, 3); // Failed identity reads must stay retryable.
    apPollStates = [1, 2];
    assert.equal((await session.bootstrapAp()).ssid, 'TestGlasses'); // No DP_REPORT is emitted.
    assert.equal(apPollStates.length, 0);
    written.splice(2);
    apState = 3;
    await assert.rejects(session.bootstrapAp(), {code: 'V3_AP_FAILED'});
    written.splice(2);
    apState = 0;
    await assert.rejects(session.setHotspotActivity(1), {code: 'V3_AP_NOT_READY'});
    assert.equal(written.length, 2);
    apState = 2;
    busy = true;
    await assert.rejects(session.setHotspotActivity(1), {code: 'V3_AP_NOT_READY'});
    const previousBinds = bindCount;
    boundState = 1;
    await assert.rejects(session.resumeAfterOta(), {code: 'V3_KEY_MISSING'});
    assert.equal(bindCount, previousBinds);
    session.stop();
    const before = written.length;
    await session.setHotspotActivity(0);
    assert.equal(written.length, before);
  } finally {
    session.stop();
  }
});

for (const os of ['ios', 'android']) {
  test(`${os} transport prepares native callbacks only on iOS before subscribing`, async () => {
    const requests = [];
    const listeners = new Set();
    const emit = (type, data) => queueMicrotask(() => {
      for (const listener of listeners) listener({type, data});
    });
    const emitter = {addListener(_event, listener) {
      listeners.add(listener);
      return {remove: () => listeners.delete(listener)};
    }};
    const native = {sendThirdBleData(raw) {
      const request = JSON.parse(raw);
      requests.push(request);
      if (request.type === 1009) emit(2007, {connectStatus: 1});
      if (request.type === 1004) emit(2009, {services: [{uuid: 'FF00', chacs: [
        {uuid: 'FF01'}, {uuid: 'FF02', isNotifying: true},
      ]}]});
      if (request.type === 1006) emit(2205, {mtu: 247});
      if (request.type === 1000) {
        const logical = protocol.hexToBytes(request.data.pkgs[0]).slice(2);
        // A valid device error ends the handshake without binding or storing keys.
        const rsp = protocol.concatBytes(new Uint8Array([0x31, logical[1], logical[2]]),
          protocol.encodeTlv(0, [8]));
        emit(2200, {serviceUuid: 'FF00', chacUuid: 'FF02',
          pkg: protocol.bytesToHex(protocol.fragmentControlPacket(rsp, 247, 1)[0])});
      }
    }};
    const source = fs.readFileSync(require.resolve('../src/services/v3BleSession.js'), 'utf8')
      .replace(/import[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
      .replace(/export\s*\{[\s\S]*?\};?/, '');
    const context = vm.createContext({
      ...protocol, ...events, Platform: {OS: os}, NativeLocalStorage: native,
      NativeModules: {}, DeviceEventEmitter: emitter, console: {info() {}},
      setTimeout, clearTimeout,
    });
    vm.runInContext(source, context);
    const session = context.createV3BleSession({mac: 'test-device', connected: true});
    try {
      await assert.rejects(session.ensureAuthenticated(), {code: 'V3_DEVICE_ERROR'});
      const prepare = requests.findIndex(r => r.type === 1009 && r.data.prepare === true);
      const subscribe = requests.findIndex(r => r.type === 1003);
      if (os === 'ios') {
        assert.ok(prepare >= 0);
        assert.ok(prepare < requests.findIndex(r => r.type === 1004));
        assert.ok(prepare < subscribe);
      } else {
        assert.equal(prepare, -1);
      }
      assert.ok(subscribe < requests.findIndex(r => r.type === 1000));
    } finally {
      session.stop();
    }
  });
}
