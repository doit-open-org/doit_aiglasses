const API_BASE_URL = 'https://xiaozhi.esp32.cn';
const REQUEST_TIMEOUT_MS = 10000;

function roleApiError(code, details) {
  const error = new Error(code);
  error.code = code;
  error.details = details;
  return error;
}

function normalizeIdentity(value) {
  return String(value || '')
    .replace(/[^0-9a-z]/gi, '')
    .toUpperCase();
}

function formatDeviceId(value) {
  const normalized = normalizeIdentity(value);
  if (/^[0-9A-F]{12}$/.test(normalized)) {
    return normalized.match(/.{2}/g).join(':');
  }
  return String(value || '').trim();
}

async function requestJson(path) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      signal: controller.signal,
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw roleApiError('ROLE_HTTP_ERROR', {
        status: response.status,
        body,
      });
    }
    return body;
  } catch (error) {
    if (error?.name === 'AbortError') throw roleApiError('ROLE_TIMEOUT');
    if (error?.code) throw error;
    throw roleApiError('ROLE_NETWORK_ERROR', error?.message);
  } finally {
    clearTimeout(timeout);
  }
}

function parseRoleList(body) {
  if (Number(body?.code) !== 200 || !Array.isArray(body?.data)) {
    throw roleApiError('ROLE_RESPONSE_INVALID', body);
  }
  const unique = new Map();
  body.data.forEach(item => {
    if (!item || item.is_deleted === true || !item.character_id) return;
    const id = String(item.character_id);
    const existing = unique.get(id);
    if (existing) {
      existing.isSelected = existing.isSelected || item.is_selected === true;
    } else {
      unique.set(id, {
        id,
        name: String(item.character_title || item.character_name || id),
        title: String(item.character_name || ''),
        description: String(item.character_description || ''),
        avatar: String(item.character_avatar || ''),
        language: String(item.language || ''),
        isDefault: item.is_default === true,
        isPublic: item.is_public === true,
        isSelected: item.is_selected === true,
      });
    }
  });
  return Array.from(unique.values());
}

function resolveSelectedCharacter(roles) {
  return roles.find(role => role.isSelected)?.id || '';
}

function resolveCurrentCharacter(body, roles) {
  if (Number(body?.code) !== 200 || !body?.data) return '';
  const data = body.data;
  const characterObject =
    data.character && typeof data.character === 'object'
      ? data.character
      : null;
  const candidates = [
    data.current_character_id_str,
    data.current_character_id,
    data.character_id,
    characterObject?.character_id,
    typeof data.character === 'string' ? data.character : '',
  ]
    .filter(Boolean)
    .map(String);
  for (const candidate of candidates) {
    const match = roles.find(
      role =>
        role.id === candidate ||
        role.name === candidate ||
        role.title === candidate,
    );
    if (match) return match.id;
  }
  return '';
}

async function getRoleConfiguration(deviceIdentity) {
  const deviceId = formatDeviceId(deviceIdentity);
  if (!deviceId) throw roleApiError('ROLE_DEVICE_ID_MISSING');
  const rolesBody = await requestJson(
    `/api/v1/character/list/device?query=${encodeURIComponent(deviceId)}`,
  );
  const roles = parseRoleList(rolesBody);
  let currentCharacterId = resolveSelectedCharacter(roles);
  if (!currentCharacterId) {
    const deviceBody = await requestJson(
      `/api/user/device/${encodeURIComponent(deviceId)}`,
    ).catch(() => null);
    currentCharacterId = resolveCurrentCharacter(deviceBody, roles);
  }
  return {
    deviceId,
    roles,
    currentCharacterId,
  };
}

async function getCurrentCharacter(deviceIdentity, roles = []) {
  const deviceId = formatDeviceId(deviceIdentity);
  if (!deviceId) throw roleApiError('ROLE_DEVICE_ID_MISSING');
  const rolesBody = await requestJson(
    `/api/v1/character/list/device?query=${encodeURIComponent(deviceId)}`,
  );
  const latestRoles = parseRoleList(rolesBody);
  const selected = resolveSelectedCharacter(latestRoles);
  if (selected) return selected;
  const deviceBody = await requestJson(
    `/api/user/device/${encodeURIComponent(deviceId)}`,
  );
  return resolveCurrentCharacter(deviceBody, latestRoles.length ? latestRoles : roles);
}

module.exports = {
  API_BASE_URL,
  formatDeviceId,
  getCurrentCharacter,
  getRoleConfiguration,
  parseRoleList,
  resolveCurrentCharacter,
  resolveSelectedCharacter,
};
