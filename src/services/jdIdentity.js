function validateJdIdentity(info) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(info.clientId || '') ||
      !/^[0-9a-f]{20}$/i.test(info.deviceId || '') ||
      !/^[0-9a-f]{32}$/i.test(info.deviceKey || '')) {
    throw Object.assign(new Error('JD_IDENTITY_INVALID'), {code: 'JD_IDENTITY_INVALID'});
  }
  // Use the AI ID's MAC suffix, never the iOS peripheral UUID or BLE display order.
  return {...info, aiMac: info.deviceId.slice(-12).toUpperCase().match(/../g).join(':')};
}

function otaHeaders(info) {
  return {
    'Activation-Version': '1', 'Device-Id': info.aiMac,
    'Client-Id': info.clientId, 'CL-Product-Id': info.product,
    'CL-Device-Id': info.deviceId, 'CL-Device-Key': info.deviceKey,
    'Accept-Language': info.language, 'content-type': 'application/json',
  };
}

function otaBody(info) {
  // Glasses firmware profile: SDK/apps/xiaozhi/xiaozhi_cfg.h and board_info.c.
  // CMD 0x05 supplies per-device secrets, not these static board descriptors.
  return {version: 2, language: info.language, mac_address: info.aiMac,
    uuid: info.clientId, flash_size: info.flashSize ?? 4194304,
    chip_model_name: info.chip || '7014',
    board: {mac: info.aiMac, type: info.boardType || 'ble-pan', name: info.boardName || '7014-LCD'},
    application: {name: 'xiaozhi', elf_sha256: info.elfSha256 || '701n',
      version: info.fwVer || '', compile_time: ''}};
}

function jdErrorMessageKey(code) {
  if (code === 'JD_ROLE_UNAVAILABLE') return 'jdRoleUnavailable';
  if (code === 'JD_NETWORK') return 'jdInternetRequired';
  if (code === 'JD_REQUEST_TIMEOUT') return 'jdServiceTimeout';
  if (code === 'JD_NOT_ACTIVATED') return 'jdActivationFailed';
  if (code === 'JD_DEVICE_CHANGED' || code === 'JD_DEVICE_INVALID' || code === 'JD_DEVICE_MISMATCH') return 'glassesConnectionIssue';
  if (code === 'JD_ACCOUNT_CHANGED' || code === 'JD_HOST_UID_MISSING') return 'jdAccountUnavailable';
  return 'jdServiceRejected';
}

module.exports = {validateJdIdentity, otaHeaders, otaBody, jdErrorMessageKey};
