const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildMediaUrl,
  getMediaKind,
  parseMediaList,
  parseQuery,
  safeLocalFileName,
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

test('normalizes a local Unicode file name', () => {
  assert.equal(safeLocalFileName('照片 1.JPG'), '___1.JPG');
});

test('reads host launch parameters', () => {
  assert.deepEqual(parseQuery('deviceId=abc%20123&lang=zh-CN'), {
    deviceId: 'abc 123',
    lang: 'zh-CN',
  });
});
