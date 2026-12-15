const alphabet =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes) {
  const parts = [];
  let block = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const value =
      (bytes[index] << 16) |
      ((bytes[index + 1] || 0) << 8) |
      (bytes[index + 2] || 0);
    block +=
      alphabet[(value >>> 18) & 63] +
      alphabet[(value >>> 12) & 63] +
      (index + 1 < bytes.length ? alphabet[(value >>> 6) & 63] : '=') +
      (index + 2 < bytes.length ? alphabet[value & 63] : '=');
    if (block.length >= 8192) {
      parts.push(block);
      block = '';
    }
  }
  parts.push(block);
  return parts.join('');
}

function decodeBase64(value) {
  const text = String(value).replace(/\s/g, '');
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    throw new Error('DOCUMENT_INVALID_BASE64');
  }
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const result = new Uint8Array((text.length / 4) * 3 - padding);
  let position = 0;
  for (let index = 0; index < text.length; index += 4) {
    const value =
      (alphabet.indexOf(text[index]) << 18) |
      (alphabet.indexOf(text[index + 1]) << 12) |
      ((text[index + 2] === '=' ? 0 : alphabet.indexOf(text[index + 2])) << 6) |
      (text[index + 3] === '=' ? 0 : alphabet.indexOf(text[index + 3]));
    result[position++] = (value >>> 16) & 255;
    if (position < result.length) result[position++] = (value >>> 8) & 255;
    if (position < result.length) result[position++] = value & 255;
  }
  return result;
}

module.exports = {decodeBase64, encodeBase64};
