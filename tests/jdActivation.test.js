const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const identityTools = require('../src/services/jdIdentity');
const {createJdActivation} = require('../src/services/jdActivation');
const identity = identityTools.validateJdIdentity({
  clientId: '12345678-1234-1234-1234-123456789abc',
  deviceId: '12345678060504030201', deviceKey: '1'.repeat(32),
  product: 'glasses', fwVer: '1.0', language: 'zh-CN',
});

function loadAccount(request, language = 'en-US') {
  const source = fs.readFileSync(require.resolve('../src/services/jdAccount.js'), 'utf8')
    .replace(/import[^;]+;/g, '').replace(/export /g, '');
  class FormDataStub { constructor() { this.parts = []; } append(...part) { this.parts.push(part); } }
  const context = vm.createContext({...identityTools, Buffer, AbortController, setTimeout, clearTimeout, FormData: FormDataStub});
  vm.runInContext(source + '\nthis.Account = JdAccount;', context);
  return new context.Account({managementToken: "test-management-token", request, hostUid: 'app-user', language});
}

test('JD sends the selected language on queries, JSON writes and avatar uploads', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const account = loadAccount(options => {
      assert.equal(options.header['Accept-Language'], language);
      if (options.multipart) {
        assert.equal(options.data.parts.find(([name]) => name === 'language')[1], language);
        assert.equal(options.header['content-type'], undefined);
      } else if (options.method === 'GET' || options.method === 'DELETE') {
        assert.equal(new URL(options.url).searchParams.get('language'), language);
        assert.equal(options.data, undefined);
      } else {
        assert.equal(options.data.language, language);
      }
      const data = options.url.includes('mytoken') ? {token: 'test', user_id: 123} : 'https://example.com/avatar.jpg';
      options.success({statusCode: 200, data: {code: 200, data}});
    }, language);
    const scope = account._scope();
    await account._call('GET', '/api/role/list', scope, {query: {user_id: 123}});
    await account._call('DELETE', '/api/role/1', scope);
    await account._call('PUT', '/api/role', scope, {data: {id: 1}});
    await account.uploadRoleAvatar({uri: 'file:///avatar.jpg'});
  }
});

test('JD activation uses the App uid for login, internal user id for activation and device-provided identity', async () => {
  const sent = [];
  const account = loadAccount(options => {
    sent.push(options);
    const url = new URL(options.url);
    let data;
    if (url.pathname === '/api/user/get_mytoken/allow') {
      assert.equal(options.data.phone, 'app-user');
      data = {code: 200, data: {token: 'test-token', user_id: 123}};
    } else if (url.pathname === '/api/ota') {
      assert.equal(options.header['CL-Device-Key'], identity.deviceKey);
      assert.equal(options.header['Device-Id'], '06:05:04:03:02:01');
      assert.equal(options.data.uuid, identity.clientId);
      assert.equal(options.data.application.elf_sha256, '701n');
      assert.equal(options.data.board.type, 'ble-pan');
      assert.equal(options.data.board.name, '7014-LCD');
      assert.equal(options.data.chip_model_name, '7014');
      data = {activation: {code: 'test-code'}};
    } else if (url.pathname === '/api/ota/code_activate') {
      assert.equal(url.searchParams.get('user_id'), '123');
      assert.equal(url.searchParams.get('code'), 'test-code');
      data = {code: 200};
    } else throw new Error('Unexpected endpoint');
    queueMicrotask(() => options.success({statusCode: 200, data}));
  });
  assert.equal(await account.bind(identity), 'activated');
  assert.equal(sent.length, 3);
});

test('activation caches only success, retries failures and skips the same account after success', async () => {
  const cache = new Map();
  let attempts = 0;
  const account = {
    context: () => ({hostUid: 'app-user'}),
    guard: (_context, current) => { if (!current()) throw new Error('STALE'); },
    bind: async () => { if (++attempts === 1) throw new Error('offline'); return 'activated'; },
  };
  const activation = createJdActivation({account, getIdentity: async () => identity,
    storage: {getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value),
      removeItem: key => cache.delete(key)}, language: 'zh-CN'});
  await assert.rejects(activation.run(() => true), /offline/);
  assert.equal(cache.size, 0);
  assert.equal(await activation.run(() => true), 'activated');
  assert.equal(await activation.run(() => true), 'cached');
  assert.equal(attempts, 2);
  assert.equal(JSON.stringify([...cache]).includes(identity.deviceKey), false);
});

test('bajipanel transfer deletes by AI MAC with management credentials and activates with user credentials', async () => {
  let deleted = false;
  let activated = false;
  const account = loadAccount(options => {
    const url = new URL(options.url);
    let data;
    if (url.pathname === '/api/user/get_mytoken/allow') {
      data = {code: 200, data: {token: 'test-user-token', user_id: 123}};
    } else if (url.pathname === '/api/ota') {
      assert.ok(options.header['Product-Id']);
      assert.ok(options.header['Role-Id']);
      data = deleted ? {activation: {code: 'fresh-code'}} : {bot_id: 'old-bot'};
    } else if (url.pathname.startsWith('/api/device/info/')) {
      data = {code: 200, data: {id: 9, user_id: 456, mac: identity.aiMac}};
    } else if (url.pathname.startsWith('/api/device/mac/')) {
      assert.equal(options.method, 'DELETE');
      assert.equal(decodeURIComponent(url.pathname.split('/').pop()), identity.aiMac);
      assert.ok(options.header.token && options.header.token !== 'test-user-token');
      deleted = true;
      data = {code: 200};
    } else if (url.pathname === '/api/ota/code_activate') {
      assert.equal(options.header.token, 'test-user-token');
      assert.equal(url.searchParams.get('user_id'), '123');
      assert.equal(url.searchParams.get('code'), 'fresh-code');
      activated = true;
      data = {code: 200};
    } else throw new Error('Unexpected endpoint');
    queueMicrotask(() => options.success({statusCode: 200, data}));
  });
  assert.equal(await account.bind(identity), 'activated');
  assert.equal(deleted && activated, true);
});

test('disconnect during activation does not store a success marker', async () => {
  let current = true;
  const cache = new Map();
  const activation = createJdActivation({
    account: {context: () => ({hostUid: 'u'}),
      guard: (_context, check) => { if (!check()) throw new Error('STALE'); },
      bind: async () => { current = false; return 'activated'; }},
    getIdentity: async () => identity, language: 'zh-CN',
    storage: {getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value),
      removeItem: key => cache.delete(key)},
  });
  await assert.rejects(activation.run(() => current), /STALE/);
  assert.equal(cache.size, 0);
});

test('malformed or missing identity fails without substituting a BLE key or UUID', () => {
  assert.throws(() => identityTools.validateJdIdentity({}), {code: 'JD_IDENTITY_INVALID'});
  assert.throws(() => identityTools.validateJdIdentity({...identity, deviceId: '010203040506'}),
    {code: 'JD_IDENTITY_INVALID'});
});

test('JD roles use user credentials, filter other users and bind by bot id', async () => {
  let selected = 1;
  let deviceQueries = 0;
  let listQueries = 0;
  let currentQueries = 0;
  const account = loadAccount(options => {
    const url = new URL(options.url);
    let data;
    if (url.pathname === '/api/user/get_mytoken/allow') {
      data = {code: 200, data: {token: 'role-user-token', user_id: 123}};
    } else if (url.pathname.startsWith('/api/device/info/')) {
      deviceQueries += 1;
      data = {code: 200, data: {mac: identity.aiMac, bot_id: 'device-bot'}};
    } else {
      assert.equal(options.header.token, 'role-user-token');
      if (url.pathname === '/api/role/list') {
        listQueries += 1;
        assert.equal(url.searchParams.get('user_id'), '123');
        data = {code: 200, data: [
          {id: 1, name: 'General', is_general: true},
          {id: 2, name: 'Mine', user_id: 123},
          {id: 3, name: 'Someone else', user_id: 456},
        ]};
      } else if (url.pathname === '/api/role/bot/device-bot') {
        currentQueries += 1;
        data = {code: 200, data: {id: selected}};
      } else if (url.pathname === '/api/role/bind') {
        assert.equal(options.data.bot_id, 'device-bot');
        assert.equal(options.data.user_id, '123');
        selected = options.data.role_id;
        data = {code: 200, data: {id: selected}};
      } else throw new Error('Unexpected role endpoint');
    }
    queueMicrotask(() => options.success({statusCode: 200, data}));
  });
  const initial = await account.roleConfiguration(identity.aiMac);
  assert.deepEqual(Array.from(initial.roles, role => role.id), ['1', '2']);
  assert.equal(initial.currentCharacterId, '1');
  await account.bindRole(identity.aiMac, '2');
  assert.equal((await account.roleConfiguration(identity.aiMac)).currentCharacterId, '2');
  assert.equal(deviceQueries, 1);
  assert.equal(listQueries, 2);
  assert.equal(currentQueries, 2);
  account.clearBotCache();
  await account.roleConfiguration(identity.aiMac);
  assert.equal(deviceQueries, 2);
  account.configure({hostUid: 'new-account'});
  await account.roleConfiguration(identity.aiMac);
  assert.equal(deviceQueries, 3);
});

test('role studio loads catalogs, saves owned roles and uploads multipart avatars', async () => {
  const changes = [];
  const account = loadAccount(options => {
    const path = new URL(options.url).pathname;
    let data;
    if (path === '/api/user/get_mytoken/allow') {
      data = {code: 200, data: {token: 'studio-token', user_id: 123}};
    } else {
      assert.equal(options.header.token, 'studio-token');
      if (path === '/api/role/template/list') data = {code: 200, data: [{role_code: 'friend', role_name: 'Friend'}]};
      else if (path === '/api/role/timbre/list') data = {code: 200, data: [
        {timbreId: 7, voiceName: 'Warm', genderTag: 2},
        {timbreId: 8, voiceName: 'Disabled', userEnable: false},
      ]};
      else if (path === '/api/role/list') data = {code: 200, data: [
        {id: 2, user_id: 123, name: 'Mine'}, {id: 9, user_id: 456, name: 'Other'},
      ]};
      else if (path === '/api/role') {
        changes.push(options.method);
        assert.equal(options.data.name, 'My companion');
        assert.equal(options.data.role_code, 'friend');
        assert.equal(options.data.timbre_id, '7');
        assert.equal(options.data.user_id, '123');
        data = {code: 200, data: {id: 2}};
      } else if (path === '/api/role/2') {
        assert.equal(options.method, 'DELETE');
        changes.push('DELETE'); data = {code: 200};
      } else if (path === '/api/role/upload') {
        assert.equal(options.multipart, true);
        assert.equal(options.header['content-type'], undefined);
        assert.equal(options.data.parts[0][0], 'file');
        assert.equal(options.data.parts[0][1].uri, 'file:///test/avatar.jpg');
        data = {code: 200, data: 'https://jd.esp32.cn/role_icon/test.png'};
      } else throw new Error('Unexpected studio endpoint');
    }
    queueMicrotask(() => options.success({statusCode: 200, data}));
  });
  const catalogs = await account.roleCatalogs();
  assert.equal(catalogs.templates[0].value, 'friend');
  assert.equal(catalogs.voices.length, 1);
  assert.equal(catalogs.voices[0].value, '7');
  const draft = {name: ' My companion ', role_code: 'friend', timbre_id: '7'};
  await account.saveRole(draft);
  await account.saveRole({...draft, id: 2});
  await assert.rejects(account.saveRole({...draft, id: 9}), {code: 'JD_ROLE_NOT_OWNED'});
  await assert.rejects(account.deleteRole(9), {code: 'JD_ROLE_NOT_OWNED'});
  await account.deleteRole(2);
  assert.deepEqual(changes, ['POST', 'PUT', 'DELETE']);
  assert.equal(await account.uploadRoleAvatar({uri: 'file:///test/avatar.jpg'}), 'https://jd.esp32.cn/role_icon/test.png');
});

test('JD errors use AI-specific messages instead of glasses Wi-Fi instructions', () => {
  assert.equal(identityTools.jdErrorMessageKey('JD_ROLE_FAILED'), 'jdServiceRejected');
  assert.equal(identityTools.jdErrorMessageKey('JD_ROLE_UNAVAILABLE'), 'jdRoleUnavailable');
  assert.equal(identityTools.jdErrorMessageKey('JD_NETWORK'), 'jdInternetRequired');
  assert.equal(identityTools.jdErrorMessageKey('JD_REQUEST_TIMEOUT'), 'jdServiceTimeout');
});

test('bot identity requests coalesce and invalidated in-flight results cannot repopulate cache', async () => {
  let finish;
  let queries = 0;
  const account = loadAccount(options => {
    queries += 1;
    finish = () => options.success({statusCode: 200, data: {code: 200,
      data: {mac: identity.aiMac, bot_id: `bot-${queries}`}}});
  });
  const scope = {context: account.context(), isCurrent: () => true};
  const first = account._botId(identity.aiMac, scope);
  const second = account._botId(identity.aiMac, scope);
  assert.equal(queries, 1);
  account.clearBotCache();
  const rejected = Promise.all([
    assert.rejects(first, {code: 'JD_DEVICE_CHANGED'}),
    assert.rejects(second, {code: 'JD_DEVICE_CHANGED'}),
  ]);
  finish();
  await rejected;
  const next = account._botId(identity.aiMac, scope);
  assert.equal(queries, 2);
  finish();
  assert.equal(await next, 'bot-2');
  assert.equal(await account._botId(identity.aiMac, scope), 'bot-2');
  assert.equal(queries, 2);
});

test('missing server role reports unavailable with sanitized status details', async () => {
  const account = loadAccount(options => {
    const path = new URL(options.url).pathname;
    let data;
    if (path === '/api/user/get_mytoken/allow') data = {code: 200, data: {token: 'test-user-token', user_id: 123}};
    else if (path.startsWith('/api/device/info/')) data = {code: 200, data: {bot_id: 'bot', mac: identity.aiMac}};
    else if (path === '/api/role/bind') data = {code: 404, message: '\u89d2\u8272ID\u4e0d\u5b58\u5728'};
    else throw new Error('Unexpected endpoint');
    queueMicrotask(() => options.success({statusCode: 200, data}));
  });
  await assert.rejects(account.bindRole(identity.aiMac, 1), error => {
    assert.equal(error.code, 'JD_ROLE_UNAVAILABLE');
    assert.equal(error.details.status, 200);
    assert.equal(error.details.serverCode, 404);
    assert.equal(JSON.stringify(error.details).includes('token'), false);
    return true;
  });
});
