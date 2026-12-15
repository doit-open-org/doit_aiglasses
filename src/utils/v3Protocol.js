const UUIDS = Object.freeze({
  service: '0000ff00-0000-1000-8000-00805f9b34fb',
  ctrlTx: '0000ff01-0000-1000-8000-00805f9b34fb',
  ctrlRx: '0000ff02-0000-1000-8000-00805f9b34fb',
});

const COMMAND = Object.freeze({
  DEVICE_INFO: 0x01,
  GET_JD_IDENTITY: 0x05,
  CAPABILITY: 0x02,
  BIND: 0x10,
  AUTH: 0x11,
  DP_SET: 0x20,
  DP_GET: 0x21,
  DP_REPORT: 0x22,
  EVENT: 0x60,
});

const MESSAGE_TYPE = Object.freeze({REQ: 0x0, RSP: 0x1, NTF: 0x2});
const FRAGMENT_FLAG = Object.freeze({
  MIDDLE: 0b00,
  FIRST: 0b01,
  LAST: 0b10,
  SOLO: 0b11,
});
const DP_TYPE = Object.freeze({
  RAW: 0x00,
  BOOL: 0x01,
  INT: 0x02,
  ENUM: 0x03,
  STRING: 0x04,
  BITMAP: 0x05,
});
const RESULT = Object.freeze({OK: 0x00});

function shortUuid(value) {
  if (!value) return '';
  const normalized = String(value).toLowerCase().replace(/-/g, '');
  return normalized.length >= 8
    ? normalized.slice(4, 8)
    : normalized.slice(-4);
}

function resolveV3GattProfile(value) {
  let services = value;
  if (typeof services === 'string') {
    try {
      services = JSON.parse(services);
    } catch (_) {
      services = [];
    }
  }
  if (!Array.isArray(services)) services = [];
  const service = services.find(item => shortUuid(item?.uuid) === 'ff00');
  const characteristics = Array.isArray(service?.chacs)
    ? service.chacs
    : Array.isArray(service?.characteristics)
    ? service.characteristics
    : [];
  const ctrlTx = characteristics.find(item => shortUuid(item?.uuid) === 'ff01');
  const ctrlRx = characteristics.find(item => shortUuid(item?.uuid) === 'ff02');
  return {
    ready: Boolean(service && ctrlTx && ctrlRx),
    serviceUuid: service?.uuid || UUIDS.service,
    ctrlTxUuid: ctrlTx?.uuid || UUIDS.ctrlTx,
    ctrlRxUuid: ctrlRx?.uuid || UUIDS.ctrlRx,
    ctrlRxNotifying: ctrlRx?.isNotifying === true,
    missing: [
      !service ? 'FF00' : '',
      !ctrlTx ? 'FF01' : '',
      !ctrlRx ? 'FF02' : '',
    ].filter(Boolean),
    observedServices: services.map(item => String(item?.uuid || '')),
    observedCharacteristics: characteristics.map(item =>
      String(item?.uuid || ''),
    ),
  };
}

function concatBytes(...parts) {
  const arrays = parts.map(part =>
    part instanceof Uint8Array ? part : Uint8Array.from(part || []),
  );
  const total = arrays.reduce((sum, item) => sum + item.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  arrays.forEach(item => {
    output.set(item, offset);
    offset += item.length;
  });
  return output;
}

function bytesToHex(value) {
  return Array.from(value || [], byte =>
    Number(byte).toString(16).padStart(2, '0'),
  ).join('');
}

function hexToBytes(value) {
  const clean = String(value || '').replace(/[^0-9a-f]/gi, '');
  if (clean.length % 2 !== 0) {
    throw new Error('INVALID_HEX');
  }
  const output = new Uint8Array(clean.length / 2);
  for (let index = 0; index < output.length; index += 1) {
    output[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  return output;
}

function utf8ToBytes(value) {
  const output = [];
  for (const character of String(value || '')) {
    const code = character.codePointAt(0);
    if (code <= 0x7f) {
      output.push(code);
    } else if (code <= 0x7ff) {
      output.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      output.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      output.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(output);
}

function bytesToUtf8(value) {
  const bytes = Array.from(value || []);
  let output = '';
  for (let index = 0; index < bytes.length; ) {
    const first = bytes[index++];
    let code;
    if (first < 0x80) {
      code = first;
    } else if ((first & 0xe0) === 0xc0 && index < bytes.length) {
      code = ((first & 0x1f) << 6) | (bytes[index++] & 0x3f);
    } else if ((first & 0xf0) === 0xe0 && index + 1 < bytes.length) {
      code =
        ((first & 0x0f) << 12) |
        ((bytes[index++] & 0x3f) << 6) |
        (bytes[index++] & 0x3f);
    } else if ((first & 0xf8) === 0xf0 && index + 2 < bytes.length) {
      code =
        ((first & 0x07) << 18) |
        ((bytes[index++] & 0x3f) << 12) |
        ((bytes[index++] & 0x3f) << 6) |
        (bytes[index++] & 0x3f);
    } else {
      code = 0xfffd;
    }
    output += String.fromCodePoint(code);
  }
  return output;
}

function uint16Bytes(value) {
  return Uint8Array.from([(value >>> 8) & 0xff, value & 0xff]);
}

function readUint16(bytes, offset = 0) {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function encodeTlv(tag, value) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  return concatBytes([tag], uint16Bytes(bytes.length), bytes);
}

function parseTlvs(value, startOffset = 0) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  const tlvs = [];
  let offset = startOffset;
  while (offset < bytes.length) {
    if (offset + 3 > bytes.length) throw new Error('INVALID_TLV');
    const tag = bytes[offset];
    const length = readUint16(bytes, offset + 1);
    const end = offset + 3 + length;
    if (end > bytes.length) throw new Error('INVALID_TLV');
    tlvs.push({tag, value: bytes.slice(offset + 3, end)});
    offset = end;
  }
  return tlvs;
}

function firstTlv(tlvs, tag) {
  return tlvs.find(item => item.tag === tag)?.value;
}

function encodeRequest(command, sequence, body = new Uint8Array()) {
  return concatBytes(
    [(3 << 4) | MESSAGE_TYPE.REQ, command & 0xff, sequence & 0xff],
    body,
  );
}

function parseLogicalPacket(value) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  if (bytes.length < 3) throw new Error('INVALID_LOGICAL_PACKET');
  return {
    version: bytes[0] >> 4,
    type: bytes[0] & 0x0f,
    command: bytes[1],
    sequence: bytes[2],
    body: bytes.slice(3),
  };
}

function fragmentControlPacket(value, mtu, packetId) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  const payloadSize = Math.max(1, Number(mtu || 23) - 3 - 2);
  const id = packetId & 0x3f;
  if (bytes.length <= payloadSize) {
    return [concatBytes([(FRAGMENT_FLAG.SOLO << 6) | id, 0], bytes)];
  }
  const fragments = [];
  let offset = 0;
  let sequence = 0;
  while (offset < bytes.length) {
    const end = Math.min(bytes.length, offset + payloadSize);
    const flag =
      offset === 0
        ? FRAGMENT_FLAG.FIRST
        : end === bytes.length
        ? FRAGMENT_FLAG.LAST
        : FRAGMENT_FLAG.MIDDLE;
    fragments.push(
      concatBytes([(flag << 6) | id, sequence & 0xff], bytes.slice(offset, end)),
    );
    sequence += 1;
    offset = end;
  }
  return fragments;
}

function createControlReassembler(timeoutMs = 5000) {
  let context = null;
  return {
    reset() {
      context = null;
    },
    push(value, now = Date.now()) {
      const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
      if (bytes.length < 2) return null;
      if (context && now - context.startedAt > timeoutMs) context = null;
      const flag = bytes[0] >> 6;
      const packetId = bytes[0] & 0x3f;
      const fragmentSequence = bytes[1];
      const payload = bytes.slice(2);
      if (flag === FRAGMENT_FLAG.SOLO) {
        context = null;
        return fragmentSequence === 0 ? payload : null;
      }
      if (flag === FRAGMENT_FLAG.FIRST) {
        if (fragmentSequence !== 0) {
          context = null;
          return null;
        }
        context = {packetId, nextSequence: 1, parts: [payload], startedAt: now};
        return null;
      }
      if (
        !context ||
        context.packetId !== packetId ||
        context.nextSequence !== fragmentSequence
      ) {
        context = null;
        return null;
      }
      context.parts.push(payload);
      context.nextSequence += 1;
      if (flag === FRAGMENT_FLAG.LAST) {
        const output = concatBytes(...context.parts);
        context = null;
        return output;
      }
      return null;
    },
  };
}

function splitResultBody(body) {
  const bytes = body instanceof Uint8Array ? body : Uint8Array.from(body || []);
  if (bytes.length < 4 || bytes[0] !== 0x00) {
    throw new Error('MISSING_RESULT');
  }
  const length = readUint16(bytes, 1);
  if (length !== 1 || bytes.length < 4) throw new Error('INVALID_RESULT');
  return {result: bytes[3], remaining: bytes.slice(4)};
}

function parseDpSetResult(body) {
  const response = splitResultBody(body);
  let failures = [];
  if (response.remaining.length) {
    failures = parseTlvs(response.remaining)
      .filter(item => item.tag === 0x01 && item.value.length >= 2)
      .map(item => ({id: item.value[0], errorCode: item.value[1]}));
  }
  return {...response, failures};
}

function encodeDpUnit(id, type, value) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  return concatBytes([id & 0xff, type & 0xff], uint16Bytes(bytes.length), bytes);
}

function parseDpUnits(value) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  const units = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) throw new Error('INVALID_DP');
    const id = bytes[offset];
    const type = bytes[offset + 1];
    const length = readUint16(bytes, offset + 2);
    const end = offset + 4 + length;
    if (end > bytes.length) throw new Error('INVALID_DP');
    const raw = bytes.slice(offset + 4, end);
    let decoded = raw;
    if (type === DP_TYPE.BOOL || type === DP_TYPE.ENUM) decoded = raw[0];
    if (type === DP_TYPE.STRING) decoded = bytesToUtf8(raw);
    if (type === DP_TYPE.INT && raw.length === 4) {
      const unsigned =
        ((raw[0] << 24) | (raw[1] << 16) | (raw[2] << 8) | raw[3]) >>> 0;
      decoded = unsigned > 0x7fffffff ? unsigned - 0x100000000 : unsigned;
    }
    units.push({id, type, value: decoded, raw});
    offset = end;
  }
  return units;
}

function parseV3Advertisement(value) {
  const bytes = typeof value === 'string' ? hexToBytes(value) : value;
  if (!bytes || bytes.length === 0) return null;
  for (let offset = 0; offset < bytes.length; ) {
    const length = bytes[offset];
    if (length === 0) break;
    const end = offset + 1 + length;
    if (end > bytes.length) break;
    const type = bytes[offset + 1];
    const data = bytes.slice(offset + 2, end);
    if (
      type === 0x16 &&
      data.length >= 17 &&
      data[0] === 0x00 &&
      data[1] === 0xff &&
      data[2] === 0x30
    ) {
      return {
        protocolVersion: data[2],
        pid: bytesToUtf8(data.slice(3, 9)),
        deviceId: bytesToHex(data.slice(9, 15)).toUpperCase(),
        status: data[15],
        battery: data[16],
        bound: (data[15] & 0x01) !== 0,
      };
    }
    offset = end;
  }
  return null;
}

module.exports = {
  COMMAND,
  DP_TYPE,
  MESSAGE_TYPE,
  RESULT,
  UUIDS,
  bytesToHex,
  bytesToUtf8,
  concatBytes,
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
};
