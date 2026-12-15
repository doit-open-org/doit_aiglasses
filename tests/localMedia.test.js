const test = require('node:test');
const assert = require('node:assert/strict');
const {createLocalMediaStore} = require('../src/services/localMedia');
function environment() {
  const files = new Map([['/downloads/photo.jpg', 42], ['/downloads/video.mp4', 84]]);
  const cache = new Map();
  const fs = {
    DocumentDirectoryPath: '/app', mkdir: async () => {}, exists: async path => files.has(path),
    copyFile: async (source, path) => { if (!files.has(source)) throw Error('missing'); files.set(path, files.get(source)); },
    stat: async path => ({size: files.get(path)}),
    moveFile: async (source, path) => { files.set(path, files.get(source)); files.delete(source); },
    unlink: async path => files.delete(path),
  };
  const storage = {getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value)};
  return {files, cache, fs, storage, make: scope => createLocalMediaStore({fs, storage, scope})};
}
test('retained media survives download-source cleanup and reconstructs after reopen', async () => {
  const e = environment();
  const row = await e.make('u:d').retain({path: '/downloads/photo.jpg', size: 42}, 'photo.jpg');
  e.files.delete('/downloads/photo.jpg');
  assert.equal((await e.make('u:d').list())[0].path, row.path);
  assert.equal((await e.make('other:d').list()).length, 0);
  e.files.delete(row.path);
  assert.equal((await e.make('u:d').list()).length, 0);
});
test('concurrent imports preserve both index entries and repeat import reuses local entry', async () => {
  const e = environment(), store = e.make('u:d');
  await Promise.all([store.retain({path: '/downloads/photo.jpg', size: 42}, 'photo.jpg'),
    store.retain({path: '/downloads/video.mp4', size: 84}, 'video.mp4')]);
  const first = await store.list();
  assert.equal(first.length, 2);
  const repeat = await store.retain({path: '/downloads/photo.jpg', size: 42}, 'photo.jpg');
  assert.equal((await store.list()).length, 2);
  assert.equal(repeat.id, first.find(row => row.fileName === 'photo.jpg').id);
});
test('incomplete copy is cleaned up and never indexed', async () => {
  const e = environment();
  await assert.rejects(e.make('u:d').retain({path: '/downloads/photo.jpg', size: 999}, 'photo.jpg'), {code: 'LOCAL_MEDIA_SAVE_FAILED'});
  assert.equal(e.cache.size, 0);
  assert.equal([...e.files.keys()].some(path => path.includes('GlassesLibrary')), false);
});
test('local file names from corrupted index cannot traverse outside the library', async () => {
  const e = environment();
  e.cache.set('glasses_media_v1:u%3Ad', JSON.stringify([{localName: '../../secret.jpg'}]));
  assert.deepEqual(await e.make('u:d').list(), []);
});
