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

function notifyPanelReady(deviceId) {
  sendHostType(2002, deviceId);
}

export {closePanel, notifyPanelReady};
