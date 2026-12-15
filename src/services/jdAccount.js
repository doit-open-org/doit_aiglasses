import { Buffer } from 'buffer';
import { otaBody, otaHeaders } from './jdIdentity';

export const JD_API_BASE = 'https://jd.esp32.cn';
// Glasses JD deployment configuration; never log management credentials.

const JD_PRODUCT_ID = '11727';
const JD_ROLE_ID = 'role_afb6fc6e8080072a9e73806253c5c89c';
export const JD_BIND_PROFILE = `${JD_PRODUCT_ID}|${JD_ROLE_ID}`;
const REQUEST_TIMEOUT_MS = 10000;
export const jdError = (code, message) => Object.assign(new Error(message), { code });
const okCode = data => data && (data.code == null || [0, 200].includes(Number(data.code)));
const successful = result => result.statusCode >= 200 && result.statusCode < 300 && okCode(result.data);
const missing = result => result.statusCode === 404 || Number(result.data?.code) === 404 || /not found/i.test(result.data?.message || '');
const scalar = value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
const innerId = data => {
  const value = data && (data.user_id ?? data.userId ?? data.id ?? data.user?.id);
  return scalar(value) && String(value) ? String(value) : null;
};

export function jdMac(value) {
  const compact = String(value || '').replace(/[:-]/g, '').toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(compact))
    throw jdError('JD_DEVICE_INVALID', '未获取到耳机的有效 AI 地址');
  return compact.match(/../g).join(':');
}

/** BLE display address -> AI address. Both representations are accepted. */
export const jdMacOf = bleMac => jdMac(bleMac).split(':').reverse().join(':');

export function jdHello(info) {
  const aiMac = info?.aiMac ? jdMac(info.aiMac) : jdMacOf(info?.mac);
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  if (
    typeof info?.deviceId !== 'string' ||
    !/^[0-9a-f]{20}$/i.test(info.deviceId) ||
    info.deviceId.slice(-12).toUpperCase() !== aiMac.replace(/:/g, '') ||
    !nonempty(info.clientId) ||
    !nonempty(info.deviceKey)
  )
    throw jdError('JD_DEVICE_INVALID', '耳机 AI 身份不完整，请重新连接');
  return { ...info, aiMac };
}

function jwtInner(token) {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    return innerId(JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')));
  } catch (_) {
    return null;
  }
}

/** Fetch adapter deliberately does not read quapi or host authentication tokens. */
export function jdRequest(options) {
  const controller = new AbortController();
  fetch(options.url, {
    method: options.method,
    headers: options.header,
    ...(options.data !== undefined ? { body: options.multipart ? options.data : JSON.stringify(options.data) } : {}),
    signal: controller.signal,
  }).then(async response => {
    const data = await response.json();
    options.success({ statusCode: response.status, data });
  }).catch(error => options.fail(error));
  return { abort: () => controller.abort() };
}

export class JdAccount {
  constructor({ managementToken = '', request = jdRequest, hostUid = '', language = 'en-US' } = {}) {
    this.managementToken = managementToken;
    this._request = request;
    this.language = language;
    this._context = { hostUid: '', revision: 0 };
    this._auth = null;
    this._authJobs = new Map();
    this._listeners = new Set();
    this._botIds = new Map();
    this._botJobs = new Map();
    this._botEpoch = 0;
    this.configure({ hostUid });
  }

  configure({ hostUid } = {}) {
    // The App uid is the JD phone verbatim. Never hash it or substitute quapi user.uid.
    const phone = scalar(hostUid) ? String(hostUid) : '';
    if (phone === this._context.hostUid) return this.context();
    this._context = { hostUid: phone, revision: this._context.revision + 1 };
    this._auth = null;
    this.clearBotCache();
    for (const listener of this._listeners) listener(this.context());
    return this.context();
  }

  context() { return { ...this._context }; }
  clearBotCache() {
    this._botEpoch += 1;
    this._botIds.clear();
    this._botJobs.clear();
  }

  async _botId(mac, scope) {
    this.guard(scope.context, scope.isCurrent);
    const key = jdMac(mac);
    if (this._botIds.has(key)) return this._botIds.get(key);
    let job = this._botJobs.get(key);
    if (!job) {
      const epoch = this._botEpoch;
      job = this.deviceInfo(key, scope).then(device => {
        this.guard(scope.context, scope.isCurrent);
        if (epoch !== this._botEpoch) throw jdError('JD_DEVICE_CHANGED', 'Device identity cache changed');
        if (!device?.bot_id) throw jdError('JD_NOT_ACTIVATED', 'JD device is not activated');
        this._botIds.set(key, device.bot_id);
        return device.bot_id;
      });
      this._botJobs.set(key, job);
    }
    try {
      const botId = await job;
      this.guard(scope.context, scope.isCurrent);
      return botId;
    } finally {
      if (this._botJobs.get(key) === job) this._botJobs.delete(key);
    }
  }
  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  guard(context = this._context, isCurrent = () => true) {
    if (context.revision !== this._context.revision || context.hostUid !== this._context.hostUid)
      throw jdError('JD_ACCOUNT_CHANGED', 'App 账号已变化，请重新连接耳机');
    if (!context.hostUid.trim())
      throw jdError('JD_HOST_UID_MISSING', '未获取到 App 用户 uid，无法准备京东账号');
    if (!isCurrent()) throw jdError('JD_DEVICE_CHANGED', '耳机连接已变化，已取消京东同步');
  }

  _scope(options = {}) {
    const context = options.context || this.context();
    const isCurrent = options.isCurrent || (() => true);
    this.guard(context, isCurrent);
    return { context, isCurrent };
  }

  async _requestResult(options, scope) {
    this.guard(scope.context, scope.isCurrent);
    let timer;
    try {
      const result = await new Promise((resolve, reject) => {
        let task;
        timer = setTimeout(() => {
          reject(jdError('JD_REQUEST_TIMEOUT', '京东请求超时，请稍后重试'));
          task?.abort?.();
        }, REQUEST_TIMEOUT_MS);
        task = this._request({
          ...options,
          timeout: REQUEST_TIMEOUT_MS,
          success: resolve,
          fail: error => reject(jdError('JD_NETWORK', error?.message || error?.errMsg || '京东请求失败，请稍后重试')),
        });
      });
      this.guard(scope.context, scope.isCurrent);
      return result;
    } catch (error) {
      this.guard(scope.context, scope.isCurrent);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  _call(method, path, scope, { data, query, auth, multipart = false } = {}) {
    if (method === 'GET' || method === 'DELETE') {
      query = {...query, language: this.language};
    } else if (!multipart) {
      data = {...data, language: this.language};
    }
    const suffix = query ? '?' + Object.entries(query).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&') : '';
    return this._requestResult({
      url: JD_API_BASE + path + suffix,
      method,
      header: { 'Accept-Language': this.language, ...(multipart ? {} : {'content-type': 'application/json'}), ...(auth ? { token: auth.token } : {}) },
      multipart,
      ...(data !== undefined ? { data } : {}),
    }, scope);
  }

  async token(force = false, options = {}) {
    const scope = this._scope(options);
    const { context } = scope;
    if (!force && this._auth?.revision === context.revision) return this._auth;
    let operation = this._authJobs.get(context.revision);
    if (!operation) {
      // Auth work is account-scoped, so one device being replaced cannot cancel another's login.
      const authScope = { context, isCurrent: () => true };
      operation = this._loadToken(authScope);
      this._authJobs.set(context.revision, operation);
      operation.finally(() => {
        if (this._authJobs.get(context.revision) === operation) this._authJobs.delete(context.revision);
      }).catch(() => {});
    }
    const auth = await operation;
    this.guard(context, scope.isCurrent);
    return auth;
  }

  async _loadToken(scope) {
    const phone = scope.context.hostUid;
    let result = await this._call('POST', '/api/user/get_mytoken/allow', scope, { data: { phone } });
    if (missing(result)) {
      const made = await this._call('POST', '/api/user', scope, { data: { phone, name: phone } });
      if (!successful(made)) throw jdError('JD_USER_CREATE_FAILED', '京东用户创建失败，请稍后重试');
      result = await this._call('POST', '/api/user/get_mytoken/allow', scope, { data: { phone } });
    }
    const data = result.data?.data ?? result.data;
    const token = typeof data === 'string' ? data : data?.token || data?.access_token || data?.accessToken;
    if (!successful(result) || typeof token !== 'string' || !token)
      throw jdError('JD_TOKEN_FAILED', '获取京东用户凭证失败，请稍后重试');
    let inner = innerId(data) ?? jwtInner(token);
    if (inner == null) {
      const user = await this._call('GET', '/api/user/' + encodeURIComponent(phone), scope, { auth: { token } });
      if (!successful(user)) throw jdError('JD_USER_LOOKUP_FAILED', '无法查询京东用户，请稍后重试');
      inner = innerId(user.data?.data ?? user.data);
    }
    if (inner == null) throw jdError('JD_USER_ID_MISSING', '京东未返回内部用户 id，无法激活设备');
    this.guard(scope.context);
    this._auth = { user: phone, token, inner, revision: scope.context.revision };
    return this._auth;
  }

  async _authed(method, path, scope, options = {}) {
    let auth = await this.token(false, scope);
    const call = () => this._call(method, path, scope, { ...options, query: typeof options.query === 'function' ? options.query(auth) : options.query, auth });
    let result = await call();
    if (result.statusCode === 401 || Number(result.data?.code) === 401) {
      auth = await this.token(true, scope);
      result = await call();
    }
    return result;
  }

  async deviceInfo(mac, options = {}) {
    const scope = this._scope(options);
    const expected = jdMac(mac);
    const result = await this._call('GET', '/api/device/info/' + encodeURIComponent(expected), scope);
    if (missing(result)) return null;
    if (!successful(result)) throw jdError('JD_DEVICE_QUERY_FAILED', '京东设备归属查询失败，请稍后重试');
    const device = result.data?.data;
    if (!device) return null;
    if (typeof device !== 'object' || Array.isArray(device))
      throw jdError('JD_DEVICE_INVALID', '京东设备记录格式不正确');
    if (device.mac && jdMac(device.mac) !== expected)
      throw jdError('JD_DEVICE_MISMATCH', '京东返回了其他设备的记录，已停止同步');
    return {...device, mac: expected};
  }

  async _delete(device, scope) {
    if (!this.managementToken) throw jdError('JD_DELETE_FAILED', 'Ownership transfer requires a configured management service.');
    const mac = jdMac(device.mac);
    const result = await this._call('DELETE', '/api/device/mac/' + encodeURIComponent(mac), scope,
      {auth: {token: this.managementToken}});
    if (!successful(result)) throw jdError('JD_DELETE_FAILED', '京东设备删除失败，请稍后重试');
  }

  async ota(info, options = {}) {
    const scope = this._scope(options);
    const hello = jdHello(info);
    const result = await this._requestResult({
      url: JD_API_BASE + '/api/ota', method: 'POST',
      header: {...otaHeaders(hello), 'Product-Id': JD_PRODUCT_ID, 'Role-Id': JD_ROLE_ID}, data: otaBody(hello),
    }, scope);
    const data = result.data;
    if (!successful(result) || !data || typeof data !== 'object' || Array.isArray(data))
      throw jdError('JD_OTA_FAILED', '京东 OTA 返回异常，请稍后重试');
    return { code: data.activation?.code || '', botId: data.bot_id || '', serverTime: data.server_time?.timestamp };
  }

  async _activate(code, scope) {
    const result = await this._authed('POST', '/api/ota/code_activate', scope, { query: auth => ({ code, user_id: auth.inner }) });
    if (!successful(result)) throw jdError('JD_ACTIVATE_FAILED', '京东设备激活失败，请稍后重试');
  }

  /** Call only for a HELLO obtained from the current device-confirmed BIND/AUTH session. */
  async bind(info, options = {}) {
    this.clearBotCache();
    const scope = this._scope(options);
    const hello = jdHello(info);
    const auth = await this.token(false, scope);
    let ota = await this.ota(hello, scope);
    if (!ota.code) {
      const device = await this.deviceInfo(hello.aiMac, scope);
      if (device && String(device.user_id) === auth.inner) return 'owned';
      // §9.4 transfers a physically authenticated earphone to the current App account.
      if (device) await this._delete(device, scope);
      ota = await this.ota(hello, scope);
      if (!ota.code) throw jdError('JD_ACTIVATION_CODE_MISSING', '京东没有下发设备激活码，请稍后重试');
    }
    try {
      await this._activate(ota.code, scope);
    } catch (error) {
      this.guard(scope.context, scope.isCurrent);
      if (error.code !== 'JD_ACTIVATE_FAILED') throw error;
      const device = await this.deviceInfo(hello.aiMac, scope);
      if (!device || String(device.user_id) === auth.inner) throw error;
      await this._delete(device, scope);
      ota = await this.ota(hello, scope);
      if (!ota.code) throw error;
      await this._activate(ota.code, scope);
    }
    return 'activated';
  }

  async unbind(mac, options = {}) {
    this.clearBotCache();
    const scope = this._scope(options);
    const auth = await this.token(false, scope);
    const device = await this.deviceInfo(mac, scope);
    if (!device || String(device.user_id) !== auth.inner) return false;
    await this._delete(device, scope);
    return true;
  }

  async _roleApi(method, path, scope, options = {}) {
    const result = await this._authed(method, path, scope, options);
    if (!successful(result)) {
      const unavailable = /角色\s*ID\s*不存在|role\s*(id)?\s*(does not exist|not found)/i.test(String(result.data?.message || ''));
      throw Object.assign(jdError(unavailable ? 'JD_ROLE_UNAVAILABLE' : 'JD_ROLE_FAILED', 'JD role request failed'),
        {details: {status: result.statusCode, serverCode: result.data?.code}});
    }
    return result.data?.data;
  }

  async roleConfiguration(mac, options = {}) {
    const scope = this._scope(options);
    const botId = await this._botId(mac, scope);
    const auth = await this.token(false, scope);
    const list = await this._roleApi('GET', '/api/role/list', scope, {query: {user_id: auth.inner}});
    if (!Array.isArray(list)) throw jdError('JD_ROLE_RESPONSE_INVALID', 'Invalid JD role list');
    const current = await this._roleApi('GET', '/api/role/bot/' + encodeURIComponent(botId), scope);
    const seen = new Set();
    const roles = list.filter(role => role && role.id != null &&
      (role.is_general || String(role.user_id) === auth.inner)).filter(role => {
        const id = String(role.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }).map(role => ({
        id: String(role.id), name: String(role.name || role.role_code_name || role.id),
        title: String(role.timbre_name || ''), description: String(role.description || ''),
        avatar: String(role.img_path || ''), isSelected: current?.id != null && String(current.id) === String(role.id),
        isMine: !role.is_general && String(role.user_id) === auth.inner,
        isSystem: role.role_type === 'SYSTEM',
        roleCode: String(role.role_code || ''), timbreId: String(role.timbre_id ?? ''),
      }));
    return {roles, currentCharacterId: current?.id == null ? '' : String(current.id), currentRole: current};
  }

  async bindRole(mac, roleId, options = {}) {
    const scope = this._scope(options);
    const botId = await this._botId(mac, scope);
    const auth = await this.token(false, scope);
    const numeric = Number(roleId);
    return this._roleApi('POST', '/api/role/bind', scope, {data: {
      bot_id: botId, role_id: Number.isSafeInteger(numeric) ? numeric : roleId, user_id: auth.inner,
    }});
  }

  async roleCatalogs(options = {}) {
    const scope = this._scope(options);
    const [templates, timbres] = await Promise.all([
      this._roleApi('GET', '/api/role/template/list', scope),
      this._roleApi('GET', '/api/role/timbre/list', scope),
    ]);
    if (!Array.isArray(templates) || !Array.isArray(timbres)) {
      throw jdError('JD_ROLE_RESPONSE_INVALID', 'Invalid role catalogs');
    }
    return {
      templates: templates.map(row => ({value: String(row.role_code), title: String(row.role_name || row.role_code)})),
      voices: timbres.filter(row => row.userEnable !== false).map(row => ({
        value: String(row.timbreId), title: String(row.voiceName || row.timbreId),
        subtitle: row.genderTag === 1 ? 'male' : row.genderTag === 2 ? 'female' : '',
      })),
    };
  }

  async _ownedRole(id, scope) {
    const auth = await this.token(false, scope);
    const list = await this._roleApi('GET', '/api/role/list', scope, {query: {user_id: auth.inner}});
    if (!Array.isArray(list)) throw jdError('JD_ROLE_RESPONSE_INVALID', 'Invalid role list');
    const mine = list.filter(row => row && !row.is_general && String(row.user_id) === auth.inner);
    if (id != null && !mine.some(row => String(row.id) === String(id))) {
      throw jdError('JD_ROLE_NOT_OWNED', 'Role does not belong to this user');
    }
    return {auth, mine};
  }

  async saveRole(role, options = {}) {
    const scope = this._scope(options);
    const name = String(role.name || '').trim();
    if (!name || Array.from(name).length > 20 || !role.role_code || !role.timbre_id) {
      throw jdError('JD_ROLE_INVALID', 'Role name, template and voice are required');
    }
    const {auth, mine} = await this._ownedRole(role.id, scope);
    if (role.id == null && mine.length >= 10) throw jdError('JD_ROLE_LIMIT', 'Role limit reached');
    const data = {name, role_code: role.role_code, timbre_id: role.timbre_id,
      img_path: role.img_path || '', user_id: auth.inner,
      ...(role.id != null ? {id: role.id} : {})};
    return this._roleApi(role.id == null ? 'POST' : 'PUT', '/api/role', scope, {data});
  }

  async deleteRole(id, options = {}) {
    const scope = this._scope(options);
    await this._ownedRole(id, scope);
    return this._roleApi('DELETE', '/api/role/' + encodeURIComponent(id), scope);
  }

  async uploadRoleAvatar(asset, options = {}) {
    const scope = this._scope(options);
    if (!asset?.uri) throw jdError('JD_AVATAR_INVALID', 'Image is missing');
    const data = new FormData();
    data.append('file', {uri: asset.uri, type: asset.type || 'image/jpeg', name: asset.fileName || 'avatar.jpg'});
    data.append('language', this.language);
    const url = await this._roleApi('POST', '/api/role/upload', scope, {data, multipart: true});
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      throw jdError('JD_AVATAR_INVALID', 'Invalid avatar URL');
    }
    return url;
  }
}

export const jdAccount = new JdAccount();
export const configureJdAccount = options => jdAccount.configure(options);
export const getJdContext = () => jdAccount.context();
export const jdGuard = (context, isCurrent) => jdAccount.guard(context, isCurrent);
export const subscribeJdAccount = listener => jdAccount.subscribe(listener);
