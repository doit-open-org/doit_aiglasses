const test = require('node:test');
const assert = require('node:assert/strict');
const {
  OPUS_PACKET_BYTES,
  createFixedOpusMuxer,
} = require('../src/utils/opusOgg');
const {decodeBase64, encodeBase64} = require('../src/utils/audioBase64');

function samplePacket() {
  return Uint8Array.from([
    0x4b, 0x41, 0x17, 0x83, 0x11, 0xf5, 0x85, 0x72,
    0xb3, 0x6c, 0xbb, 0xb2, 0x6e, 0xb6, 0xc1, 0x10,
    0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

test('wraps the current glasses Opus profile in Ogg pages', () => {
  assert.equal(OPUS_PACKET_BYTES, 40);
  const muxer = createFixedOpusMuxer(0x12345678);
  const packet = samplePacket();
  const audio = new Uint8Array(packet.length * 2);
  audio.set(packet, 0);
  audio.set(packet, packet.length);
  const pages = muxer.muxChunk(audio, true);

  assert.equal(Buffer.from(muxer.headers).subarray(0, 4).toString(), 'OggS');
  assert.ok(Buffer.from(muxer.headers).includes(Buffer.from('OpusHead')));
  assert.ok(Buffer.from(muxer.headers).includes(Buffer.from('OpusTags')));
  assert.equal(Buffer.from(pages).subarray(0, 4).toString(), 'OggS');
  assert.equal(pages[5] & 4, 4);
  assert.equal(Math.round(muxer.durationSeconds * 48000), 1920 - 279);
});

test('rejects a truncated raw Opus packet', () => {
  const muxer = createFixedOpusMuxer(1);
  assert.throws(
    () => muxer.muxChunk(new Uint8Array(OPUS_PACKET_BYTES - 1), true),
    /DOCUMENT_OPUS_PACKET_SIZE_MISMATCH/,
  );
});

test('accepts another legal mono 20 ms Opus configuration', () => {
  const packet = samplePacket();
  packet[0] = 0x0b; // Configuration 1, mono, one frame with padding.
  const muxer = createFixedOpusMuxer(2);
  assert.doesNotThrow(() => muxer.muxChunk(packet, true));
});

test('rejects a legal Opus configuration with a non-20 ms duration', () => {
  const packet = samplePacket();
  packet[0] = 0x03; // Configuration 0 is 10 ms.
  const muxer = createFixedOpusMuxer(3);
  assert.throws(
    () => muxer.muxChunk(packet, true),
    /DOCUMENT_OPUS_INVALID_PACKET:0/,
  );
});

test('round-trips binary audio through the iOS Base64 workaround', () => {
  for (const size of [1, 2, 3, 40, 40960, 100003]) {
    const source = Uint8Array.from(
      {length: size},
      (_, index) => (index * 131 + 17) & 255,
    );
    assert.deepEqual(decodeBase64(encodeBase64(source)), source);
  }
});
