const test = require('node:test');
const assert = require('node:assert/strict');
const {
  COMMAND,
  DP_TYPE,
  MESSAGE_TYPE,
  concatBytes,
  createControlReassembler,
  encodeDpUnit,
  encodeRequest,
  encodeTlv,
  fragmentControlPacket,
  parseDpUnits,
  parseDpSetResult,
  parseLogicalPacket,
  parseTlvs,
  parseV3Advertisement,
  resolveV3GattProfile,
  shortUuid,
  splitResultBody,
  utf8ToBytes,
} = require('../src/utils/v3Protocol');

test('parses the V3 FF00 service-data advertisement', () => {
  const advertisement =
    '020106030200ff121600ff30' +
    '414947303031' +
    'AABBCCDDEEFF' +
    '01' +
    '64';
  assert.deepEqual(parseV3Advertisement(advertisement), {
    protocolVersion: 0x30,
    pid: 'AIG001',
    deviceId: 'AABBCCDDEEFF',
    status: 1,
    battery: 100,
    bound: true,
  });
});

test('normalizes short and full Bluetooth UUID forms', () => {
  assert.equal(shortUuid('FF02'), 'ff02');
  assert.equal(
    shortUuid('0000FF02-0000-1000-8000-00805F9B34FB'),
    'ff02',
  );
});

test('resolves V3 GATT from platform UUIDs and both characteristic keys', () => {
  const fullProfile = resolveV3GattProfile([
    {
      uuid: '0000FF00-0000-1000-8000-00805F9B34FB',
      chacs: [{uuid: 'FF01'}, {uuid: 'FF02'}],
    },
  ]);
  assert.equal(fullProfile.ready, true);
  assert.equal(fullProfile.ctrlRxUuid, 'FF02');

  const stringProfile = resolveV3GattProfile(
    JSON.stringify([
      {
        uuid: 'FF00',
        characteristics: [{uuid: 'FF01'}, {uuid: 'FF02'}],
      },
    ]),
  );
  assert.equal(stringProfile.ready, true);
  assert.equal(stringProfile.serviceUuid, 'FF00');
});

test('fragments and reassembles a CTRL logical packet at MTU 23', () => {
  const body = encodeTlv(1, Uint8Array.from({length: 60}, (_, index) => index));
  const logical = encodeRequest(COMMAND.CAPABILITY, 7, body);
  const fragments = fragmentControlPacket(logical, 23, 11);
  const reassembler = createControlReassembler();
  let rebuilt = null;
  fragments.forEach(fragment => {
    rebuilt = reassembler.push(fragment) || rebuilt;
  });
  assert.ok(fragments.length > 1);
  assert.deepEqual(Array.from(rebuilt), Array.from(logical));
  const packet = parseLogicalPacket(rebuilt);
  assert.equal(packet.version, 3);
  assert.equal(packet.type, MESSAGE_TYPE.REQ);
  assert.equal(packet.command, COMMAND.CAPABILITY);
  assert.equal(packet.sequence, 7);
});

test('encodes and decodes AP DP units', () => {
  const bytes = concatBytes(
    encodeDpUnit(33, DP_TYPE.ENUM, [2]),
    encodeDpUnit(34, DP_TYPE.STRING, utf8ToBytes('AIG_A1B2C3')),
    encodeDpUnit(35, DP_TYPE.STRING, utf8ToBytes('12345678')),
    encodeDpUnit(
      36,
      DP_TYPE.STRING,
      utf8ToBytes('http://192.168.169.1:80'),
    ),
  );
  const units = parseDpUnits(bytes);
  assert.equal(units[0].value, 2);
  assert.equal(units[1].value, 'AIG_A1B2C3');
  assert.equal(units[2].value, '12345678');
  assert.equal(units[3].value, 'http://192.168.169.1:80');
});

test('separates T_RESULT from response TLVs', () => {
  const body = concatBytes(encodeTlv(0, [0]), encodeTlv(1, [0x03, 0x00]));
  const response = splitResultBody(body);
  assert.equal(response.result, 0);
  const tlvs = parseTlvs(response.remaining);
  assert.deepEqual(Array.from(tlvs[0].value), [0x03, 0x00]);
});

test('parses per-DP failures from a partial DP_SET response', () => {
  const body = concatBytes(
    encodeTlv(0x00, [0x0b]),
    encodeTlv(0x01, [66, 0x07]),
    encodeTlv(0x01, [12, 0x08]),
  );
  assert.deepEqual(parseDpSetResult(body), {
    result: 0x0b,
    remaining: body.slice(4),
    failures: [
      {id: 66, errorCode: 0x07},
      {id: 12, errorCode: 0x08},
    ],
  });
});

test('drops an out-of-sequence fragment context', () => {
  const logical = encodeRequest(
    COMMAND.DEVICE_INFO,
    1,
    Uint8Array.from({length: 40}, () => 1),
  );
  const fragments = fragmentControlPacket(logical, 23, 3);
  const reassembler = createControlReassembler();
  assert.equal(reassembler.push(fragments[0]), null);
  const outOfSequenceFragment = fragments[2];
  assert.equal(reassembler.push(outOfSequenceFragment), null);
  assert.equal(reassembler.push(fragments[1]), null);
});
