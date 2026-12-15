import OperationGuide from './src/OperationGuide';
import ConnectionGuide from './src/ConnectionGuide';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from 'react-native-vector-icons/Feather';
import {DP_TYPE} from './src/utils/v3Protocol';
import {step1, step2, step1En, step2En} from './src/wifiGuideImages';
import Svg, {Path} from 'react-native-svg';
import AiStudio from './src/AiStudio';
import ImportedMedia from './src/ImportedMedia';
import RNFS from 'react-native-fs';
import {createLocalMediaStore} from './src/services/localMedia';
import {createTranslator} from './src/i18n';
import {
  createHotspotMediaClient,
  stopMediaDownload,
} from './src/services/glassesApi';
import {
  prepareOpusFile,
  removeLocalFiles,
  saveAudioDocuments,
} from './src/services/documentExport';
import {closePanel, notifyPanelReady, openDeviceManagement, openFirmwareUpgrade} from './src/services/host';
import {
  formatDeviceId,
} from './src/services/roleApi';
import {
  connectDeviceHotspot,
  saveMediaToGallery,
} from './src/services/nativeFeatures';
import {createV3BleSession} from './src/services/v3BleSession';
import NativeLocalStorage from './specs/NativeLocalStorage';
import {JdAccount, JD_BIND_PROFILE} from './src/services/jdAccount';
import {createJdActivation} from './src/services/jdActivation';
import {jdErrorMessageKey} from './src/services/jdIdentity';
import {
  getExtension,
  getMediaKind,
  parseQuery,
  sortMediaFiles,
} from './src/utils/protocol';

type Phase =
  | 'ble-preparing'
  | 'device-ready'
  | 'ap-ready'
  | 'wifi-connecting'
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
  status: 'downloading' | 'cancelling' | 'processing' | 'saving' | 'complete';
};

type Notice = {
  kind: 'success' | 'error' | 'toast';
  title: string;
  detail?: string;
} | null;

type MediaFilter = 'all' | 'image' | 'video' | 'audio';
type PageView = 'device' | 'gallery' | 'ai';

type DeviceInfo = {
  pid?: string;
  deviceId: string;
  serialNumber?: string;
};

type CharacterRole = {
  id: string;
  name: string;
  title: string;
  description: string;
  avatar: string;
  language: string;
  isDefault: boolean;
  isPublic: boolean;
};

const MEDIA_FILTERS: Array<{key: MediaFilter; label: string}> = [
  {key: 'all', label: 'filterAll'},
  {key: 'image', label: 'filterPhotos'},
  {key: 'video', label: 'filterVideos'},
  {key: 'audio', label: 'filterAudio'},
];

const VIDEO_TYPES = [
  {value: 0, label: 'videoTypeNormal'},
  {value: 1, label: 'videoTypeTimelapse'},
];

const TIMELAPSE_SCENES = [
  {value: 1, label: 'timelapseCycling', detail: 'timelapseCyclingDetail'},
  {value: 2, label: 'timelapseSunrise', detail: 'timelapseSunriseDetail'},
];

const HOTSPOT_VERIFY_TIMEOUT_MS = 20000;
const HOTSPOT_VERIFY_INTERVAL_MS = 1200;

function firmwareIsCurrent(installed: string, latest: string) {
  if (!installed || !latest) return false;
  if (installed === latest) return true;
  const numericVersion = /^v?\d+(?:\.\d+)*$/i;
  if (!numericVersion.test(installed) || !numericVersion.test(latest)) return false;
  const current = installed.replace(/^v/i, '').split('.').map(Number);
  const target = latest.replace(/^v/i, '').split('.').map(Number);
  for (let i = 0; i < Math.max(current.length, target.length); i++) {
    const difference = (current[i] ?? 0) - (target[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

function isLinkFlag(unit: {id: number; type: number; value: unknown; raw: Uint8Array}) {
  return unit.id >= 71 && unit.id <= 73 && unit.type === DP_TYPE.BOOL && unit.raw.length === 1 &&
    (unit.value === 0 || unit.value === 1);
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
    domain: String(firstValue(query.domain, props?.domain) || '').trim().replace(/\/+$/, ''),
    productId: String(firstValue(query.pid, props?.pid) || '').trim(),
    uid: String(firstValue(query.uid, props?.uid) || ''),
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
  const media = useMemo(() => createHotspotMediaClient(ble), [ble]);
  const localMedia = useMemo(() => createLocalMediaStore({
    fs: RNFS, storage: NativeLocalStorage, scope: `${launch.uid}:${launch.deviceId || launch.mac}`,
  }), [launch.uid, launch.deviceId, launch.mac]);
  const [importedItems, setImportedItems] = useState<any[]>([]);
  const [gallerySource, setGallerySource] = useState<'glasses' | 'phone'>('glasses');
  useEffect(() => {
    let active = true;
    setImportedItems([]);
    void localMedia.list().then(items => {
      if (active) {
        setImportedItems(items);
        if (items.length) setGallerySource('phone');
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [localMedia]);
  const jdLanguage = launch.lang.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
  const jdAccount = useMemo(() => new JdAccount({hostUid: launch.uid, language: jdLanguage}), [launch.uid, jdLanguage]);
  const jdActivation = useMemo(() => createJdActivation({
    account: jdAccount,
    getIdentity: () => ble.getJdIdentity(),
    storage: NativeLocalStorage,
    language: jdLanguage,
    profile: JD_BIND_PROFILE,
  }), [ble, jdAccount, jdLanguage]);
  const jdEpochRef = useRef(0);
  const [jdStatus, setJdStatus] = useState<'idle' | 'loading' | 'success' | 'failed'>('idle');
  const jdInFlightRef = useRef(false);
  const bleLifecycleRef = useRef({ble, generation: 0});
  const [phase, setPhase] = useState<Phase>('ble-preparing');
  const [apInfo, setApInfo] = useState<ApInfo | null>(null);
  const [apPreparing, setApPreparing] = useState(false);
  const apReadyRef = useRef(false);
  const [files, setFiles] = useState<string[]>([]);
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all');
  const [pageView, setPageView] = useState<PageView>('device');
  const [download, setDownload] = useState<DownloadState | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(current => current === notice ? null : current),
      notice.kind === 'error' ? 8000 : 2500);
    return () => clearTimeout(timer);
  }, [notice]);
  const [workflowStage, setWorkflowStage] = useState('connecting');
  const [failedStage, setFailedStage] = useState<string | null>(null);
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [battery, setBattery] = useState<number | null>(null);
  const [mainFirmwareVersion, setMainFirmwareVersion] = useState('');
  const [linkFlags, setLinkFlags] = useState<Record<number, boolean>>({});
  const linkRevisions = useRef<Record<number, number>>({});
  const readGeneration = useRef(0);
  const resetLinkFlags = useCallback(() => {
    readGeneration.current++;
    linkRevisions.current = {};
    setLinkFlags({});
  }, []);
  const [currentJdRole, setCurrentJdRole] = useState<any>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [roles, setRoles] = useState<CharacterRole[]>([]);
  const [rolesLoading, setRolesLoading] = useState(false);
  const [rolesError, setRolesError] = useState(false);
  const [selectedCharacterId, setSelectedCharacterId] = useState('');
  const [pendingCharacterId, setPendingCharacterId] = useState('');
  const [roleStatus, setRoleStatus] = useState<number | null>(null);
  const [cameraState, setCameraState] = useState<number | null>(null);
  const [videoType, setVideoType] = useState<number | null>(null);
  const [cameraMode, setCameraMode] = useState<number | null>(null);
  const cameraChipStateRef = useRef<number | null>(null);
  const [cameraModeBusy, setCameraModeBusy] = useState(false);
  const cameraModeInFlightRef = useRef(false);
  const [timelapseScene, setTimelapseScene] = useState<number | null>(null);
  const [videoSettingBusy, setVideoSettingBusy] = useState(false);
  const [callAutoRecord, setCallAutoRecord] = useState<boolean | null>(null);
  const [recordingState, setRecordingState] = useState<number | null>(null);
  const [callRecordBusy, setCallRecordBusy] = useState(false);
  const callRecordInFlightRef = useRef(false);
  const [wifiWaitLong, setWifiWaitLong] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [connectionGuide, setConnectionGuide] = useState<'audio' | 'pan' | null>(null);
  const [showIosWifiGuide, setShowIosWifiGuide] = useState(false);
  const [otaOpening, setOtaOpening] = useState(false);
  const otaOpeningRef = useRef(false);
  const otaLeftAppRef = useRef(false);
  const otaNavigationRef = useRef(0);
  const otaResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const otaRecoveringRef = useRef(false);
  const [bleFailure, setBleFailure] = useState<any>(null);
  const retryPending = useRef(false);
  const retryConnection = async () => {
    if (retryPending.current || otaOpeningRef.current || ble.isAuthenticated()) return;
    retryPending.current = true;
    setBleFailure(null);
    setNotice(null);
    setPhase('ble-preparing');
    try { await ble.ensureAuthenticated(); }
    catch (error) { if (mountedRef.current) { setBleFailure(error); setPhase('error'); } }
    finally { retryPending.current = false; }
  };
  const [bleReady, setBleReady] = useState(false);
  const firmwareDomain = launch.domain && !launch.domain.includes('://')
    ? 'https://' + launch.domain : launch.domain;
  const firmwarePid = bleReady ? launch.productId || deviceInfo?.pid : undefined;
  const [latestFirmware, setLatestFirmware] = useState('');
  useEffect(() => {
    setLatestFirmware('');
    if (!firmwarePid || !/^https?:\/\/[^/?#]+$/i.test(firmwareDomain)) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const query = 'device_product_id=' + encodeURIComponent(firmwarePid) + '&lang=' + encodeURIComponent(launch.lang);
    fetch(firmwareDomain + '/api/v2/device/firmware_version?' + query, {signal: controller.signal})
      .then(async response => {
        if (!response.ok) return;
        const body = await response.json();
        const version = body?.info?.firmware_version;
        if (!controller.signal.aborted && String(body?.ret) === '1' && typeof version === 'string') {
          setLatestFirmware(version.trim());
        }
      })
      .catch(() => {}) // Version discovery is optional when only glasses Wi-Fi is available.
      .finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [firmwarePid, firmwareDomain, launch.lang]);

  const mountedRef = useRef(true);
  const workflowStageRef = useRef('connecting');
  const phaseRef = useRef<Phase>('ble-preparing');
  const requestRef = useRef(0);
  const activeDownloadJobRef = useRef<number | string | null>(null);
  const cancelRequestedRef = useRef(false);
  const downloadInFlightRef = useRef(false);
  const audioSourcesRef = useRef(
    new Map<string, {path: string; fileName: string; size: number}>(),
  );
  const rolesRef = useRef<CharacterRole[]>([]);
  const deviceInfoRef = useRef<DeviceInfo | null>(null);
  const pendingCharacterRef = useRef('');
  const prepareApInFlightRef = useRef(false);
  const wifiConnectInFlightRef = useRef(false);
  const wifiWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitingForIosWifi = useRef(false);
  const busy =
    otaOpening || aiBusy || apPreparing ||
    phase === 'ble-preparing' ||
    phase === 'wifi-connecting' ||
    phase === 'checking' ||
    phase === 'downloading';
  const connected = phase === 'connected' || phase === 'downloading';
  const orderedFiles = useMemo<string[]>(() => sortMediaFiles(files), [files]);
  const visibleFiles = useMemo(
    () =>
      mediaFilter === 'all'
        ? orderedFiles
        : orderedFiles.filter(
            (fileName: string) => getMediaKind(fileName) === mediaFilter,
          ),
    [mediaFilter, orderedFiles],
  );

  phaseRef.current = phase;
  rolesRef.current = roles;
  deviceInfoRef.current = deviceInfo;
  pendingCharacterRef.current = pendingCharacterId;

  const localizeError = useCallback(
    (error: any) => {
      const errorCode = String(error?.code || error?.message || '');
      if (errorCode === 'LOCAL_MEDIA_SAVE_FAILED') return t('localMediaSaveFailed');
      if (errorCode.startsWith('JD_')) return t(jdErrorMessageKey(errorCode));
      if (errorCode.startsWith('DEVICE_WIFI_')) {
        return t('wifiConnectionFailed');
      }
      if (errorCode.startsWith('GALLERY_')) {
        return t('gallerySaveFailed');
      }
      if (errorCode.startsWith('DOCUMENT_')) {
        if (
          errorCode === 'DOCUMENT_SOURCE_UNREADABLE' ||
          errorCode === 'DOCUMENT_OPUS_TRUNCATED'
        ) {
          return t('fileReadFailed');
        }
        if (errorCode.startsWith('DOCUMENT_OPUS_')) {
          return t('fileFormatFailed');
        }
        if (errorCode === 'DOCUMENT_AUDIO_TOO_LARGE') {
          return t('fileTooLarge');
        }
        if (errorCode === 'DOCUMENT_EXPORT_UNAVAILABLE') {
          return t('fileSaveUnavailable');
        }
        if (errorCode === 'DOCUMENT_PREPARE_FAILED') {
          return t('filePrepareFailed');
        }
        return t('fileSaveFailed');
      }
      if (errorCode.startsWith('ROLE_')) {
        return t('roleLoadFailed');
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
          return t('hotspotStartTimeout');
        case 'V3_AP_FAILED':
          return t('hotspotStartFailed');
        case 'V3_AP_NOT_READY':
          return t('hotspotNotReady');
        case 'V3_AP_INFO_INVALID':
          return t('hotspotUnavailable');
        case 'V3_DEVICE_ERROR':
          return t('glassesBusy');
        case 'V3_DP_SET_FAILED':
          return t('roleRejected');
        case 'V3_CHARACTER_ID_INVALID':
          return t('roleInvalid');
        case 'V3_ROLE_SWITCH_TIMEOUT':
          return t('roleTimeout');
        case 'V3_RECORDING_BUSY':
          return t('stopRecordingFirst');
        case 'V3_CAMERA_MODE_BUSY':
          return t('cameraModeBusyHint');
        case 'V3_CAMERA_MODE_INVALID':
          return t('videoSettingInvalid');
        case 'V3_VIDEO_TYPE_INVALID':
        case 'V3_TIMELAPSE_SCENE_INVALID':
          return t('videoSettingInvalid');
        default:
          return t('networkError');
      }
    },
    [t],
  );

  const loadRoles = useCallback(
    async (identity: string, silent = false) => {
      if (!identity) return;
      const epoch = jdEpochRef.current;
      if (!silent) setRolesLoading(true);
      setRolesError(false);
      try {
        const isCurrent = () => mountedRef.current && jdEpochRef.current === epoch && ble.isAuthenticated();
        const info = await ble.getJdIdentity();
        if (!isCurrent()) return;
        const result = await jdAccount.roleConfiguration(info.aiMac, {isCurrent});
        if (!isCurrent()) return;
        if (!mountedRef.current) return;
        setRoles(result.roles);
        setCurrentJdRole(result.currentRole);
        setSelectedCharacterId(result.currentCharacterId);
      } catch (error) {
        console.warn('[AiGlassesPanel] role query failed', error);
        if (!mountedRef.current || epoch !== jdEpochRef.current) return;
        setRolesError(true);
        if (!silent) {
          setNotice({
            kind: 'error',
            title: t('roleLoadTitle'),
            detail: localizeError(error),
          });
        }
      } finally {
        if (mountedRef.current && epoch === jdEpochRef.current) setRolesLoading(false);
      }
    },
    [ble, jdAccount, localizeError, t],
  );

  const configurationReads = useRef(0);
  const lastLinkRefresh = useRef(0);
  const readDeviceConfiguration = useCallback(async (linkStatusOnly = false) => {
    if (linkStatusOnly) {
      if (!ble.isConnected() || !ble.isAuthenticated() || otaOpeningRef.current || otaRecoveringRef.current) return;
      if (configurationReads.current || Date.now() - lastLinkRefresh.current < 1000) return;
      lastLinkRefresh.current = Date.now();
    }
    configurationReads.current++;
    const generation = ++readGeneration.current;
    const revisions = {...linkRevisions.current};
    try {
      const configuration = await ble.readConfiguration(linkStatusOnly);
      if (!mountedRef.current) return;
      if (!linkStatusOnly && configuration.deviceInfo) setDeviceInfo(configuration.deviceInfo);
      if (generation === readGeneration.current && ble.isAuthenticated()) {
        const values: Record<number, boolean> = {};
        for (const unit of configuration.connectionUnits) {
          if (isLinkFlag(unit)) values[unit.id] = unit.value === 1;
        }
        setLinkFlags(current => {
          const next = {...current};
          for (const id of [71, 72, 73]) {
            if (revisions[id] !== linkRevisions.current[id]) continue;
            if (values[id] !== undefined) next[id] = values[id];
          }
          return next;
        });
      }
      if (linkStatusOnly) return;
      if (configuration.cameraMode != null) setCameraMode(configuration.cameraMode);
      if (configuration.cameraChipState != null) cameraChipStateRef.current = configuration.cameraChipState;
      if (configuration.callAutoRecord != null) setCallAutoRecord(configuration.callAutoRecord);
      if (configuration.recordingState != null) setRecordingState(configuration.recordingState);
      if (configuration.battery != null) setBattery(configuration.battery);
      if (typeof configuration.mainFirmwareVersion === 'string' && configuration.mainFirmwareVersion.trim()) {
        setMainFirmwareVersion(configuration.mainFirmwareVersion.trim());
      }
      if (configuration.cameraState != null) {
        setCameraState(configuration.cameraState);
      }
      if (configuration.videoType != null) setVideoType(configuration.videoType);
      if (configuration.timelapseScene != null) {
        setTimelapseScene(configuration.timelapseScene);
      }
    } catch (error) {
      console.warn('[AiGlassesPanel] device configuration read failed', error);
    } finally {
      configurationReads.current--;
    }
  }, [ble]);

  useEffect(() => {
    let wasBackgrounded = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') wasBackgrounded = true;
      if (state !== 'active' || !wasBackgrounded) return;
      wasBackgrounded = false;
      void readDeviceConfiguration(true);
    });
    return () => subscription.remove();
  }, [readDeviceConfiguration]);

  const activateJd = useCallback(async () => {
    if (!ble.isAuthenticated() || jdInFlightRef.current) return;
    const epoch = jdEpochRef.current;
    const isCurrent = () => mountedRef.current && jdEpochRef.current === epoch && ble.isAuthenticated();
    jdInFlightRef.current = true;
    setJdStatus('loading');
    jdAccount.clearBotCache();
    try {
      await jdActivation.run(isCurrent);
      if (isCurrent()) {
        setJdStatus('success');
        await loadRoles(ble.getDeviceInfo()?.deviceId || '', true);
      }
    } catch (error) {
      // Keep credentials and server response bodies out of RN console logs.
      console.warn('[AiGlassesPanel] JD activation failed', (error as any)?.code || 'JD_ACTIVATION_FAILED');
      if (isCurrent()) setJdStatus('failed');
    } finally {
      if (jdEpochRef.current === epoch) jdInFlightRef.current = false;
    }
  }, [ble, jdAccount, jdActivation, loadRoles]);

  const chooseCallAutoRecord = useCallback(async (enabled: boolean) => {
    if (callRecordInFlightRef.current || !ble.isAuthenticated()) return;
    callRecordInFlightRef.current = true;
    setCallRecordBusy(true);
    try {
      const next = await ble.setCallAutoRecord(enabled);
      if (mountedRef.current) setCallAutoRecord(next);
    } catch (error) {
      if (mountedRef.current) setNotice({
        kind: 'error', title: t('callRecordFailed'),
        detail: (error as any)?.code === 'V3_DP_SET_FAILED'
          ? t('callRecordRejected') : localizeError(error),
      });
    } finally {
      callRecordInFlightRef.current = false;
      if (mountedRef.current) setCallRecordBusy(false);
    }
  }, [ble, localizeError, t]);

  const refreshRecordingState = useCallback(async () => {
    try {
      const state = await ble.getRecordingState();
      if (mountedRef.current && state != null) setRecordingState(state);
    } catch (error) {
      console.warn('[AiGlassesPanel] recording state read failed', error);
    }
  }, [ble]);

  const chooseRole = useCallback(
    async (role: CharacterRole) => {
      if (
        jdStatus !== 'success' ||
        pendingCharacterRef.current ||
        role.id === selectedCharacterId
      ) {
        return;
      }
      pendingCharacterRef.current = role.id;
      const epoch = jdEpochRef.current;
      setPendingCharacterId(role.id);
      setRoleStatus(1);
      setNotice(null);
      try {
        const isCurrent = () => mountedRef.current && jdEpochRef.current === epoch && ble.isAuthenticated();
        const info = await ble.getJdIdentity();
        if (!isCurrent()) return;
        await jdAccount.bindRole(info.aiMac, role.id, {isCurrent});
        if (!isCurrent()) return;
        const confirmed = await jdAccount.roleConfiguration(info.aiMac, {isCurrent});
        if (!isCurrent()) return;
        setRoles(confirmed.roles);
        setCurrentJdRole(confirmed.currentRole);
        setSelectedCharacterId(confirmed.currentCharacterId);
        pendingCharacterRef.current = '';
        setPendingCharacterId('');
        setRoleStatus(0);
        setNotice({kind: confirmed.currentCharacterId === role.id ? 'success' : 'error',
          title: t(confirmed.currentCharacterId === role.id ? 'roleChanged' : 'roleNeedsConfirmation'),
          detail: confirmed.currentCharacterId === role.id ? role.name : t('roleConfirmLater')});
      } catch (error) {
        console.warn('[AiGlassesPanel] role switch failed', error);
        if (!mountedRef.current || epoch !== jdEpochRef.current) return;
        pendingCharacterRef.current = '';
        setPendingCharacterId('');
        setRoleStatus(0);
        setNotice({
          kind: 'error',
          title: t('roleChangeFailed'),
          detail: localizeError(error),
        });
      }
    },
    [ble, jdAccount, jdStatus, localizeError, selectedCharacterId, t],
  );

  const chooseVideoType = useCallback(
    async (value: number) => {
      if (videoSettingBusy || value === videoType) return;
      if (cameraState === 1) {
        setNotice({
          kind: 'error',
          title: t('videoSettingFailed'),
          detail: t('stopRecordingFirst'),
        });
        return;
      }
      setVideoSettingBusy(true);
      setNotice(null);
      try {
        const next = await ble.setVideoType(value);
        if (!mountedRef.current) return;
        setVideoType(next);
        setNotice({
          kind: 'success',
          title: t('videoSettingSaved'),
          detail: t(next === 1 ? 'videoTypeTimelapse' : 'videoTypeNormal'),
        });
      } catch (error) {
        console.warn('[AiGlassesPanel] video type update failed', error);
        if (!mountedRef.current) return;
        setNotice({
          kind: 'error',
          title: t('videoSettingFailed'),
          detail: localizeError(error),
        });
      } finally {
        if (mountedRef.current) setVideoSettingBusy(false);
      }
    },
    [ble, cameraState, localizeError, t, videoSettingBusy, videoType],
  );

  const chooseCameraMode = useCallback(async (value: number) => {
    if (cameraModeInFlightRef.current || !ble.isAuthenticated() || value === cameraMode) return;
    cameraModeInFlightRef.current = true;
    setCameraModeBusy(true);
    setNotice(null);
    try {
      const next = await ble.setCameraMode(value);
      if (!mountedRef.current) return;
      setCameraMode(next);
      setNotice({kind: 'success', title: t('cameraModeSaved'),
        detail: t(next === 1 ? 'cameraPerformance' : 'cameraPowerSaving')});
      // DP70 is the saved policy. DP9 is runtime state and must not override it.
      void ble.getCameraChipState().then(state => {
        if (mountedRef.current) cameraChipStateRef.current = state;
      }).catch(error => console.warn('[AiGlassesPanel] camera chip state read failed', error?.code));
    } catch (error) {
      if (mountedRef.current) setNotice({kind: 'error', title: t('cameraModeFailed'),
        detail: (error as any)?.code === 'V3_DP_SET_FAILED' ? t('cameraModeRejected') : localizeError(error)});
    } finally {
      cameraModeInFlightRef.current = false;
      if (mountedRef.current) setCameraModeBusy(false);
    }
  }, [ble, cameraMode, localizeError, t]);

  const chooseTimelapseScene = useCallback(
    async (value: number) => {
      if (videoSettingBusy || value === timelapseScene) return;
      if (cameraState === 1) {
        setNotice({
          kind: 'error',
          title: t('videoSettingFailed'),
          detail: t('stopRecordingFirst'),
        });
        return;
      }
      setVideoSettingBusy(true);
      setNotice(null);
      try {
        const next = await ble.setTimelapseScene(value);
        if (!mountedRef.current) return;
        setTimelapseScene(next);
        const scene = TIMELAPSE_SCENES.find(item => item.value === next);
        setNotice({
          kind: 'success',
          title: t('videoSettingSaved'),
          detail: scene ? t(scene.label) : t('timelapseUnknown', next),
        });
      } catch (error) {
        console.warn('[AiGlassesPanel] timelapse scene update failed', error);
        if (!mountedRef.current) return;
        setNotice({
          kind: 'error',
          title: t('videoSettingFailed'),
          detail: localizeError(error),
        });
      } finally {
        if (mountedRef.current) setVideoSettingBusy(false);
      }
    },
    [ble, cameraState, localizeError, t, timelapseScene, videoSettingBusy],
  );

  const galleryVisible = pageView === 'gallery' && gallerySource === 'glasses';
  const galleryVisibleRef = useRef(galleryVisible);
  galleryVisibleRef.current = galleryVisible;
  const galleryRead = useRef<{id: number; retryUntil: number; promise: Promise<boolean>} | null>(null);

  const checkConnection = useCallback((retry = false) => {
    if (!apInfo?.baseUrl || !apReadyRef.current || !galleryVisibleRef.current ||
        downloadInFlightRef.current || phaseRef.current === 'downloading') return Promise.resolve(false);
    const deadline = retry ? Date.now() + HOTSPOT_VERIFY_TIMEOUT_MS : 0;
    const existing = galleryRead.current;
    if (existing && existing.id === requestRef.current) {
      if (retry && !existing.retryUntil) existing.retryUntil = deadline;
      return existing.promise;
    }
    const id = ++requestRef.current;
    const current = () => mountedRef.current && galleryVisibleRef.current && apReadyRef.current &&
      id === requestRef.current && !downloadInFlightRef.current;
    if (phaseRef.current !== 'connected') setPhase('checking');
    setFailedStage(null);
    setNotice(null);
    workflowStageRef.current = 'checking-http';
    setWorkflowStage('checking-http');
    const read = {id, retryUntil: deadline, promise: Promise.resolve(false)};
    galleryRead.current = read;
    read.promise = (async () => {
      while (current()) {
        try {
          const snapshot = await media.getDeviceSnapshot(apInfo.baseUrl);
          if (!current()) return false;
          setFiles(snapshot.files);
          setPhase('connected');
          setShowIosWifiGuide(false);
          waitingForIosWifi.current = false;
          workflowStageRef.current = 'complete';
          setWorkflowStage('complete');
          return true;
        } catch (error) {
          if (!current()) return false;
          if (Date.now() < read.retryUntil) {
            await wait(HOTSPOT_VERIFY_INTERVAL_MS);
            continue;
          }
          console.warn('[AiGlassesPanel] content check failed', error);
          setPhase('error');
          setFailedStage('checking-http');
          return false;
        }
      }
      return false;
    })().finally(() => {
      if (galleryRead.current === read) galleryRead.current = null;
    });
    return read.promise;
  }, [apInfo, media]);

  const prepareAp = useCallback(async () => {
    if (prepareApInFlightRef.current) return;
    prepareApInFlightRef.current = true;
    setApPreparing(true);
    const requestId = ++requestRef.current;
    apReadyRef.current = false;
    setApInfo(null);
    setPhase('ble-preparing');
    workflowStageRef.current = 'connecting';
    setWorkflowStage('connecting');
    setFailedStage(null);
    setNotice(null);
    try {
      const value = await ble.bootstrapAp();
      if (!mountedRef.current || requestId !== requestRef.current) return;
      apReadyRef.current = true;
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
        title: t(ble.isAuthenticated() ? 'hotspotPreparationFailed' : 'bleSetupFailed'),
        detail: localizeError(error),
      });
    } finally {
      prepareApInFlightRef.current = false;
      if (mountedRef.current) setApPreparing(false);
    }
  }, [ble, localizeError, t]);

  useEffect(() => {
    if (!galleryVisible) return;
    if (!apReadyRef.current && phaseRef.current !== 'downloading') void prepareAp();
    // Prepare once on entry. A subsequent AP shutdown waits for a user retry.
  }, [galleryVisible, prepareAp]);

  useEffect(() => {
    if (!galleryVisible || !apInfo) return;
    void checkConnection();
    const unsubscribe = ble.onHotspotJoin(() => {
      if (AppState.currentState === 'active' && !wifiConnectInFlightRef.current) {
        void checkConnection(true);
      }
    });
    return () => {
      unsubscribe();
      if (galleryRead.current?.id === requestRef.current) {
        requestRef.current++;
        if (mountedRef.current) {
          setPhase(previous => previous === 'checking' ? (apReadyRef.current ? 'ap-ready' : 'device-ready') : previous);
        }
      }
      waitingForIosWifi.current = false;
    };
  }, [galleryVisible, apInfo, checkConnection, ble]);

  useEffect(() => {
    const generation = bleLifecycleRef.current.generation + 1;
    bleLifecycleRef.current = {ble, generation};
    mountedRef.current = true;
    ble.start();
    const removeState = ble.onStateChange(state => {
      if (!mountedRef.current) return;
      if (state.deviceInfo) setDeviceInfo(state.deviceInfo);
      if (state.stage === 'error') {
        setFailedStage(state.failedStage || workflowStageRef.current);
      } else {
        workflowStageRef.current = state.stage;
        setWorkflowStage(state.stage);
        setFailedStage(state.stage === 'disconnected' ? 'disconnected' : null);
      }
      if (state.stage === 'disconnected') {
        resetLinkFlags();
        setBleFailure({code: 'BLE_DISCONNECTED'});
        setMainFirmwareVersion('');
        jdAccount.clearBotCache();
        pendingCharacterRef.current = '';
        setPendingCharacterId('');
        setRoles([]);
        setCurrentJdRole(null);
        setSelectedCharacterId('');
        setRolesLoading(false);
        jdEpochRef.current += 1;
        jdInFlightRef.current = false;
        setJdStatus('idle');
        setBleReady(false);
        setPhase('error');
        setNotice({
          kind: 'error',
          title: t('bleSetupFailed'),
          detail: t('bleConnectFailed'),
        });
      } else if (state.stage === 'error' && state.error) {
        if (!ble.isAuthenticated()) { setBleReady(false); setBleFailure(state.error); }
        setPhase('error');
        setNotice({
          kind: 'error',
          title: t('bleSetupFailed'),
          detail: localizeError(state.error),
        });
      }
      if (state.stage === 'authenticated' && state.deviceInfo) {
        void activateJd();
        setBleFailure(null);
        setBleReady(true);
        if (
          phaseRef.current === 'ble-preparing' ||
          phaseRef.current === 'device-ready' ||
          phaseRef.current === 'error'
        ) {
          setPhase('device-ready');
        }
        void readDeviceConfiguration();

      }
    });
    const removeDp = ble.onDpChange(units => {
      if (!mountedRef.current) return;
      units.forEach(unit => {
        if (isLinkFlag(unit)) {
          linkRevisions.current[unit.id] = (linkRevisions.current[unit.id] || 0) + 1;
          setLinkFlags(current => ({...current, [unit.id]: unit.value === 1}));
        } else if (unit.id === 1) {
          const value = Number(unit.value);
          if (Number.isInteger(value) && value >= 0 && value <= 100) {
            setBattery(value);
          }
        } else if (unit.id === 33 && Number(unit.value) !== 2 && apReadyRef.current) {
          apReadyRef.current = false;
          setApInfo(null);
          setFiles([]);
          if (activeDownloadJobRef.current != null) {
            stopMediaDownload(activeDownloadJobRef.current);
          }
          if (phaseRef.current !== 'downloading') setPhase('device-ready');
          setNotice({kind: 'error', title: t('connectionFailed'), detail: t('hotspotClosed')});

        } else if (unit.id === 11 && typeof unit.value === 'string' && unit.value.trim()) {
          setMainFirmwareVersion(unit.value.trim());
        } else if (unit.id === 68 && unit.type === 1) {
          if (unit.value === 0 || unit.value === 1) setCallAutoRecord(unit.value === 1);
        } else if (unit.id === 44) {
          const state = Number(unit.value);
          if ([0, 1, 2].includes(state)) setRecordingState(state);
        } else if (unit.id === 50) {
          setCameraState(Number(unit.value));
        } else if (unit.id === 70 && unit.type === 3) {
          if ([0, 1].includes(Number(unit.value))) setCameraMode(Number(unit.value));
        } else if (unit.id === 9) {
          cameraChipStateRef.current = Number(unit.value);
        } else if (unit.id === 64) {
          const value = Number(unit.value);
          if (value === 0 || value === 1) setVideoType(value);
        } else if (unit.id === 65) {
          const value = Number(unit.value);
          if (Number.isInteger(value) && value >= 1) setTimelapseScene(value);
        }
      });
    });
    notifyPanelReady(launch.deviceId);
    const initialBootstrap = setTimeout(() => {
      void ble.ensureAuthenticated().catch(error => {
        console.warn('[AiGlassesPanel] initial BLE connection failed', error);
      });
    }, 300);

    return () => {
      jdEpochRef.current += 1;
      jdAccount.clearBotCache();
      jdInFlightRef.current = false;
      mountedRef.current = false;
      requestRef.current += 1;
      clearTimeout(initialBootstrap);
      if (wifiWaitTimerRef.current) clearTimeout(wifiWaitTimerRef.current);
      removeState();
      resetLinkFlags();
      removeDp();
      if (activeDownloadJobRef.current != null) {
        stopMediaDownload(activeDownloadJobRef.current);
      }
      void media.dispose().finally(() => {
        const current = bleLifecycleRef.current;
        if (current.ble !== ble || current.generation === generation) ble.stop();
      });
      const cachedAudio = Array.from(audioSourcesRef.current.values());
      audioSourcesRef.current.clear();
      void removeLocalFiles(cachedAudio);
    };
  }, [
    activateJd,
    ble,
    launch.deviceId,
    loadRoles,
    localizeError,
    media,
    readDeviceConfiguration,
    t,
  ]);

  useEffect(() => {
    if (!galleryVisible || !apInfo) return;
    let leftApp = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background' || (state === 'inactive' && waitingForIosWifi.current)) {
        leftApp = true;
      } else if (state === 'active' && leftApp) {
        leftApp = false;
        if (wifiConnectInFlightRef.current) return;
        if (waitingForIosWifi.current) setShowIosWifiGuide(false);
        void checkConnection(true);
      }
    });
    return () => subscription.remove();
  }, [galleryVisible, apInfo, checkConnection]);

  const chooseHotspot = useCallback(async () => {
    if (busy || !apInfo || wifiConnectInFlightRef.current) return;
    if (Platform.OS === 'ios') {
      waitingForIosWifi.current = true;
      setNotice(null);
      setShowIosWifiGuide(true);
      return;
    }
    wifiConnectInFlightRef.current = true;
    setPhase('wifi-connecting');
    setWifiWaitLong(false);
    if (wifiWaitTimerRef.current) clearTimeout(wifiWaitTimerRef.current);
    wifiWaitTimerRef.current = setTimeout(() => {
      if (mountedRef.current && wifiConnectInFlightRef.current) {
        setWifiWaitLong(true);
      }
    }, 8000);
    workflowStageRef.current = 'selecting-wifi';
    setWorkflowStage('selecting-wifi');
    setFailedStage(null);
    setNotice(null);

    try {
      await connectDeviceHotspot({
        ssid: apInfo.ssid,
        password: apInfo.password,
        security: apInfo.security || (apInfo.password ? 'wpa2' : 'open'),
        bssid: apInfo.bssid,
      });
      await checkConnection(true);
    } catch (error) {
      waitingForIosWifi.current = false;
      console.warn('[AiGlassesPanel] Wi-Fi connection failed', error);
      if (!mountedRef.current) return;
      setPhase('ap-ready');
      setFailedStage('selecting-wifi');
      setNotice({
        kind: 'error',
        title: t('connectionFailed'),
        detail: localizeError(error),
      });
    } finally {
      wifiConnectInFlightRef.current = false;
      if (wifiWaitTimerRef.current) {
        clearTimeout(wifiWaitTimerRef.current);
        wifiWaitTimerRef.current = null;
      }
      if (mountedRef.current) setWifiWaitLong(false);
    }
  }, [apInfo, busy, checkConnection, localizeError, t]);

  const firmwareCurrent = firmwareIsCurrent(mainFirmwareVersion, latestFirmware);
  const openOta = useCallback(async () => {
    if (busy || otaOpeningRef.current || otaRecoveringRef.current) return;
    if (firmwareCurrent) {
      setNotice({kind: 'toast', title: t('firmwareUpToDate')});
      return;
    }
    otaOpeningRef.current = true;
    otaLeftAppRef.current = false;
    const navigation = ++otaNavigationRef.current;
    setOtaOpening(true);
    jdEpochRef.current += 1;
    waitingForIosWifi.current = false;
    try {
      await media.dispose();
      // Stop the JS session before native OTA takes ownership of the BLE stack.
      ble.stop();
      await openFirmwareUpgrade(launch.deviceId);
    } catch (error) {
      if (!mountedRef.current || navigation !== otaNavigationRef.current || otaLeftAppRef.current) return;
      // iOS can push a native controller without changing AppState. A missing
      // bridge acknowledgement is not proof that native OTA has finished.
      if (Platform.OS === 'ios') return;
      ble.start();
      setNotice({kind: 'error', title: t('otaOpenFailed'), detail: t('otaOpenFailedDetail')});
      void ble.ensureAuthenticated().catch(() => {});
      otaOpeningRef.current = false;
      setOtaOpening(false);
    } finally {
      if (Platform.OS === 'ios' && mountedRef.current && navigation === otaNavigationRef.current) {
        // This flag represents navigation only, never native upgrade progress.
        setOtaOpening(false);
      }
    }
  }, [ble, busy, firmwareCurrent, launch.deviceId, media, t]);

  const resumeOtaPage = useCallback(() => {
    if (!otaOpeningRef.current || otaRecoveringRef.current) return;
    otaNavigationRef.current += 1;
    otaRecoveringRef.current = true;
    otaOpeningRef.current = false;
    otaLeftAppRef.current = false;
    setOtaOpening(false);
    setBleReady(false);
    setApInfo(null);
    apReadyRef.current = false;
    setFiles([]);
    setNotice(null);
    setPhase('ble-preparing');
    otaResumeTimerRef.current = setTimeout(() => {
      otaResumeTimerRef.current = null;
      if (!mountedRef.current) { otaRecoveringRef.current = false; return; }
      void ble.resumeAfterOta().catch(error => {
        console.warn('[AiGlassesPanel] BLE restore after OTA failed', error);
      }).finally(() => { otaRecoveringRef.current = false; });
    }, 600);
  }, [ble]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (!otaOpeningRef.current) return;
      if (state !== 'active') {
        otaLeftAppRef.current = true;
        return;
      }
      if (!otaLeftAppRef.current) return;
      // Unlike Android activities, iOS controller pushes do not delimit AppState.
      // Foregrounding could still leave native OTA on top. Resume on RN touch.
      if (Platform.OS !== 'ios') resumeOtaPage();
    });
    return () => {
      subscription.remove();
      if (otaResumeTimerRef.current) clearTimeout(otaResumeTimerRef.current);
      otaResumeTimerRef.current = null;
    };
  }, [resumeOtaPage]);

  const cancelDownload = useCallback(() => {
    cancelRequestedRef.current = true;
    setDownload(current =>
      current?.status === 'downloading'
        ? {...current, status: 'cancelling'}
        : current,
    );
    if (activeDownloadJobRef.current != null) {
      stopMediaDownload(activeDownloadJobRef.current);
    }
  }, []);

  const downloadFiles = useCallback(
    async (targets: string[]) => {
      if (busy || downloadInFlightRef.current || targets.length === 0) return;
      downloadInFlightRef.current = true;
      cancelRequestedRef.current = false;
      setNotice(null);
      setPhase('downloading');
      let savedCount = 0;
      let retainedCount = 0;
      const pendingAudioExports: Array<{
        path: string;
        fileName: string;
        size: number;
      }> = [];

      try {
        for (let index = 0; index < targets.length; index += 1) {
          const fileName = targets[index];
          if (!mountedRef.current) return;
          if (cancelRequestedRef.current) throw new Error('CANCELLED');
          setDownload({
            fileName,
            progress: 0,
            current: index + 1,
            total: targets.length,
            status: 'downloading',
          });
          const mediaKind = getMediaKind(fileName);
          let importedFile =
            Platform.OS === 'ios' && mediaKind === 'audio'
              ? audioSourcesRef.current.get(fileName)
              : undefined;
          if (!importedFile) {
            const task = await media.startMediaDownload(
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
            if (!mountedRef.current || cancelRequestedRef.current) {
              stopMediaDownload(task.jobId);
            }
            importedFile = await task.promise;
            activeDownloadJobRef.current = null;
          }
          // Keep an independent app-owned copy before native gallery/document
          // exports remove their temporary download source.
          const retained = await localMedia.retain(importedFile, fileName);
          retainedCount += 1;
          if (mountedRef.current) setImportedItems(current => [retained, ...current.filter(item => item.id !== retained.id)]);
          if (Platform.OS === 'ios' && mediaKind === 'audio') {
            audioSourcesRef.current.set(fileName, {...importedFile, fileName});
          }
          if (!mountedRef.current) return;
          if (cancelRequestedRef.current) throw new Error('CANCELLED');
          setDownload(current =>
            current?.fileName === fileName
              ? {...current, progress: 100, status: 'processing'}
              : current,
          );
          if (Platform.OS === 'ios' && mediaKind === 'audio') {
            pendingAudioExports.push({
              path: importedFile.path,
              fileName,
              size: importedFile.size,
            });
            continue;
          }
          if (mediaKind === 'audio' && getExtension(fileName) === 'opus') {
            let preparedOpus;
            let saved = false;
            try {
              preparedOpus = await prepareOpusFile({
                path: importedFile.path,
                fileName,
                size: importedFile.size,
              });
              await saveMediaToGallery(preparedOpus.path, mediaKind);
              saved = true;
            } finally {
              await removeLocalFiles([
                ...(saved ? [{path: importedFile.path}] : []),
                ...(preparedOpus?.temporaryPath
                  ? [{path: preparedOpus.temporaryPath}]
                  : []),
              ]);
            }
          } else {
            await saveMediaToGallery(importedFile.path, mediaKind);
          }
          savedCount += 1;
          setDownload(current =>
            current?.fileName === fileName
              ? {...current, progress: 100, status: 'complete'}
              : current,
          );
          await wait(index === targets.length - 1 ? 800 : 350);
        }

        if (pendingAudioExports.length > 0) {
          const lastAudio = pendingAudioExports[pendingAudioExports.length - 1];
          setDownload({
            fileName: lastAudio.fileName,
            progress: 100,
            current: targets.length,
            total: targets.length,
            status: 'processing',
          });
          await saveAudioDocuments(pendingAudioExports, {
            shouldCancel: () =>
              !mountedRef.current || cancelRequestedRef.current,
            onBeforeSave: () => {
              if (mountedRef.current) setDownload(null);
            },
          });
          pendingAudioExports.forEach(file =>
            audioSourcesRef.current.delete(file.fileName),
          );
          savedCount += pendingAudioExports.length;
          setDownload(current =>
            current ? {...current, status: 'complete'} : current,
          );
          await wait(800);
        }

        try {
          const latestFiles = await media.getMediaFiles(apInfo?.baseUrl);
          if (mountedRef.current) {
            setFiles(
              Array.from(
                new Set([...latestFiles, ...audioSourcesRef.current.keys()]),
              ),
            );
          }
        } catch (_) {
          // Keep the last list if the glasses hotspot has disconnected.
        }
        if (!mountedRef.current) return;
        setPhase('connected');
        if (retainedCount > 0) setGallerySource('phone');
        setNotice({
          kind: 'success',
          title: t('saved'),
          detail: t('savedDetail', savedCount),
        });
      } catch (error) {
        const failure = error as any;
        console.warn('[AiGlassesPanel] import failed', {
          code: failure?.code,
          message: failure?.message,
          details: failure?.details,
        });
        activeDownloadJobRef.current = null;
        if (!mountedRef.current) return;
        setDownload(null);
        setPhase('connected');
        if (retainedCount > 0) setGallerySource('phone');
        setNotice({
          kind: 'error',
          title: t('failed'),
          detail: localizeError(error),
        });
        try {
          const latestFiles = await media.getMediaFiles(apInfo?.baseUrl);
          if (mountedRef.current) {
            setFiles(
              Array.from(
                new Set([...latestFiles, ...audioSourcesRef.current.keys()]),
              ),
            );
          }
        } catch (_) {
          if (mountedRef.current) {
            setFiles(current =>
              Array.from(
                new Set([...current, ...audioSourcesRef.current.keys()]),
              ),
            );
          }
        }
      } finally {
        downloadInFlightRef.current = false;
        cancelRequestedRef.current = false;
        activeDownloadJobRef.current = null;
        if (mountedRef.current) {
          setDownload(null);
        }
      }
    },
    [apInfo, busy, localizeError, localMedia, media, t],
  );

  const galleryStatusTitle =
    phase === 'ble-preparing' || phase === 'device-ready'
      ? t('blePreparing')
      : phase === 'ap-ready'
      ? t('apReady')
      : phase === 'wifi-connecting'
      ? t('wifiConnecting')
      : phase === 'checking'
      ? t('checking')
      : connected
      ? t('connected')
      : phase === 'error'
      ? t('connectionFailed')
      : t('disconnected');

  const galleryStatusColor = connected
    ? COLORS.success
    : phase === 'ap-ready'
    ? COLORS.brand
    : phase === 'wifi-connecting'
    ? COLORS.brand
    : phase === 'checking'
    ? COLORS.brand
    : phase === 'error'
    ? COLORS.error
    : COLORS.muted;
  const statusTitle =
    pageView !== 'gallery'
      ? bleReady
        ? t('deviceConnected')
        : phase === 'error'
        ? t('connectionFailed')
        : t('blePreparing')
      : galleryStatusTitle;
  const statusColor =
    pageView !== 'gallery'
      ? bleReady
        ? COLORS.success
        : phase === 'error'
        ? COLORS.error
        : COLORS.brand
      : galleryStatusColor;
  const galleryPending = apPreparing || phase === 'ble-preparing' || phase === 'wifi-connecting' || phase === 'checking';
  const galleryRetryRead = phase === 'error' && failedStage === 'checking-http' && !!apInfo;
  const galleryCardTitle = connected ? t('galleryImportReady') : galleryPending
    ? t(phase === 'checking' ? 'checking' : phase === 'wifi-connecting' ? 'wifiConnecting' : 'galleryPreparing')
    : galleryRetryRead ? t('galleryReadFailed') : phase === 'error' ? t('galleryConnectionPaused') : t('galleryConnectTitle');
  const galleryCardDetail = connected ? t('readyDetail', files.length) : galleryPending
    ? phase === 'wifi-connecting' && wifiWaitLong ? t('wifiConnectingSlow') : t('galleryPreparingHint')
    : galleryRetryRead ? t('galleryReadFailedHint', apInfo?.ssid || '') : phase === 'error' ? notice?.detail || t('galleryReconnectHint') : t('galleryConnectDetail');
  const localGalleryVisible = pageView === 'gallery' && gallerySource === 'phone';
  const ContentContainer = localGalleryVisible ? View : ScrollView;

  return (
    <SafeAreaView style={styles.safeArea}
      onStartShouldSetResponderCapture={() => {
        if (Platform.OS === 'ios' && otaOpeningRef.current) {
          // Only the visible RN root receives this touch. Consume the first tap
          // to restore AUTH instead of executing an action on a stopped session.
          resumeOtaPage();
          return true;
        }
        return false;
      }}>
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
          {t(pageView === 'ai' ? 'aiPageTitle' : pageView === 'gallery' ? 'galleryPageTitle' : 'devicePageTitle')}
        </Text>
        <TouchableOpacity
          accessibilityLabel={t('deviceManagement')}
          accessibilityRole="button"
          disabled={otaOpening || downloadInFlightRef.current}
          onPress={() => openDeviceManagement(launch.deviceId)}
          style={styles.headerIconButton}>
          <Feather name="settings" size={20} color={COLORS.ink} />
        </TouchableOpacity>
      </View>

      <ContentContainer
        {...(localGalleryVisible ? {style: [styles.content, {flex: 1, paddingBottom: 0}]}
          : {contentContainerStyle: styles.content, showsVerticalScrollIndicator: false})}>
        {pageView === 'device' ? <View style={styles.connectionBand}>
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
            <Text style={styles.connectionDetail}>
              {bleReady ? t('deviceConnectedDetail') : bleFailure ? localizeError(bleFailure) : t('consumerStage', workflowStage)}
            </Text>
          </View>

          {!bleReady && bleFailure && !otaOpening && (
            <TouchableOpacity accessibilityRole="button"
              accessibilityLabel={t(bleFailure.code === 'V3_KEY_MISSING' ? 'pairingHelp' : 'tryAgain')}
              style={styles.headerIconButton} onPress={() => bleFailure.code === 'V3_KEY_MISSING'
                ? Alert.alert(t('pairingHelp'), t('pairingSteps')) : void retryConnection()}>
              <Feather name="rotate-cw" size={18} color={COLORS.brand} />
            </TouchableOpacity>
          )}
        </View> : null}

        {pageView === 'device' ? <>
          <View style={styles.glassesHero}>
            <View style={styles.heroTopline}>
              <Text style={styles.heroEyebrow}>EVERYDAY, HANDS FREE</Text>
              <View style={styles.batteryPill}>
                <Feather name="battery" size={15} color={battery != null && battery < 20 ? COLORS.error : COLORS.success} />
                <Text style={[styles.batteryPillText, battery != null && battery < 20 && {color: COLORS.error}]}>{battery == null ? '--' : `${battery}%`}</Text>
              </View>
            </View>
            <View style={styles.glassesArtwork}>
              <View style={styles.artworkHalo} />
              <Svg width="100%" height={132} viewBox="0 0 340 150" accessibilityLabel={t('title')}>
                <Path d="M35 61 L11 25 Q8 19 17 20 L74 44 M305 61 L329 25 Q332 19 323 20 L266 44"
                  stroke="#344253" strokeWidth={9} fill="none" strokeLinecap="round" />
                <Path d="M37 56 Q75 35 139 52 Q151 55 153 72 L147 104 Q142 124 119 127 L66 123 Q44 119 40 99 Z M303 56 Q265 35 201 52 Q189 55 187 72 L193 104 Q198 124 221 127 L274 123 Q296 119 300 99 Z"
                  fill="#D5DDE5" stroke="#263443" strokeWidth={9} strokeLinejoin="round" />
                <Path d="M153 66 Q170 56 187 66" stroke="#263443" strokeWidth={8} fill="none" />
                <Path d="M55 65 Q87 52 128 63 M212 63 Q253 52 285 65" stroke="#F7F9FB" strokeWidth={3} fill="none" opacity={0.8} />
              </Svg>
            </View>
            <Text style={styles.heroDeviceName}>{!launch.deviceName || /^(?:AI\s*)?眼镜$/i.test(launch.deviceName.trim()) ? t('title') : launch.deviceName}</Text>
            <Text style={styles.heroCaption}>{t('deviceHeroCaption')}</Text>
            <View style={styles.linkBadges}>
              {([71, 72, 73] as const).map(id => {
                if (id === 73 && (!bleReady || linkFlags[72] !== true)) return null;
                const value = bleReady ? linkFlags[id] : undefined;
                const actionable = id !== 73 && value !== true;
                const label = t(`link${id}${value === undefined ? 'Unknown' : value ? 'On' : 'Off'}`);
                const badge = <>
                  <View style={[styles.statusDot, {backgroundColor: value ? COLORS.success : COLORS.muted}]} />
                  <Text style={styles.linkBadgeText}>{label}</Text>
                </>;
                if (!actionable) return <View key={id} style={styles.linkBadge}>{badge}</View>;
                return <TouchableOpacity key={id} accessibilityRole="button" accessibilityLabel={label}
                  style={styles.linkBadge} onPress={() => {
                    setConnectionGuide(id === 71 ? 'audio' : 'pan');
                  }}>{badge}<Feather name="chevron-right" size={14} color={COLORS.secondary} /></TouchableOpacity>;
              })}
            </View>
            <View style={styles.heroIdentity}>
              <Text style={styles.heroIdLabel}>Device-Id</Text>
              <Text selectable style={styles.heroIdValue}>{deviceInfo ? formatDeviceId(deviceInfo.deviceId) : '--'}</Text>
            </View>
          </View>
          <View style={styles.shortcuts}>
            <TouchableOpacity accessibilityRole="button" style={styles.shortcut}
              onPress={() => {setGallerySource('glasses'); setPageView('gallery'); setNotice(null);}} disabled={busy}>
              <Feather name="download-cloud" size={23} color={COLORS.brand} />
              <Text style={styles.shortcutTitle}>{t('importShortcut')}</Text>
              <Text style={styles.shortcutDetail}>{t('importShortcutHint')}</Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" style={[styles.shortcut, styles.shortcutAi]}
              onPress={() => {setPageView('ai'); setNotice(null);}} disabled={otaOpening}>
              <Feather name="star" size={23} color="#796B9D" />
              <Text style={styles.shortcutTitle}>{t('aiShortcut')}</Text>
              <Text numberOfLines={1} style={styles.shortcutDetail}>{currentJdRole?.name || t('aiShortcutHint')}</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity accessibilityRole="button" style={styles.guideEntry} onPress={() => setGuideOpen(true)}>
            <Feather name="book-open" size={20} color={COLORS.brand} />
            <Text style={[styles.shortcutTitle, {flex: 1, marginTop: 0}]}>{t('operationGuide')}</Text>
            <Feather name="chevron-right" size={18} color={COLORS.secondary} />
          </TouchableOpacity>
        </> : null}

        {pageView === 'ai' ? <AiStudio
          account={jdAccount} lang={launch.lang} roles={roles} currentRole={currentJdRole}
          selectedId={selectedCharacterId} pendingId={pendingCharacterId} loading={rolesLoading}
          failed={rolesError} activation={jdStatus} connected={bleReady}
          connecting={!bleReady && phase === 'ble-preparing'}
          connectionError={!bleReady && phase === 'error' ? notice?.detail || t('glassesConnectionIssue') : ''}
          onConnect={retryConnection}
          onActivate={() => void activateJd()} onRefresh={() => loadRoles(deviceInfo?.deviceId || '')}
          onChoose={chooseRole} onBusy={setAiBusy}
          onFeedback={(detail: string) => setNotice({kind: 'error', title: t('failed'), detail})}
          getScope={() => {
            const epoch = jdEpochRef.current;
            return {isCurrent: () => mountedRef.current && epoch === jdEpochRef.current && ble.isAuthenticated()};
          }}
        /> : null}

        {pageView === 'gallery' ? <View style={styles.galleryIntro}>
          <Text style={styles.heroEyebrow}>CAPTURE YOUR EVERYDAY</Text>
          <Text style={styles.galleryHeadline}>{t('galleryHeadline')}</Text>
          <Text style={styles.heroCaption}>{t('galleryIntro')}</Text>
        </View> : null}

        {pageView === 'gallery' ? <>
          <View style={styles.libraryTabs}>
            {(['glasses', 'phone'] as const).map(source => <TouchableOpacity key={source}
              accessibilityRole="tab" accessibilityState={{selected: source === gallerySource}} disabled={busy}
              onPress={() => setGallerySource(source)} style={[styles.libraryTab, source === gallerySource && styles.libraryTabSelected]}>
              <Text style={[styles.libraryTabText, source === gallerySource && {color: COLORS.brand}]}>
                {t(source === 'phone' ? 'phoneLibrary' : 'glassesLibrary')}{source === 'phone' ? ` · ${importedItems.length}` : ''}
              </Text>
            </TouchableOpacity>)}
          </View>
          {gallerySource === 'phone' ? <ImportedMedia items={importedItems} lang={launch.lang} /> : null}
        </> : null}

        {pageView === 'device' && deviceInfo ? (
          <View style={styles.configurationBand} pointerEvents={otaOpening ? 'none' : 'auto'}>
            <View style={styles.configurationHeader}>
              <Text style={styles.configurationTitle}>{t('deviceSettings')}</Text>
              <TouchableOpacity
                accessibilityLabel={t('refresh')}
                accessibilityRole="button"
                disabled={busy}
                onPress={() => void readDeviceConfiguration()}
                style={styles.configurationRefresh}>
                {rolesLoading ? (
                  <ActivityIndicator color={COLORS.brand} size="small" />
                ) : (
                  <Feather name="refresh-cw" size={17} color={COLORS.brand} />
                )}
              </TouchableOpacity>
            </View>

              <TouchableOpacity accessibilityRole="button" disabled={busy}
                onPress={() => void openOta()} style={[styles.videoSettings, busy && styles.disabled]}>
                <View style={styles.videoSettingsHeader}>
                  <Text style={[styles.roleTitle, {flex: 1}]}>{t('firmwareUpgrade')}</Text>
                  {otaOpening ? <ActivityIndicator color={COLORS.brand} size="small" />
                    : firmwareCurrent ? <Text style={styles.firmwareStatus}>{t('firmwareCurrentLabel')}</Text>
                    : <Feather name="chevron-right" size={20} color={COLORS.secondary} />}
                </View>
                <Text style={styles.roleStatusText}>{t('installedFirmware', mainFirmwareVersion || '—')}</Text>
                <Text style={styles.roleStatusText}>{t('latestFirmware', latestFirmware || '—')}</Text>
              </TouchableOpacity>

            <View style={styles.videoSettings}>
              <View style={styles.videoSettingsHeader}>
                <Text style={styles.roleTitle}>{t('cameraModeTitle')}</Text>
                {cameraModeBusy ? <ActivityIndicator size="small" color={COLORS.brand} /> : null}
              </View>
              <View style={styles.videoTypeControl}>
                {[{value: 1, label: 'cameraPerformance'}, {value: 0, label: 'cameraPowerSaving'}].map(item => (
                  <TouchableOpacity key={item.value} accessibilityRole="radio"
                    accessibilityState={{checked: cameraMode === item.value,
                      disabled: !bleReady || cameraMode == null || cameraModeBusy || busy}}
                    disabled={!bleReady || cameraMode == null || cameraModeBusy || busy}
                    onPress={() => void chooseCameraMode(item.value)}
                    style={[styles.videoTypeButton, cameraMode === item.value && styles.videoTypeButtonSelected]}>
                    <Text style={[styles.videoTypeText, cameraMode === item.value && styles.videoTypeTextSelected]}>{t(item.label)}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={styles.roleStatusText}>{t(cameraMode === 1 ? 'cameraPerformanceHint'
                : cameraMode === 0 ? 'cameraPowerSavingHint' : 'cameraModeReading')}</Text>
            </View>

            <View style={styles.videoSettings}>
              <View style={styles.videoSettingsHeader}>
                <View style={{flex: 1, marginRight: 12}}>
                  <Text style={styles.roleTitle}>{t('callAutoRecord')}</Text>
                  <Text style={styles.roleStatusText}>{t('callAutoRecordHint')}</Text>
                </View>
                {callRecordBusy ? <ActivityIndicator color={COLORS.brand} size="small" /> : null}
                <Switch
                  accessibilityLabel={t('callAutoRecord')}
                  value={callAutoRecord === true}
                  disabled={!bleReady || callAutoRecord == null || callRecordBusy}
                  onValueChange={value => void chooseCallAutoRecord(value)}
                  trackColor={{true: COLORS.brand}}
                />
              </View>
              <TouchableOpacity
                accessibilityRole="button"
                disabled={!bleReady}
                onPress={() => void refreshRecordingState()}>
                <Text style={styles.roleStatusText}>
                  {t('audioRecordingState')}: {t(recordingState === 1 ? 'audioRecordingActive'
                    : recordingState === 2 ? 'audioRecordingSaving'
                    : recordingState === 0 ? 'audioRecordingIdle' : 'audioRecordingUnknown')}
                </Text>
                <Text style={styles.roleStatusText}>{t('audioRecordingRefresh')}</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.videoSettings}>
              <View style={styles.videoSettingsHeader}>
                <View>
                  <Text style={styles.roleTitle}>{t('videoSettings')}</Text>
                  <Text style={styles.roleStatusText}>
                    {cameraState === 1
                      ? t('recordingNow')
                      : t('videoSettingsHint')}
                  </Text>
                </View>
                {videoSettingBusy ? (
                  <ActivityIndicator color={COLORS.brand} size="small" />
                ) : null}
              </View>

              {cameraState === 1 ? (
                <View style={styles.recordingWarning}>
                  <Feather name="video" size={16} color={COLORS.warningInk} />
                  <Text style={styles.recordingWarningText}>
                    {t('stopRecordingFirst')}
                  </Text>
                </View>
              ) : null}

              <View style={styles.videoTypeControl}>
                {VIDEO_TYPES.map(item => {
                  const selected = videoType === item.value;
                  return (
                    <TouchableOpacity
                      key={item.value}
                      accessibilityRole="radio"
                      accessibilityState={{
                        checked: selected,
                        disabled: videoSettingBusy || cameraState === 1,
                      }}
                      disabled={videoSettingBusy || cameraState === 1}
                      onPress={() => void chooseVideoType(item.value)}
                      style={[
                        styles.videoTypeButton,
                        selected && styles.videoTypeButtonSelected,
                      ]}>
                      <Text
                        style={[
                          styles.videoTypeText,
                          selected && styles.videoTypeTextSelected,
                        ]}>
                        {t(item.label)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {videoType === 1 ? (
                <View style={styles.sceneList}>
                  <Text style={styles.sceneLabel}>{t('timelapseScene')}</Text>
                  {[
                    ...TIMELAPSE_SCENES,
                    ...(timelapseScene != null &&
                    !TIMELAPSE_SCENES.some(
                      item => item.value === timelapseScene,
                    )
                      ? [
                          {
                            value: timelapseScene,
                            label: 'timelapseUnknown',
                            detail: 'timelapseUnknownDetail',
                          },
                        ]
                      : []),
                  ].map(item => {
                    const selected = timelapseScene === item.value;
                    const known = TIMELAPSE_SCENES.some(
                      scene => scene.value === item.value,
                    );
                    return (
                      <TouchableOpacity
                        key={item.value}
                        accessibilityRole="radio"
                        accessibilityState={{
                          checked: selected,
                          disabled:
                            !known || videoSettingBusy || cameraState === 1,
                        }}
                        disabled={
                          !known || videoSettingBusy || cameraState === 1
                        }
                        onPress={() => void chooseTimelapseScene(item.value)}
                        style={[
                          styles.sceneItem,
                          selected && styles.sceneItemSelected,
                        ]}>
                        <View style={styles.sceneText}>
                          <Text style={styles.sceneName}>
                            {known
                              ? t(item.label)
                              : t('timelapseUnknown', item.value)}
                          </Text>
                          <Text style={styles.sceneDetail}>
                            {known
                              ? t(item.detail)
                              : t('timelapseUnknownDetail')}
                          </Text>
                        </View>
                        <Feather
                          name={selected ? 'check-circle' : 'circle'}
                          size={19}
                          color={selected ? COLORS.brand : COLORS.muted}
                        />
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : null}
            </View>

          </View>
        ) : null}

        {pageView === 'gallery' && gallerySource === 'glasses' ? (
          <>
        {!connected ? <View style={styles.galleryImportCard}>
          {!connected ? <View style={styles.galleryArtwork}>
            <View style={styles.galleryArtworkRing} />
            <View style={styles.galleryArtworkMedia}>
              <Feather name="image" size={33} color="#8695B0" />
              <View style={styles.galleryArtworkBadge}><Feather name="arrow-down" size={17} color={COLORS.onBrand} /></View>
            </View>
          </View> : <View style={styles.galleryReadyMark}><Feather name="check" size={19} color={COLORS.success} /></View>}
          <Text style={[styles.galleryImportTitle, connected && styles.galleryImportTitleReady]}>{galleryCardTitle}</Text>
          <Text style={styles.galleryImportDetail}>{galleryCardDetail}</Text>
          {!connected ? <>
            <TouchableOpacity accessibilityRole="button" disabled={busy}
              onPress={() => {
                if (galleryRetryRead) void checkConnection();
                else if (apInfo) void chooseHotspot();
                else void prepareAp();
              }}
              style={[styles.galleryImportAction, busy && styles.disabled]}>
              {galleryPending ? <ActivityIndicator color={COLORS.onBrand} size="small" />
                : <Feather name={galleryRetryRead ? 'refresh-cw' : apInfo ? 'wifi' : 'arrow-right'} size={18} color={COLORS.onBrand} />}
              <Text style={styles.primaryButtonText}>{galleryPending ? t('galleryPleaseWait')
                : galleryRetryRead ? t('galleryRetryRead') : apInfo ? t('iosWifiGuideButton')
                : phase === 'error' ? t('galleryTryConnection') : t('galleryBeginConnect')}</Text>
            </TouchableOpacity>
            {galleryRetryRead && <TouchableOpacity accessibilityRole="button" disabled={busy}
              onPress={() => void chooseHotspot()} style={styles.galleryWifiAction}>
              <Text style={styles.galleryWifiActionText}>{t('iosWifiGuideButton')}</Text>
            </TouchableOpacity>}
            <View style={styles.galleryConnectionHint}>
              <Feather name="info" size={13} color={COLORS.muted} />
              <Text style={styles.galleryConnectionHintText}>{t('galleryOnlyForImport')}</Text>
            </View>
          </> : null}
        </View> : null}

        {apInfo && !connected ? (
          <View style={styles.credentialBand}>
            <View style={styles.wifiGuideCredentialRow}>
              <Text numberOfLines={1} style={styles.wifiGuideCredentialLabel}>{t('ssid')}</Text>
              <Text selectable style={styles.wifiGuideNetwork}>{apInfo.ssid}</Text>
            </View>
            <View style={styles.credentialSeparator} />
            <View style={styles.wifiGuideCredentialRow}>
              <Text numberOfLines={1} style={styles.wifiGuideCredentialLabel}>{t('password')}</Text>
              <Text selectable style={styles.wifiGuideNetwork}>{apInfo.password || t('openNetwork')}</Text>
            </View>
          </View>
        ) : null}

        {connected && files.length > 0 ? (
          <View style={styles.warningBand}>
            <Feather name="info" size={17} color={COLORS.warningInk} />
            <Text style={styles.warningText}>{t('autoDeleteWarning')}</Text>
          </View>
        ) : null}
          </>
        ) : null}

        {pageView === 'gallery' && gallerySource === 'glasses' && connected ? (
          <>
            <View style={styles.sectionHeader}>
              <View>
                <Text style={styles.sectionTitle}>{t('mediaTitle')}</Text>
                <Text style={styles.sectionMeta}>
                  {t('fileCount', visibleFiles.length)}
                </Text>
              </View>
              {visibleFiles.length > 0 ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => void downloadFiles(visibleFiles)}
                  style={[styles.downloadAllButton, busy && styles.disabled]}>
                  <Feather name="download" size={17} color={COLORS.brand} />
                  <Text style={styles.downloadAllText}>{t('downloadAll')}</Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <View style={styles.mediaFilterBar}>
              {MEDIA_FILTERS.map(item => {
                const selected = mediaFilter === item.key;
                return (
                  <TouchableOpacity
                    key={item.key}
                    accessibilityRole="tab"
                    accessibilityState={{selected}}
                    disabled={busy}
                    onPress={() => setMediaFilter(item.key)}
                    style={[
                      styles.mediaFilterButton,
                      selected && styles.mediaFilterButtonSelected,
                    ]}>
                    <Text
                      adjustsFontSizeToFit
                      minimumFontScale={0.75}
                      numberOfLines={1}
                      style={[
                        styles.mediaFilterText,
                        selected && styles.mediaFilterTextSelected,
                      ]}>
                      {t(item.label)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.fileSurface}>
              {visibleFiles.length === 0 ? (
                <View style={styles.emptyState}>
                  <View style={styles.emptyIcon}>
                    <Feather name="inbox" size={25} color={COLORS.muted} />
                  </View>
                  <Text style={styles.emptyTitle}>
                    {t(
                      mediaFilter === 'image'
                        ? 'emptyPhotos'
                        : mediaFilter === 'video'
                        ? 'emptyVideos'
                        : mediaFilter === 'audio'
                        ? 'emptyAudio'
                        : 'emptyTitle',
                    )}
                  </Text>
                  {mediaFilter === 'all' ? (
                    <Text style={styles.emptyDetail}>{t('emptyDetail')}</Text>
                  ) : null}
                </View>
              ) : (
                visibleFiles.map(fileName => {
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

      </ContentContainer>

        <View style={styles.pageTabs} accessibilityRole="tablist">
          {[
            {key: 'device', label: 'deviceTab', icon: 'settings'},
            {key: 'ai', label: 'aiTab', icon: 'star'},
            {key: 'gallery', label: 'galleryTab', icon: 'grid'},
          ].map(item => {
            const selected = pageView === item.key;
            return (
              <TouchableOpacity
                key={item.key}
                disabled={aiBusy || otaOpening || Boolean(pendingCharacterId)}
                accessibilityRole="tab"
                accessibilityState={{selected}}
                onPress={() => {
                  const nextView = item.key as PageView;
                  setPageView(nextView);
                  setNotice(null);
                }}
                style={[
                  styles.pageTab,
                  selected && styles.pageTabSelected,
                ]}>
                <Feather
                  name={item.icon as any}
                  size={17}
                  color={selected ? COLORS.brand : COLORS.secondary}
                />
                <Text
                  style={[
                    styles.pageTabText,
                    selected && styles.pageTabTextSelected,
                  ]}>
                  {t(item.label)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

      {notice?.kind === 'toast' ? <View pointerEvents="none" accessibilityRole="alert" accessibilityLiveRegion="polite"
        style={styles.toast}>
        <Text style={styles.noticeTitle}>{notice.title}</Text>
      </View> : notice && !pendingCharacterId ? <View accessibilityRole="alert" accessibilityLiveRegion="polite"
        style={styles.noticeBand}>
        <Feather name={notice.kind === 'error' ? 'alert-circle' : 'check-circle'} size={20}
          color={notice.kind === 'error' ? '#FFB5AF' : '#98DFC2'} />
        <View style={styles.noticeText}>
          <Text style={styles.noticeTitle}>{notice.title}</Text>
          {notice.detail ? <Text style={styles.noticeDetail}>{notice.detail}</Text> : null}
        </View>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('dismissNotice')}
          onPress={() => setNotice(null)} style={styles.noticeClose}>
          <Feather name="x" size={17} color="#CDD5E2" />
        </TouchableOpacity>
      </View> : null}

      {pendingCharacterId ? <View style={styles.operationOverlay} accessibilityViewIsModal>
        <View style={styles.operationHud} accessibilityRole="alert" accessibilityLiveRegion="polite">
          <ActivityIndicator size="large" color="#FFFFFF" />
          <Text style={styles.operationTitle}>{t('roleSwitching')}</Text>
          <Text numberOfLines={1} style={styles.operationDetail}>
            {roles.find(role => role.id === pendingCharacterId)?.name}
          </Text>
        </View>
      </View> : null}

      {download ? (
        <View style={styles.importOverlay}>
          <View style={styles.importDialog}>
            <View style={styles.importIcon}>
              {['processing', 'saving', 'cancelling'].includes(download.status)
                ? <ActivityIndicator size="large" color={COLORS.brand} /> :
              <Feather
                name={download?.status === 'complete' ? 'check' : 'download-cloud'}
                size={34}
                color={
                  download?.status === 'complete' ? COLORS.success : COLORS.brand
                }
              />}
            </View>
            <Text style={styles.importTitle}>
              {download?.status === 'processing'
                ? t('processingAudio')
                : download?.status === 'saving'
                ? getMediaKind(download?.fileName || '') === 'audio'
                  ? Platform.OS === 'ios'
                    ? t('savingToFiles')
                    : t('processingAudio')
                  : t('savingToGallery')
                : download?.status === 'complete'
                ? getMediaKind(download?.fileName || '') === 'audio'
                  ? Platform.OS === 'ios'
                    ? t('savedToFiles')
                    : t('audioSaved')
                  : t('importComplete')
                : download?.status === 'cancelling'
                ? t('stoppingImport')
                : t('importing')}
            </Text>
            <Text style={styles.importCount}>
              {download ? `${download.current}/${download.total}` : ''}
            </Text>
            <Text numberOfLines={1} style={styles.importFile}>
              {download?.fileName || ''}
            </Text>
            <Text style={styles.importPercent}>{Math.round(download.progress || 0)}<Text style={styles.importPercentUnit}>%</Text></Text>
            <View style={styles.progressTrack} accessibilityRole="progressbar"
              accessibilityValue={{min: 0, max: 100, now: Math.round(download.progress || 0)}}>
              <View
                style={[
                  styles.progressValue,
                  {width: `${download?.progress || 0}%`},
                ]}
              />
            </View>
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
      ) : null}
      {guideOpen && <OperationGuide lang={launch.lang} onClose={() => setGuideOpen(false)} />}
      {connectionGuide && <ConnectionGuide mode={connectionGuide} lang={launch.lang}
        onClose={() => {
          setConnectionGuide(null);
          void readDeviceConfiguration(true);
        }} />}
      <Modal
        visible={showIosWifiGuide && Platform.OS === 'ios' && !!apInfo}
        transparent
        animationType="fade"
        onRequestClose={() => setShowIosWifiGuide(false)}>
        <View style={styles.wifiGuideOverlay}>
          <View style={styles.wifiGuideCard}>
            <ScrollView bounces={false}>
              <Text style={styles.wifiGuideTitle}>{t('iosWifiGuideTitle')}</Text>
              <Text style={styles.wifiGuideBody}>{t('iosWifiGuideSteps')}</Text>
              <Image accessible={false} source={launch.lang.toLowerCase().startsWith('zh') ? step1 : step1En} style={{width: '100%', aspectRatio: 273 / 116, marginVertical: 8}} />
              <Text style={styles.wifiGuideBody}>{t('iosWifiGuideSelect')}</Text>
              <View style={{width: '100%', aspectRatio: 273 / 84, marginTop: 8}}>
                <Image accessible={false} source={launch.lang.toLowerCase().startsWith('zh') ? step2 : step2En} style={{width: '100%', height: '100%'}} />
                <View pointerEvents="none" style={{position: 'absolute', left: '12%', right: '25%', top: '50%', bottom: '2%', justifyContent: 'center'}}><Text accessible={false} numberOfLines={1} style={{color: COLORS.ink, fontSize: 13, includeFontPadding: false}}>{apInfo?.ssid}</Text></View>
              </View>
              <View style={styles.wifiGuideCredentials}>
                <View style={styles.wifiGuideCredentialRow}>
                  <Text numberOfLines={1} style={styles.wifiGuideCredentialLabel}>{t('ssid')}</Text>
                  <Text selectable style={styles.wifiGuideNetwork}>{apInfo?.ssid}</Text>
                </View>
                <View style={styles.credentialSeparator} />
                <View style={styles.wifiGuideCredentialRow}>
                  <Text numberOfLines={1} style={styles.wifiGuideCredentialLabel}>{t('password')}</Text>
                  <Text selectable style={styles.wifiGuideNetwork}>
                    {apInfo?.password || t('openNetwork')}
                  </Text>
                </View>
              </View>
              <Text style={styles.wifiGuideBody}>{t('iosWifiGuideReturn')}</Text>
              <TouchableOpacity accessibilityRole="button" style={styles.wifiGuideCancel}
                onPress={() => setShowIosWifiGuide(false)}>
                <Text style={styles.wifiGuideBody}>{t('iosWifiGuideClose')}</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const COLORS = {
  canvas: '#F5F6F8',
  surface: '#FFFFFF',
  ink: '#17202E',
  secondary: '#677386',
  muted: '#9AA5B4',
  divider: '#E8ECF2',
  brand: '#4267D5',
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
  linkBadges: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12},
  linkBadge: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: COLORS.canvas},
  linkBadgeText: {fontSize: 12, color: COLORS.secondary},
  glassesHero: {backgroundColor: COLORS.surface, borderRadius: 26, padding: 22, marginTop: 8},
  heroTopline: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  heroEyebrow: {fontSize: 10, letterSpacing: 1.8, color: '#929BA9', fontWeight: '600'},
  batteryPill: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: '#F2F6F3'},
  batteryPillText: {fontSize: 12, color: COLORS.success, fontWeight: '600'},
  glassesArtwork: {height: 160, justifyContent: 'center', marginVertical: 10},
  artworkHalo: {position: 'absolute', width: 190, height: 135, borderRadius: 90, backgroundColor: '#F0F3F8', alignSelf: 'center'},
  heroDeviceName: {fontSize: 24, fontWeight: '700', color: COLORS.ink, letterSpacing: -0.6},
  heroCaption: {fontSize: 13, lineHeight: 21, color: COLORS.secondary, marginTop: 7},
  heroIdentity: {flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingTop: 18, marginTop: 18, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.divider},
  heroIdLabel: {fontSize: 11, color: COLORS.muted}, heroIdValue: {fontSize: 11, color: COLORS.secondary, fontWeight: '500'},
  heroFirmwareRow: {flexDirection: 'row', justifyContent: 'space-between', gap: 12, marginTop: 8},
  guideEntry: {flexDirection: 'row', alignItems: 'center', gap: 12, padding: 18, borderRadius: 20, backgroundColor: COLORS.surface},
  shortcuts: {flexDirection: 'row', gap: 12, marginVertical: 16},
  shortcut: {flex: 1, padding: 18, backgroundColor: '#EBEFF9', borderRadius: 20},
  shortcutAi: {backgroundColor: '#EFEDF5'},
  shortcutTitle: {fontSize: 15, fontWeight: '600', color: COLORS.ink, marginTop: 15},
  shortcutDetail: {fontSize: 11, color: COLORS.secondary, marginTop: 6},
  galleryIntro: {paddingVertical: 20}, galleryHeadline: {fontSize: 27, fontWeight: '700', color: COLORS.ink, marginTop: 12, letterSpacing: -0.6},
  libraryTabs: {flexDirection: 'row', padding: 4, borderRadius: 24, backgroundColor: '#E9EDF4', marginBottom: 16},
  libraryTab: {flex: 1, alignItems: 'center', paddingVertical: 11, borderRadius: 20},
  libraryTabSelected: {backgroundColor: '#FFFFFF'}, libraryTabText: {fontSize: 13, fontWeight: '600', color: COLORS.secondary},
  galleryImportCard: {backgroundColor: COLORS.surface, borderRadius: 26, paddingHorizontal: 24, paddingTop: 28, paddingBottom: 22, alignItems: 'center', marginBottom: 14},
  galleryImportCardReady: {paddingTop: 20, paddingBottom: 20},
  galleryArtwork: {width: 156, height: 132, alignItems: 'center', justifyContent: 'center', marginBottom: 16},
  galleryArtworkRing: {width: 128, height: 128, borderRadius: 64, backgroundColor: '#F4F6FA', position: 'absolute'},
  galleryArtworkMedia: {width: 78, height: 88, borderRadius: 22, borderWidth: 1, borderColor: '#E1E6EF', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', transform: [{rotate: '-7deg'}]},
  galleryArtworkBadge: {position: 'absolute', right: -11, bottom: -4, width: 32, height: 32, borderRadius: 16, backgroundColor: COLORS.brand, alignItems: 'center', justifyContent: 'center'},
  galleryReadyMark: {height: 34, width: 34, borderRadius: 17, backgroundColor: COLORS.successSoft, alignItems: 'center', justifyContent: 'center', marginBottom: 10},
  galleryImportTitle: {fontSize: 21, lineHeight: 29, fontWeight: '700', letterSpacing: -0.4, color: COLORS.ink, textAlign: 'center'},
  galleryImportTitleReady: {fontSize: 17, lineHeight: 24},
  galleryImportDetail: {fontSize: 13, lineHeight: 22, color: COLORS.secondary, marginTop: 10, textAlign: 'center'},
  galleryImportAction: {alignSelf: 'stretch', minHeight: 50, borderRadius: 25, backgroundColor: COLORS.brand, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', paddingHorizontal: 12, marginTop: 24},
  galleryConnectionHint: {flexDirection: 'row', gap: 6, alignItems: 'flex-start', marginTop: 18},
  galleryConnectionHintText: {flex: 1, fontSize: 11, lineHeight: 17, color: COLORS.muted},
  wifiGuideOverlay: {
    flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.4)',
  },
  wifiGuideCard: {
    backgroundColor: COLORS.surface, borderRadius: 24, padding: 24, maxHeight: '90%',
  },
  wifiGuideTitle: {fontSize: 21, fontWeight: '700', color: COLORS.ink, marginVertical: 16},
  galleryWifiAction: {alignSelf: 'center', justifyContent: 'center', minHeight: 44, paddingHorizontal: 12},
  galleryWifiActionText: {color: COLORS.brand, fontSize: 14, fontWeight: '600'},
  wifiGuideBody: {fontSize: 14, lineHeight: 23, color: COLORS.secondary},
  wifiGuideCredentials: {backgroundColor: COLORS.canvas, borderRadius: 16, paddingHorizontal: 14, marginVertical: 18},
  wifiGuideCredentialRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 14},
  wifiGuideCredentialLabel: {fontSize: 12, lineHeight: 21, color: COLORS.secondary, flexShrink: 0},
  wifiGuideNetwork: {flex: 1, fontSize: 14, lineHeight: 21, fontWeight: '600', color: COLORS.ink, textAlign: 'right'},
  wifiGuideCancel: {alignItems: 'center', paddingTop: 16},
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surface,
  },
  header: {
    alignItems: 'center',
    backgroundColor: COLORS.canvas,
    borderBottomColor: COLORS.divider,
    borderBottomWidth: 0,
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
    paddingHorizontal: 20,
  },
  connectionBand: {
    alignItems: 'center',
    backgroundColor: COLORS.canvas,
    flexDirection: 'row',
    minHeight: 65,
    marginRight: -12, // Content inset 20 minus header inset 8 aligns both action centers.
    gap: 14,
    paddingHorizontal: 0,
    paddingVertical: 10,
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
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '700',
  },
  connectionDetail: {
    color: COLORS.secondary,
    fontSize: 13,
    marginTop: 6,
  },
  pageTabs: {
    backgroundColor: COLORS.surface,
    borderTopColor: COLORS.divider,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    height: 66,
    paddingHorizontal: 16,
  },
  pageTab: {
    alignItems: 'center',
    borderBottomColor: 'transparent',
    borderBottomWidth: 2,
    flex: 1,
    flexDirection: 'column',
    justifyContent: 'center',
  },
  pageTabSelected: {
    borderBottomColor: 'transparent',
  },
  pageTabText: {
    color: COLORS.secondary,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 5,
  },
  pageTabTextSelected: {
    color: COLORS.brand,
    fontWeight: '700',
  },
  configurationBand: {
    backgroundColor: 'transparent',
    marginTop: 10,
    paddingBottom: 18,
    paddingHorizontal: 0,
    paddingTop: 16,
  },
  configurationHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  configurationTitle: {
    color: COLORS.ink,
    fontSize: 17,
    fontWeight: '700',
  },
  configurationRefresh: {
    alignItems: 'center',
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  
  
  
  
  
  
  
  
  videoSettings: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    padding: 20,
    marginTop: 12,
  },
  videoSettingsHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  videoTypeControl: {
    backgroundColor: COLORS.canvas,
    borderRadius: 7,
    flexDirection: 'row',
    height: 42,
    marginTop: 11,
    padding: 3,
  },
  videoTypeButton: {
    alignItems: 'center',
    borderRadius: 5,
    flex: 1,
    justifyContent: 'center',
  },
  videoTypeButtonSelected: {
    backgroundColor: COLORS.surface,
  },
  videoTypeText: {
    color: COLORS.secondary,
    fontSize: 13,
    fontWeight: '600',
  },
  videoTypeTextSelected: {
    color: COLORS.ink,
    fontWeight: '700',
  },
  recordingWarning: {
    alignItems: 'center',
    backgroundColor: COLORS.warningSoft,
    borderRadius: 6,
    flexDirection: 'row',
    marginTop: 10,
    minHeight: 38,
    paddingHorizontal: 11,
  },
  recordingWarningText: {
    color: COLORS.warningInk,
    flex: 1,
    fontSize: 12,
    marginLeft: 7,
  },
  sceneList: {
    marginTop: 15,
  },
  sceneLabel: {
    color: COLORS.secondary,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 5,
  },
  sceneItem: {
    alignItems: 'center',
    borderBottomColor: COLORS.divider,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    minHeight: 57,
    paddingVertical: 8,
  },
  sceneItemSelected: {
    backgroundColor: COLORS.brandSoft,
    borderRadius: 6,
    borderBottomColor: COLORS.brandSoft,
    paddingHorizontal: 10,
  },
  sceneText: {
    flex: 1,
    minWidth: 0,
  },
  sceneName: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: '700',
  },
  sceneDetail: {
    color: COLORS.secondary,
    fontSize: 11,
    marginTop: 3,
  },
  
  roleTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: '700',
  },
  firmwareStatus: {color: COLORS.secondary, fontSize: 12, marginLeft: 8},
  roleStatusText: {
    color: COLORS.secondary,
    fontSize: 11,
    marginTop: 3,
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
  credentialBand: {backgroundColor: COLORS.surface, borderRadius: 16, paddingHorizontal: 14},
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
    borderRadius: 4,
    height: 6,
    marginTop: 18,
    overflow: 'hidden',
  },
  progressValue: {
    backgroundColor: COLORS.brand,
    borderRadius: 4,
    height: 6,
  },
  
  toast: {
    position: 'absolute',
    bottom: Platform.OS === 'ios' ? 112 : 82,
    alignSelf: 'center',
    maxWidth: '90%',
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 20,
    backgroundColor: '#293241',
    zIndex: 10,
  },
  noticeBand: {
    position: 'absolute',
    bottom: Platform.OS === 'ios' ? 112 : 82,
    left: 20,
    right: 20,
    zIndex: 50,
    elevation: 8,
    backgroundColor: '#263144',
    shadowColor: '#101927',
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.16,
    shadowRadius: 12,
    alignItems: 'flex-start',
    borderRadius: 16,
    flexDirection: 'row',
    padding: 15,
  },
  operationOverlay: {...StyleSheet.absoluteFillObject, zIndex: 60, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(17,27,44,0.08)'},
  operationHud: {width: 180, padding: 26, borderRadius: 22, alignItems: 'center', backgroundColor: 'rgba(32,45,67,0.96)'},
  operationTitle: {fontSize: 14, fontWeight: '600', color: '#FFFFFF', marginTop: 18},
  operationDetail: {fontSize: 11, color: '#C4CFE0', marginTop: 8},
  noticeClose: {padding: 6, marginLeft: 4},
  noticeText: {
    flex: 1,
    marginLeft: 9,
  },
  noticeTitle: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  noticeDetail: {
    color: '#D9E1ED',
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
  mediaFilterBar: {
    backgroundColor: '#F1F3F5',
    borderRadius: 7,
    flexDirection: 'row',
    height: 40,
    marginHorizontal: 16,
    marginTop: 12,
    padding: 3,
  },
  mediaFilterButton: {
    alignItems: 'center',
    borderRadius: 5,
    flex: 1,
    justifyContent: 'center',
    minWidth: 0,
  },
  mediaFilterButtonSelected: {
    backgroundColor: COLORS.surface,
  },
  mediaFilterText: {
    color: COLORS.secondary,
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 3,
  },
  mediaFilterTextSelected: {
    color: COLORS.ink,
    fontWeight: '700',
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
    ...StyleSheet.absoluteFillObject,
    elevation: 100,
    zIndex: 100,
    alignItems: 'center',
    backgroundColor: 'rgba(13, 24, 41, 0.32)',
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  importDialog: {
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: 28,
    maxWidth: 360,
    paddingHorizontal: 26,
    paddingVertical: 28,
    width: '100%',
  },
  importIcon: {
    alignItems: 'center',
    backgroundColor: COLORS.brandSoft,
    borderRadius: 24,
    height: 64,
    justifyContent: 'center',
    width: 64,
  },
  importTitle: {
    color: COLORS.ink,
    fontSize: 18,
    fontWeight: '700',
    marginTop: 18,
  },
  importCount: {
    color: COLORS.brand,
    fontSize: 11,
    backgroundColor: COLORS.brandSoft,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 5,
    fontWeight: '700',
    marginTop: 8,
  },
  importFile: {
    color: COLORS.secondary,
    fontSize: 12,
    marginTop: 14,
    maxWidth: '100%',
  },
  importCancelButton: {
    alignItems: 'center',
    borderColor: COLORS.divider,
    borderRadius: 24,
    borderWidth: 0,
    backgroundColor: COLORS.canvas,
    height: 46,
    justifyContent: 'center',
    marginTop: 18,
    width: '100%',
  },
  importCancelText: {
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: '600',
  },
  importPercent: {fontSize: 42, fontWeight: '600', color: COLORS.ink, marginTop: 18, letterSpacing: -1.5},
  importPercentUnit: {fontSize: 17, fontWeight: '500', color: COLORS.muted, letterSpacing: 0},
});
