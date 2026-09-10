const test = require('node:test');
const assert = require('node:assert/strict');
const {parseNativeBleMessage} = require('../src/utils/nativeBleEvent');

test('parses an Android direct native BLE event', () => {
  assert.deepEqual(
    parseNativeBleMessage('{"type":2007,"data":{"connectStatus":1}}'),
    {type: 2007, data: {connectStatus: 1}},
  );
});

test('unwraps an iOS native BLE event', () => {
  assert.deepEqual(
    parseNativeBleMessage({
      action: 'callJsRnBle',
      msg: '{"type":2200,"data":{"pkg":"c0003101000100"}}',
    }),
    {type: 2200, data: {pkg: 'c0003101000100'}},
  );
});
