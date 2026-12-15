import NativeLocalStorage from '../../specs/NativeLocalStorage';

function sendHostType(type, deviceId = '') {
  if (!NativeLocalStorage?.sendDataByType) {
    return;
  }

  try {
    NativeLocalStorage.sendDataByType(
      JSON.stringify({
        cmd: 3,
        type: String(type),
        device_id: deviceId,
        msg: {},
      }),
    );
  } catch (error) {
    console.warn('[AiGlassesPanel] host action failed', type, error);
  }
}

function closePanel(deviceId) {
  sendHostType(2000, deviceId);
}

function openDeviceManagement(deviceId) {
  sendHostType(2001, deviceId);
}

function notifyPanelReady(deviceId) {
  sendHostType(2002, deviceId);
}

async function openFirmwareUpgrade(deviceId) {
  if (!NativeLocalStorage?.sendDataByType) throw new Error('BLE_BRIDGE_UNAVAILABLE');
  let timer;
  try {
    // Some Android hosts dispatch 99 without resolving the bridge Promise.
    // The caller ignores this timeout while the native upgrade page is in front.
    const raw = await Promise.race([
      Promise.resolve(NativeLocalStorage.sendDataByType(JSON.stringify({
        cmd: 3, type: '99', device_id: deviceId, msg: {},
      }))),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('OTA_PAGE_UNAVAILABLE')), 8000);
      }),
    ]);
    let result = raw;
    try { if (typeof raw === 'string') result = JSON.parse(raw); } catch (_) {}
    if (result && (String(result.ret) === '0' || result.res === false)) {
      throw new Error('OTA_PAGE_UNAVAILABLE');
    }
  } finally {
    clearTimeout(timer);
  }
}

export {closePanel, notifyPanelReady, openDeviceManagement, openFirmwareUpgrade};
