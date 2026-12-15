const OPUS_PACKET_BYTES = 40;
const OPUS_FRAME_SAMPLES_48K = 960;
const OPUS_PRE_SKIP_48K = 279;
const OPUS_INPUT_SAMPLE_RATE = 16000;

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let crc = index << 24;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc << 1) ^ (crc & 0x80000000 ? 0x04c11db7 : 0);
  }
  crcTable[index] = crc >>> 0;
}

function concat(parts) {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  parts.forEach(part => {
    result.set(part, offset);
    offset += part.length;
  });
  return result;
}

function ascii(text) {
  return Uint8Array.from(text, character => character.charCodeAt(0));
}

function makePage(packets, serial, sequence, granule, flags) {
  const lacing = [];
  packets.forEach(packet => {
    let remaining = packet.length;
    while (remaining >= 255) {
      lacing.push(255);
      remaining -= 255;
    }
    lacing.push(remaining);
  });
  if (lacing.length > 255) throw new Error('DOCUMENT_OPUS_PAGE_TOO_LARGE');

  const header = new Uint8Array(27 + lacing.length);
  const headerView = new DataView(header.buffer);
  header.set(ascii('OggS'));
  header[5] = flags;
  headerView.setUint32(6, granule >>> 0, true);
  headerView.setUint32(10, Math.floor(granule / 0x100000000), true);
  headerView.setUint32(14, serial, true);
  headerView.setUint32(18, sequence, true);
  header[26] = lacing.length;
  header.set(lacing, 27);

  const page = concat([header, ...packets]);
  let crc = 0;
  for (const byte of page) {
    crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ byte) & 255]) >>> 0;
  }
  new DataView(page.buffer).setUint32(22, crc, true);
  return page;
}

function validatePacket(packet, index) {
  const invalid = () => {
    throw new Error(`DOCUMENT_OPUS_INVALID_PACKET:${index}`);
  };
  if (!packet.length || (packet[0] & 0x04) !== 0) invalid();

  const configuration = packet[0] >>> 3;
  const frameSamples =
    configuration < 12
      ? [480, 960, 1920, 2880][configuration % 4]
      : configuration < 16
      ? [480, 960][configuration % 2]
      : [120, 240, 480, 960][configuration % 4];
  if (frameSamples !== OPUS_FRAME_SAMPLES_48K) invalid();

  const code = packet[0] & 3;
  let offset = 1;
  let padding = 0;
  if (code === 3) {
    if (packet.length < 2 || (packet[1] & 0x3f) !== 1) invalid();
    offset = 2;
    if (packet[1] & 0x40) {
      let value;
      do {
        if (offset >= packet.length) invalid();
        value = packet[offset++];
        padding += value === 255 ? 254 : value;
      } while (value === 255);
    }
  } else if (code !== 0) {
    invalid();
  }
  const frameBytes = packet.length - offset - padding;
  if (frameBytes < 0 || frameBytes > 1275) invalid();
}

function createFixedOpusMuxer(
  serial = (Math.random() * 0x100000000) >>> 0,
) {
  const head = new Uint8Array(19);
  const headView = new DataView(head.buffer);
  head.set(ascii('OpusHead'));
  head[8] = 1;
  head[9] = 1;
  headView.setUint16(10, OPUS_PRE_SKIP_48K, true);
  headView.setUint32(12, OPUS_INPUT_SAMPLE_RATE, true);

  const vendor = ascii('CozyLife RN');
  const tags = new Uint8Array(16 + vendor.length);
  tags.set(ascii('OpusTags'));
  new DataView(tags.buffer).setUint32(8, vendor.length, true);
  tags.set(vendor, 12);

  const headers = concat([
    makePage([head], serial, 0, 0, 2),
    makePage([tags], serial, 1, 0, 0),
  ]);
  let sequence = 2;
  let packetCount = 0;
  let closed = false;

  return {
    headers,
    muxChunk(bytes, final = false) {
      if (closed) throw new Error('DOCUMENT_OPUS_STREAM_CLOSED');
      if (
        !(bytes instanceof Uint8Array) ||
        !bytes.length ||
        bytes.length % OPUS_PACKET_BYTES !== 0
      ) {
        throw new Error('DOCUMENT_OPUS_PACKET_SIZE_MISMATCH');
      }
      for (let offset = 0; offset < bytes.length; offset += OPUS_PACKET_BYTES) {
        validatePacket(
          bytes.subarray(offset, offset + OPUS_PACKET_BYTES),
          packetCount + offset / OPUS_PACKET_BYTES,
        );
      }

      const pages = [];
      for (let offset = 0; offset < bytes.length; ) {
        const packets = [];
        for (let index = 0; index < 50 && offset < bytes.length; index += 1) {
          packets.push(bytes.subarray(offset, offset + OPUS_PACKET_BYTES));
          offset += OPUS_PACKET_BYTES;
        }
        packetCount += packets.length;
        pages.push(
          makePage(
            packets,
            serial,
            sequence++,
            packetCount * OPUS_FRAME_SAMPLES_48K,
            final && offset === bytes.length ? 4 : 0,
          ),
        );
      }
      closed = final;
      return concat(pages);
    },
    get durationSeconds() {
      return Math.max(
        0,
        (packetCount * OPUS_FRAME_SAMPLES_48K - OPUS_PRE_SKIP_48K) / 48000,
      );
    },
  };
}

module.exports = {
  OPUS_PACKET_BYTES,
  createFixedOpusMuxer,
};
