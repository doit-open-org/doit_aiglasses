const test = require('node:test');
test('formats small recordings without rounding them to 0.0 MB', () => {
  const {formatFileSize} = require('../src/utils/protocol');
  const assertSize = require('node:assert/strict');
  assertSize.equal(formatFileSize(19840), '19.4 KB');
  assertSize.equal(formatFileSize(0), '0 B');
  assertSize.equal(formatFileSize(40), '40 B');
  assertSize.equal(formatFileSize(15269888), '14.6 MB');
  assertSize.equal(formatFileSize(undefined), '--');
});
const assert = require('node:assert/strict');
const {
  buildMediaUrl,
  getMediaKind,
  getMediaTimestampKey,
  parseMediaList,
  parseQuery,
  safeLocalFileName,
  sortMediaFiles,
} = require('../src/utils/protocol');

test('parses and de-duplicates the device media list', () => {
  assert.deepEqual(
    parseMediaList('IMG_1.JPG\r\nVID_2.AVI\nIMG_1.JPG\n\n'),
    ['IMG_1.JPG', 'VID_2.AVI'],
  );
});

test('rejects path traversal from the device list', () => {
  assert.deepEqual(parseMediaList('../secret\nfolder/file.jpg\nOK.JPG'), [
    'OK.JPG',
  ]);
});

test('builds an encoded media URL', () => {
  assert.equal(
    buildMediaUrl('http://192.168.169.1:80', 'IMG 1.JPG'),
    'http://192.168.169.1:80/files/IMG%201.JPG',
  );
});

test('classifies supported media extensions case-insensitively', () => {
  assert.equal(getMediaKind('A.JPG'), 'image');
  assert.equal(getMediaKind('B.avi'), 'video');
  assert.equal(getMediaKind('C.opus'), 'audio');
});

test('sorts media by captured timestamp newest first', () => {
  assert.equal(getMediaTimestampKey('VID_20260822102044.AVI'), '20260822102044');
  assert.deepEqual(
    sortMediaFiles([
      'misc-2.jpg',
      'IMG_20260821102044.JPG',
      'VID_20260822102044.AVI',
      'misc-10.jpg',
    ]),
    [
      'VID_20260822102044.AVI',
      'IMG_20260821102044.JPG',
      'misc-10.jpg',
      'misc-2.jpg',
    ],
  );
});

test('normalizes a local Unicode file name', () => {
  assert.equal(safeLocalFileName('照片 1.JPG'), '___1.JPG');
});

test('reads host launch parameters', () => {
  assert.deepEqual(parseQuery('deviceId=abc%20123&lang=zh-CN'), {
    deviceId: 'abc 123',
    lang: 'zh-CN',
  });
});
