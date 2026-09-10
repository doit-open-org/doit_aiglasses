import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  AppState,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from 'react-native-vector-icons/Feather';
import {createTranslator} from './src/i18n';
import {
  getDeviceSnapshot,
  getMediaFiles,
  startMediaDownload,
  stopMediaDownload,
} from './src/services/glassesApi';
import {closePanel, notifyPanelReady} from './src/services/host';
import {
  connectDeviceHotspot,
  saveMediaToGallery,
} from './src/services/nativeFeatures';
import {createV3BleSession} from './src/services/v3BleSession';
import {
  getExtension,
  getMediaKind,
  parseQuery,
} from './src/utils/protocol';

type Phase =
  | 'ble-preparing'
  | 'ap-ready'
  | 'checking'
  | 'connected'
  | 'downloading'
  | 'error';

type ApInfo = {
  ssid: string;
  password: string;
  baseUrl: string;
  security?: 'open' | 'wpa2' | 'wpa3';
  bssid?: string;
};

type DownloadState = {
  fileName: string;
  progress: number;
  current: number;
  total: number;
  status: 'downloading' | 'saving' | 'complete';
};

type Notice = {
  kind: 'success' | 'error';
  title: string;
  detail?: string;
} | null;

const USER_STEPS = [
  {
    key: 'glasses',
    label: 'stepConnectGlasses',
    stages: [
      'idle',
      'connecting',
      'scanning',
      'connected',
      'discovering',
      'subscribing',
      'negotiating',
      'identifying',
      'binding',
      'authenticating',
      'authenticated',
      'disconnected',
    ],
  },
  {
    key: 'wifi',
    label: 'stepConnectWifi',
    stages: [
      'starting-ap',
      'checking-ap-state',
      'waiting-ap',
      'reading-ap-info',
      'ap-ready',
      'awaiting-wifi',
      'selecting-wifi',
    ],
  },
  {
    key: 'import',
    label: 'stepImportMedia',
    stages: ['checking-http', 'complete'],
  },
];

function userStepIndex(stage: string | null) {
  if (stage === 'complete') return USER_STEPS.length;
  const index = USER_STEPS.findIndex(item =>
    item.stages.includes(stage || ''),
  );
  return index < 0 ? 0 : index;
}

function firstValue(...values: unknown[]) {
  return values.find(
    value => value !== undefined && value !== null && value !== '',
  );
}

function wait(delayMs: number) {
  return new Promise(resolve => setTimeout(resolve, delayMs));
}

function resolveLaunchProps(props: any) {
  const query = parseQuery(props?.query) as Record<string, any>;
  const connectStatus = firstValue(
    query.connectStatus,
    query.connect_status,
    props?.connectStatus,
    props?.connect_status,
  );
  return {
    lang: String(firstValue(query.lang, props?.lang) || 'en'),
    deviceId: String(
      firstValue(
        query.deviceId,
        query.device_id,
        props?.deviceId,
        props?.device_id,
      ) || '',
    ),
    deviceName: String(
      firstValue(
        query.deviceName,
        query.device_name,
        props?.deviceName,
        props?.device_name,
      ) || '',
    ),
    mac: String(firstValue(query.mac, props?.mac) || ''),
    broadcastData: String(
      firstValue(query.broadcastData, props?.broadcastData) || '',
    ),
    connected: String(connectStatus) === '1' || connectStatus === true,
  };
}

function fileIcon(kind: string) {
  if (kind === 'image') return 'image';
  if (kind === 'video') return 'film';
  if (kind === 'audio') return 'headphones';
  return 'file';
}

function fileLabel(fileName: string) {
  const extension = getExtension(fileName);
  return extension ? extension.toUpperCase() : 'FILE';
}

export default function App(props: any) {
  const launch = useMemo(() => resolveLaunchProps(props), [props]);
  const t = useMemo(() => createTranslator(launch.lang), [launch.lang]);
  const ble = useMemo(
    () =>
      createV3BleSession({
        mac: launch.mac,
        connected: launch.connected,
        broadcastData: launch.broadcastData,
      }),
    [launch.broadcastData, launch.connected, launch.mac],
  );
  const [phase, setPhase] = useState<Phase>('ble-preparing');
  const [apInfo, setApInfo] = useState<ApInfo | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [download, setDownload] = useState<DownloadState | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [workflowStage, setWorkflowStage] = useState('connecting');
  const [failedStage, setFailedStage] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const workflowStageRef = useRef('connecting');
  const phaseRef = useRef<Phase>('ble-preparing');
  const requestRef = useRef(0);
  const activeDownloadJobRef = useRef<number | null>(null);
  const downloadInFlightRef = useRef(false);
  const prepareApInFlightRef = useRef(false);
  const iosWifiFlowRef = useRef({
    waiting: false,
    leftApp: false,
    nativeReady: false,
    checking: false,
  });
  const busy =
    phase === 'ble-preparing' ||
    phase === 'checking' ||
    phase === 'downloading';
  const connected = phase === 'connected' || phase === 'downloading';

  phaseRef.current = phase;

  const localizeError = useCallback(
    (error: any) => {
      const errorCode = String(error?.code || error?.message || '');
      if (errorCode.startsWith('DEVICE_WIFI_')) {
        return t('wifiConnectionFailed');
      }
      if (errorCode.startsWith('GALLERY_')) {
        return t('gallerySaveFailed');
      }
      switch (errorCode) {
        case 'TIMEOUT':
          return t('connectionInterrupted');
        case 'HTTP_ERROR':
          return t('contentUnavailable');
        case 'SIZE_MISMATCH':
          return t('sizeMismatch');
        case 'SIZE_UNKNOWN':
          return t('sizeUnknown');
        case 'RANGE_UNSUPPORTED':
          return t('rangeUnsupported');
        case 'NO_SPACE':
          return t('noSpace');
        case 'CANCELLED':
          return t('cancelled');
        case 'STORAGE_ERROR':
          return t('storageError');
        case 'INVALID_FILE_NAME':
          return t('invalidResponse');
        case 'BLE_MAC_MISSING':
          return t('glassesConnectionIssue');
        case 'BLE_CONNECT_TIMEOUT':
        case 'BLE_CONNECT_FAILED':
        case 'BLE_DISCONNECTED':
          return t('glassesConnectionIssue');
        case 'V3_SERVICE_MISSING':
          return t('glassesConnectionIssue');
        case 'V3_VERSION_MISMATCH': {
          const value = Number(error?.details || 0);
          const major = value > 0xff ? value >> 8 : value;
          return t('firmwareUnsupported', major || '?');
        }
        case 'V3_IDENTITY_MISMATCH':
          return t('verifyFailed');
        case 'V3_DEVICE_INFO_INVALID':
          return t('verifyFailed');
        case 'V3_KEY_MISSING':
          return t('pairingExpired');
        case 'V3_RESPONSE_TIMEOUT':
          return t('connectionInterrupted');
        case 'V3_BIND_KEY_INVALID':
          return t('verifyFailed');
        case 'V3_AP_TIMEOUT':
          return t('hotspotUnavailable');
        case 'V3_AP_FAILED':
          return t('hotspotUnavailable');
        case 'V3_AP_INFO_INVALID':
          return t('hotspotUnavailable');
        case 'V3_DEVICE_ERROR':
          return t('glassesBusy');
        default:
          return t('networkError');
      }
    },
    [t],
  );

  const checkConnection = useCallback(
    async (silent = false) => {
      if (!mountedRef.current) return;
      if (phaseRef.current === 'downloading') return;
      if (!apInfo?.baseUrl) {
        if (!silent) {
          setNotice({
            kind: 'error',
            title: t('failed'),
            detail: t('apInfoUnavailable'),
          });
        }
        return;
      }
      const requestId = ++requestRef.current;
      if (!silent) {
        setPhase('checking');
      }
      workflowStageRef.current = 'checking-http';
      setWorkflowStage('checking-http');
      setFailedStage(null);
      setNotice(null);
      try {
        const snapshot = await getDeviceSnapshot(apInfo.baseUrl);
        if (!mountedRef.current || requestId !== requestRef.current) return;
        setFiles(snapshot.files);
        setPhase('connected');
        workflowStageRef.current = 'complete';
        setWorkflowStage('complete');
      } catch (error) {
        console.warn('[AiGlassesPanel] content check failed', error);
        if (!mountedRef.current || requestId !== requestRef.current) return;
        setFiles([]);
        setPhase('error');
        setFailedStage('checking-http');
        if (!silent) {
          setNotice({
            kind: 'error',
            title: t('connectionFailed'),
            detail: localizeError(error),
          });
        }
      }
    },
    [apInfo, localizeError, t],
  );

  const prepareAp = useCallback(async () => {
    if (prepareApInFlightRef.current) return;
    prepareApInFlightRef.current = true;
    const requestId = ++requestRef.current;
    setApInfo(null);
    setPhase('ble-preparing');
    workflowStageRef.current = 'connecting';
    setWorkflowStage('connecting');
    setFailedStage(null);
    setNotice(null);
    try {
      const value = await ble.bootstrapAp();
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setApInfo(value);
      setPhase('ap-ready');
      workflowStageRef.current = 'awaiting-wifi';
      setWorkflowStage('awaiting-wifi');
    } catch (error) {
      console.warn('[AiGlassesPanel] glasses preparation failed', error);
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setPhase('error');
      setFailedStage(workflowStageRef.current);
      setNotice({
        kind: 'error',
        title: t('bleSetupFailed'),
        detail: localizeError(error),
      });
    } finally {
      prepareApInFlightRef.current = false;
    }
  }, [ble, localizeError, t]);

  const finishIosWifiFlow = useCallback(() => {
    const flow = iosWifiFlowRef.current;
    if (
      !flow.waiting ||
      !flow.leftApp ||
      !flow.nativeReady ||
      flow.checking ||
      AppState.currentState !== 'active'
    ) {
      return;
    }
    flow.waiting = false;
    flow.checking = true;
    setTimeout(() => {
      void checkConnection().finally(() => {
        iosWifiFlowRef.current.checking = false;
      });
    }, 700);
  }, [checkConnection]);

  useEffect(() => {
    mountedRef.current = true;
    ble.start();
    const removeState = ble.onStateChange(state => {
      if (!mountedRef.current) return;
      if (state.stage === 'error') {
        setFailedStage(state.failedStage || workflowStageRef.current);
      } else {
        workflowStageRef.current = state.stage;
        setWorkflowStage(state.stage);
        setFailedStage(state.stage === 'disconnected' ? 'disconnected' : null);
      }
      if (state.stage === 'disconnected') {
        setPhase('error');
        setNotice({
          kind: 'error',
          title: t('bleSetupFailed'),
          detail: t('bleConnectFailed'),
        });
      } else if (state.stage === 'error' && state.error) {
        setPhase('error');
        setNotice({
          kind: 'error',
          title: t('bleSetupFailed'),
          detail: localizeError(state.error),
        });
      }
    });
    notifyPanelReady(launch.deviceId);
    const initialBootstrap = setTimeout(() => {
      void prepareAp();
    }, 300);

    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      clearTimeout(initialBootstrap);
      removeState();
      ble.stop();
      if (activeDownloadJobRef.current != null) {
        stopMediaDownload(activeDownloadJobRef.current);
      }
    };
  }, [ble, launch.deviceId, localizeError, prepareAp, t]);

  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    const subscription = AppState.addEventListener('change', nextState => {
      const flow = iosWifiFlowRef.current;
      if (!flow.waiting) return;
      if (nextState !== 'active') {
        flow.leftApp = true;
        return;
      }
      finishIosWifiFlow();
    });
    return () => subscription.remove();
  }, [finishIosWifiFlow]);

  const chooseHotspot = useCallback(async () => {
    if (busy || !apInfo) return;
    workflowStageRef.current = 'selecting-wifi';
    setWorkflowStage('selecting-wifi');
    setFailedStage(null);
    setNotice(null);
    if (Platform.OS === 'ios') {
      iosWifiFlowRef.current = {
        waiting: true,
        leftApp: false,
        nativeReady: false,
        checking: false,
      };
    }

    try {
      await connectDeviceHotspot({
        ssid: apInfo.ssid,
        password: apInfo.password,
        security: apInfo.security || (apInfo.password ? 'wpa2' : 'open'),
        bssid: apInfo.bssid,
      });
      if (Platform.OS === 'ios') {
        iosWifiFlowRef.current.nativeReady = true;
        finishIosWifiFlow();
      } else {
        await checkConnection();
      }
    } catch (error) {
      iosWifiFlowRef.current.waiting = false;
      console.warn('[AiGlassesPanel] Wi-Fi connection failed', error);
      setNotice({
        kind: 'error',
        title: t('connectionFailed'),
        detail: localizeError(error),
      });
    }
  }, [apInfo, busy, checkConnection, finishIosWifiFlow, localizeError, t]);

  const cancelDownload = useCallback(() => {
    if (activeDownloadJobRef.current != null) {
      stopMediaDownload(activeDownloadJobRef.current);
    }
  }, []);

  const downloadFiles = useCallback(
    async (targets: string[]) => {
      if (busy || downloadInFlightRef.current || targets.length === 0) return;
      downloadInFlightRef.current = true;
      setNotice(null);
      setPhase('downloading');
      let savedCount = 0;

      try {
        for (let index = 0; index < targets.length; index += 1) {
          const fileName = targets[index];
          if (!mountedRef.current) return;
          setDownload({
            fileName,
            progress: 0,
            current: index + 1,
            total: targets.length,
            status: 'downloading',
          });
          const task = await startMediaDownload(
            fileName,
            progress => {
              if (!mountedRef.current) return;
              setDownload(current =>
                current?.fileName === fileName
                  ? {...current, progress}
                  : current,
              );
            },
            apInfo?.baseUrl,
          );
          activeDownloadJobRef.current = task.jobId;
          const importedFile = await task.promise;
          activeDownloadJobRef.current = null;
          setDownload(current =>
            current?.fileName === fileName
              ? {...current, progress: 100, status: 'saving'}
              : current,
          );
          await saveMediaToGallery(importedFile.path, getMediaKind(fileName));
          savedCount += 1;
          setDownload(current =>
            current?.fileName === fileName
              ? {...current, progress: 100, status: 'complete'}
              : current,
          );
          await wait(index === targets.length - 1 ? 800 : 350);
        }

        const latestFiles = await getMediaFiles(apInfo?.baseUrl);
        if (!mountedRef.current) return;
        setFiles(latestFiles);
        setPhase('connected');
        setNotice({
          kind: 'success',
          title: t('saved'),
          detail: t('savedDetail', savedCount),
        });
      } catch (error) {
        console.warn('[AiGlassesPanel] import failed', error);
        activeDownloadJobRef.current = null;
        if (!mountedRef.current) return;
        setPhase('connected');
        setNotice({
          kind: 'error',
          title: t('failed'),
          detail: localizeError(error),
        });
        try {
          setFiles(await getMediaFiles(apInfo?.baseUrl));
        } catch (_) {
          // Keep the last known list when the hotspot has disconnected.
        }
      } finally {
        downloadInFlightRef.current = false;
        activeDownloadJobRef.current = null;
        if (mountedRef.current) {
          setDownload(null);
        }
      }
    },
    [apInfo, busy, localizeError, t],
  );

  const statusTitle =
    phase === 'ble-preparing'
      ? t('blePreparing')
      : phase === 'ap-ready'
      ? t('apReady')
      : phase === 'checking'
      ? t('checking')
      : connected
      ? t('connected')
      : phase === 'error'
      ? t('connectionFailed')
      : t('disconnected');

  const statusColor = connected
    ? COLORS.success
    : phase === 'ap-ready'
    ? COLORS.brand
    : phase === 'checking'
    ? COLORS.brand
    : phase === 'error'
    ? COLORS.error
    : COLORS.muted;
  const activeStepIndex = userStepIndex(workflowStage);
  const failedStepIndex = failedStage
    ? userStepIndex(failedStage)
    : -1;

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar backgroundColor={COLORS.surface} barStyle="dark-content" />

      <View style={styles.header}>
        <TouchableOpacity
          accessibilityLabel="Back"
          accessibilityRole="button"
          onPress={() => closePanel(launch.deviceId)}
          style={styles.headerIconButton}>
          <Feather name="arrow-left" size={23} color={COLORS.ink} />
        </TouchableOpacity>
        <Text numberOfLines={1} style={styles.headerTitle}>
          {t('title')}
        </Text>
        <TouchableOpacity
          accessibilityLabel={t('refresh')}
          accessibilityRole="button"
          disabled={busy}
          onPress={() =>
            apInfo ? void checkConnection() : void prepareAp()
          }
          style={styles.headerIconButton}>
          {busy ? (
            <ActivityIndicator color={COLORS.brand} size="small" />
          ) : (
            <Feather name="refresh-cw" size={20} color={COLORS.ink} />
          )}
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}>
        <View style={styles.connectionBand}>
          <View style={styles.deviceIcon}>
            <Feather name="eye" size={24} color={COLORS.brand} />
          </View>
          <View style={styles.connectionText}>
            <View style={styles.statusLine}>
              <View style={[styles.statusDot, {backgroundColor: statusColor}]} />
              <Text numberOfLines={1} style={styles.connectionTitle}>
                {statusTitle}
              </Text>
            </View>
            <Text numberOfLines={1} style={styles.connectionDetail}>
              {connected
                ? t('readyDetail', files.length)
                : phase === 'ap-ready'
                ? t('wifiReadyDetail', apInfo?.ssid || '')
                : t('consumerStage', failedStage || workflowStage)}
            </Text>
          </View>
        </View>

        <View style={styles.workflowBand}>
          {USER_STEPS.map((step, index) => {
            const stepState =
              failedStepIndex >= 0
                ? index < failedStepIndex
                  ? 'complete'
                  : index === failedStepIndex
                  ? 'failed'
                  : 'pending'
                : workflowStage === 'complete' || index < activeStepIndex
                ? 'complete'
                : index === activeStepIndex
                ? 'active'
                : 'pending';
            return (
              <React.Fragment key={step.key}>
                <View style={styles.workflowStep}>
                  <View
                    style={[
                      styles.workflowMarker,
                      stepState === 'complete' && styles.workflowMarkerComplete,
                      stepState === 'active' && styles.workflowMarkerActive,
                      stepState === 'failed' && styles.workflowMarkerFailed,
                    ]}>
                    {stepState === 'active' ? (
                      <ActivityIndicator color={COLORS.brand} size="small" />
                    ) : stepState === 'complete' ? (
                      <Feather name="check" size={14} color={COLORS.onBrand} />
                    ) : stepState === 'failed' ? (
                      <Feather name="x" size={14} color={COLORS.onBrand} />
                    ) : (
                      <Text style={styles.workflowMarkerNumber}>{index + 1}</Text>
                    )}
                  </View>
                  <Text
                    style={[
                      styles.workflowLabel,
                      stepState === 'pending' && styles.workflowLabelPending,
                      stepState === 'failed' && styles.workflowLabelFailed,
                    ]}>
                    {t(step.label)}
                  </Text>
                </View>
                {index < USER_STEPS.length - 1 ? (
                  <View
                    style={[
                      styles.workflowConnector,
                      stepState === 'complete' &&
                        styles.workflowConnectorComplete,
                    ]}
                  />
                ) : null}
              </React.Fragment>
            );
          })}
        </View>

        {!connected ? (
          <TouchableOpacity
            accessibilityRole="button"
            disabled={busy}
            onPress={() =>
              apInfo ? void chooseHotspot() : void prepareAp()
            }
            style={[styles.primaryButton, busy && styles.disabled]}>
            <Feather
              name={apInfo ? 'wifi' : 'bluetooth'}
              size={19}
              color={COLORS.onBrand}
            />
            <Text style={styles.primaryButtonText}>
              {busy
                ? t('connectingButton')
                : apInfo
                ? t('connectWifiButton')
                : t('tryAgain')}
            </Text>
          </TouchableOpacity>
        ) : null}

        {apInfo && !connected ? (
          <View style={styles.credentialBand}>
            <View style={styles.credentialRow}>
              <Text style={styles.credentialLabel}>{t('ssid')}</Text>
              <Text selectable numberOfLines={1} style={styles.credentialValue}>
                {apInfo.ssid}
              </Text>
            </View>
            <View style={styles.credentialSeparator} />
            <View style={styles.credentialRow}>
              <Text style={styles.credentialLabel}>{t('password')}</Text>
              <Text selectable numberOfLines={1} style={styles.credentialValue}>
                {apInfo.password || t('openNetwork')}
              </Text>
            </View>
          </View>
        ) : null}

        {connected && files.length > 0 ? (
          <View style={styles.warningBand}>
            <Feather name="info" size={17} color={COLORS.warningInk} />
            <Text style={styles.warningText}>{t('autoDeleteWarning')}</Text>
          </View>
        ) : null}

        {notice ? (
          <View
            style={[
              styles.noticeBand,
              notice.kind === 'error'
                ? styles.noticeError
                : styles.noticeSuccess,
            ]}>
            <Feather
              name={notice.kind === 'error' ? 'alert-triangle' : 'check-circle'}
              size={19}
              color={
                notice.kind === 'error' ? COLORS.error : COLORS.success
              }
            />
            <View style={styles.noticeText}>
              <Text style={styles.noticeTitle}>{notice.title}</Text>
              {notice.detail ? (
                <Text style={styles.noticeDetail}>{notice.detail}</Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {connected ? (
          <>
            <View style={styles.sectionHeader}>
              <View>
                <Text style={styles.sectionTitle}>{t('mediaTitle')}</Text>
                <Text style={styles.sectionMeta}>{t('fileCount', files.length)}</Text>
              </View>
              {files.length > 0 ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => void downloadFiles(files)}
                  style={[styles.downloadAllButton, busy && styles.disabled]}>
                  <Feather name="download" size={17} color={COLORS.brand} />
                  <Text style={styles.downloadAllText}>{t('downloadAll')}</Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <View style={styles.fileSurface}>
              {files.length === 0 ? (
                <View style={styles.emptyState}>
                  <View style={styles.emptyIcon}>
                    <Feather name="inbox" size={25} color={COLORS.muted} />
                  </View>
                  <Text style={styles.emptyTitle}>{t('emptyTitle')}</Text>
                  <Text style={styles.emptyDetail}>{t('emptyDetail')}</Text>
                </View>
              ) : (
                files.map(fileName => {
                  const kind = getMediaKind(fileName);
                  return (
                    <View key={fileName} style={styles.fileTileShell}>
                      <TouchableOpacity
                        accessibilityLabel={`${t('download')} ${fileName}`}
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => void downloadFiles([fileName])}
                        style={[styles.fileTile, busy && styles.disabled]}>
                        <View
                          style={[
                            styles.filePreview,
                            kind === 'video' && styles.filePreviewVideo,
                            kind === 'audio' && styles.filePreviewAudio,
                          ]}>
                          <Feather
                            name={fileIcon(kind) as any}
                            size={30}
                            color={COLORS.brand}
                          />
                          {kind === 'video' ? (
                            <View style={styles.playBadge}>
                              <Feather name="play" size={13} color={COLORS.onBrand} />
                            </View>
                          ) : null}
                          <View style={styles.downloadBadge}>
                            <Feather name="download" size={14} color={COLORS.ink} />
                          </View>
                        </View>
                        <Text numberOfLines={1} style={styles.fileName}>
                          {fileName}
                        </Text>
                        <Text style={styles.fileMeta}>{fileLabel(fileName)}</Text>
                      </TouchableOpacity>
                    </View>
                  );
                })
              )}
            </View>
          </>
        ) : null}

      </ScrollView>

      <Modal
        animationType="fade"
        onRequestClose={cancelDownload}
        statusBarTranslucent
        transparent
        visible={Boolean(download)}>
        <View style={styles.importOverlay}>
          <View style={styles.importDialog}>
            <View style={styles.importIcon}>
              <Feather
                name={download?.status === 'complete' ? 'check' : 'download-cloud'}
                size={34}
                color={
                  download?.status === 'complete' ? COLORS.success : COLORS.brand
                }
              />
            </View>
            <Text style={styles.importTitle}>
              {download?.status === 'saving'
                ? t('savingToGallery')
                : download?.status === 'complete'
                ? t('importComplete')
                : t('importing')}
            </Text>
            <Text style={styles.importCount}>
              {download ? `${download.current}/${download.total}` : ''}
            </Text>
            <Text numberOfLines={1} style={styles.importFile}>
              {download?.fileName || ''}
            </Text>
            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressValue,
                  {width: `${download?.progress || 0}%`},
                ]}
              />
            </View>
            <Text style={styles.progressLabel}>{download?.progress || 0}%</Text>
            {download?.status === 'downloading' ? (
              <TouchableOpacity
                accessibilityRole="button"
                onPress={cancelDownload}
                style={styles.importCancelButton}>
                <Text style={styles.importCancelText}>{t('cancelImport')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const COLORS = {
  canvas: '#F4F6F9',
  surface: '#FFFFFF',
  ink: '#17202E',
  secondary: '#677386',
  muted: '#9AA5B4',
  divider: '#E8ECF2',
  brand: '#2D68F5',
  brandSoft: '#EDF3FF',
  onBrand: '#FFFFFF',
  success: '#169B62',
  successSoft: '#ECF8F2',
  error: '#D94B4B',
  errorSoft: '#FFF1F1',
  warningInk: '#94610A',
  warningSoft: '#FFF7E5',
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surface,
  },
  header: {
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderBottomColor: COLORS.divider,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    height: 56,
    justifyContent: 'space-between',
    paddingHorizontal: 8,
  },
  headerIconButton: {
    alignItems: 'center',
    height: 44,
    justifyContent: 'center',
    width: 44,
  },
  headerTitle: {
    color: COLORS.ink,
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  content: {
    backgroundColor: COLORS.canvas,
    flexGrow: 1,
    paddingBottom: 32,
  },
  connectionBand: {
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    flexDirection: 'row',
    minHeight: 88,
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  deviceIcon: {
    alignItems: 'center',
    backgroundColor: COLORS.brandSoft,
    borderRadius: 8,
    height: 48,
    justifyContent: 'center',
    width: 48,
  },
  connectionText: {
    flex: 1,
    marginLeft: 14,
  },
  statusLine: {
    alignItems: 'center',
    flexDirection: 'row',
  },
  statusDot: {
    borderRadius: 4,
    height: 8,
    marginRight: 8,
    width: 8,
  },
  connectionTitle: {
    color: COLORS.ink,
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
  },
  connectionDetail: {
    color: COLORS.secondary,
    fontSize: 13,
    marginTop: 6,
  },
  workflowBand: {
    alignItems: 'flex-start',
    backgroundColor: COLORS.surface,
    flexDirection: 'row',
    marginTop: 10,
    paddingBottom: 16,
    paddingHorizontal: 28,
    paddingTop: 14,
  },
  workflowStep: {
    alignItems: 'center',
    flex: 1,
  },
  workflowMarker: {
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderColor: COLORS.divider,
    borderRadius: 12,
    borderWidth: 1,
    height: 24,
    justifyContent: 'center',
    width: 24,
  },
  workflowMarkerComplete: {
    backgroundColor: COLORS.success,
    borderColor: COLORS.success,
  },
  workflowMarkerActive: {
    backgroundColor: COLORS.brandSoft,
    borderColor: COLORS.brand,
  },
  workflowMarkerFailed: {
    backgroundColor: COLORS.error,
    borderColor: COLORS.error,
  },
  workflowMarkerNumber: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '700',
  },
  workflowConnector: {
    backgroundColor: COLORS.divider,
    flex: 1,
    height: 2,
    marginHorizontal: -16,
    marginTop: 11,
  },
  workflowConnectorComplete: {
    backgroundColor: COLORS.success,
  },
  workflowLabel: {
    color: COLORS.ink,
    fontSize: 12,
    fontWeight: '600',
    marginTop: 7,
    textAlign: 'center',
  },
  workflowLabelPending: {
    color: COLORS.muted,
    fontWeight: '500',
  },
  workflowLabelFailed: {
    color: COLORS.error,
  },
  primaryButton: {
    alignItems: 'center',
    alignSelf: 'stretch',
    backgroundColor: COLORS.brand,
    borderRadius: 8,
    flexDirection: 'row',
    height: 50,
    justifyContent: 'center',
    marginHorizontal: 16,
    marginTop: 16,
  },
  primaryButtonText: {
    color: COLORS.onBrand,
    fontSize: 16,
    fontWeight: '700',
    marginLeft: 9,
  },
  disabled: {
    opacity: 0.45,
  },
  credentialBand: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.divider,
    borderRadius: 8,
    borderWidth: 1,
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 14,
  },
  credentialRow: {
    alignItems: 'center',
    flexDirection: 'row',
    minHeight: 48,
  },
  credentialLabel: {
    color: COLORS.secondary,
    fontSize: 13,
    width: 58,
  },
  credentialValue: {
    color: COLORS.ink,
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'right',
  },
  credentialSeparator: {
    backgroundColor: COLORS.divider,
    height: StyleSheet.hairlineWidth,
  },
  warningBand: {
    alignItems: 'flex-start',
    backgroundColor: COLORS.warningSoft,
    borderRadius: 6,
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  warningText: {
    color: COLORS.warningInk,
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
    marginLeft: 8,
  },
  progressTrack: {
    alignSelf: 'stretch',
    backgroundColor: COLORS.divider,
    borderRadius: 2,
    height: 4,
    marginTop: 13,
    overflow: 'hidden',
  },
  progressValue: {
    backgroundColor: COLORS.brand,
    borderRadius: 2,
    height: 4,
  },
  progressLabel: {
    color: COLORS.brand,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 6,
    textAlign: 'right',
  },
  noticeBand: {
    alignItems: 'flex-start',
    borderRadius: 6,
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 14,
    padding: 12,
  },
  noticeError: {
    backgroundColor: COLORS.errorSoft,
  },
  noticeSuccess: {
    backgroundColor: COLORS.successSoft,
  },
  noticeText: {
    flex: 1,
    marginLeft: 9,
  },
  noticeTitle: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: '700',
  },
  noticeDetail: {
    color: COLORS.secondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 3,
  },
  sectionHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 26,
    minHeight: 44,
    paddingHorizontal: 16,
  },
  sectionTitle: {
    color: COLORS.ink,
    fontSize: 18,
    fontWeight: '700',
  },
  sectionMeta: {
    color: COLORS.secondary,
    fontSize: 12,
    marginTop: 4,
  },
  downloadAllButton: {
    alignItems: 'center',
    borderColor: COLORS.divider,
    borderRadius: 7,
    borderWidth: 1,
    flexDirection: 'row',
    height: 38,
    paddingHorizontal: 12,
  },
  downloadAllText: {
    color: COLORS.brand,
    fontSize: 13,
    fontWeight: '700',
    marginLeft: 6,
  },
  fileSurface: {
    backgroundColor: COLORS.surface,
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 10,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  fileTileShell: {
    padding: 5,
    width: '33.3333%',
  },
  fileTile: {
    minWidth: 0,
  },
  filePreview: {
    alignItems: 'center',
    aspectRatio: 1,
    backgroundColor: COLORS.brandSoft,
    borderRadius: 8,
    justifyContent: 'center',
    overflow: 'hidden',
    width: '100%',
  },
  filePreviewVideo: {
    backgroundColor: '#EAF7F4',
  },
  filePreviewAudio: {
    backgroundColor: '#FFF2F0',
  },
  playBadge: {
    alignItems: 'center',
    backgroundColor: 'rgba(23, 32, 46, 0.72)',
    borderRadius: 18,
    height: 36,
    justifyContent: 'center',
    position: 'absolute',
    width: 36,
  },
  downloadBadge: {
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.9)',
    borderRadius: 15,
    height: 30,
    justifyContent: 'center',
    position: 'absolute',
    right: 7,
    top: 7,
    width: 30,
  },
  fileName: {
    color: COLORS.ink,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 7,
  },
  fileMeta: {
    color: COLORS.secondary,
    fontSize: 10,
    marginTop: 2,
  },
  emptyState: {
    alignItems: 'center',
    minHeight: 190,
    paddingBottom: 32,
    paddingTop: 34,
    width: '100%',
  },
  emptyIcon: {
    alignItems: 'center',
    backgroundColor: COLORS.canvas,
    borderRadius: 8,
    height: 50,
    justifyContent: 'center',
    width: 50,
  },
  emptyTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 14,
  },
  emptyDetail: {
    color: COLORS.secondary,
    fontSize: 12,
    marginTop: 6,
  },
  importOverlay: {
    alignItems: 'center',
    backgroundColor: 'rgba(16, 24, 36, 0.48)',
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  importDialog: {
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    maxWidth: 360,
    paddingHorizontal: 24,
    paddingVertical: 28,
    width: '100%',
  },
  importIcon: {
    alignItems: 'center',
    backgroundColor: COLORS.brandSoft,
    borderRadius: 8,
    height: 72,
    justifyContent: 'center',
    width: 72,
  },
  importTitle: {
    color: COLORS.ink,
    fontSize: 20,
    fontWeight: '700',
    marginTop: 18,
  },
  importCount: {
    color: COLORS.brand,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 8,
  },
  importFile: {
    color: COLORS.secondary,
    fontSize: 12,
    marginTop: 5,
    maxWidth: '100%',
  },
  importCancelButton: {
    alignItems: 'center',
    borderColor: COLORS.divider,
    borderRadius: 7,
    borderWidth: 1,
    height: 42,
    justifyContent: 'center',
    marginTop: 18,
    width: '100%',
  },
  importCancelText: {
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: '600',
  },
});
