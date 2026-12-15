import React, {useDeferredValue, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Alert, FlatList, Image, Keyboard, KeyboardAvoidingView, Modal, Platform,
  ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View} from 'react-native';
import Feather from 'react-native-vector-icons/Feather';
import {launchImageLibrary} from 'react-native-image-picker';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';

const COPY = {
  zh: {eyebrow: 'AI COMPANION', title: '让眼镜，更懂你', sub: '一个声音，一种陪伴。选择属于你的 AI 伙伴。',
    current: '正在陪伴你', default: '默认 AI 伙伴', next: '角色设置保存在云端，下次对话时生效。',
    recommended: '发现角色', mine: '我的角色', create: '新建角色', edit: '编辑角色',
    service: 'AI 服务', active: '已激活', loading: '正在激活 AI 服务', inactive: '连接眼镜，开启 AI 陪伴',
    failed: 'AI 服务暂未激活，连接互联网后重试', retry: '重试', refresh: '刷新角色',
    roleError: '暂时无法读取角色，请检查网络后重试。', empty: '暂无可选角色', emptyMine: '创建第一个专属角色，给它一个名字和喜欢的声音。',
    selected: '使用中', use: '使用角色', switching: '正在切换…', name: '角色名称', placeholder: '给伙伴起个名字',
    template: '角色模板', voice: '声音', choose: '请选择', avatar: '头像', photo: '从相册上传',
    save: '保存角色', cancel: '取消', back: '返回', remove: '删除角色', removeTitle: '删除这个角色？',
    removeHint: '角色将从你的账号中移除。若正在使用它，删除后请重新选择伙伴。',
    invalid: '请填写角色名，并选择模板和声音。', error: '操作未完成，请检查网络后重试。',
    limit: '最多可创建 10 个角色', search: '搜索', noMatch: '没有匹配的选项', saved: '保存后，在角色列表中选择使用。',
    male: '男声', female: '女声', connect: '请先连接眼镜', manage: '角色管理', loadingChoices: '正在加载模板和声音…',
    disconnectedTitle: '连接眼镜，开启 AI 伙伴',
    disconnectedBody: '保持眼镜开机并靠近手机。连接成功后，即可查看当前角色、选择声音或创建专属伙伴。',
    connectingTitle: '正在连接眼镜', connectingBody: '正在确认连接，请保持眼镜在手机附近。',
    connectionAction: '连接眼镜', connectionHelp: '仅需蓝牙连接，无需连接眼镜热点。',
    serviceTitle: '准备你的 AI 伙伴', serviceBody: '眼镜连接后会自动激活 AI 服务，再读取角色信息。',
    rolesTitle: '正在读取你的伙伴', rolesBody: '正在同步云端角色，请稍候。',
    rolesFailedTitle: '暂时无法读取伙伴',
  },
  en: {eyebrow: 'AI COMPANION', title: 'Make it your companion', sub: 'A familiar voice. A personality of your own.',
    current: 'YOUR COMPANION', default: 'Default AI companion', next: 'Saved to the cloud. Applies to your next conversation.',
    recommended: 'Discover', mine: 'My roles', create: 'Create role', edit: 'Edit role', service: 'AI service',
    active: 'Activated', loading: 'Activating AI service', inactive: 'Connect your glasses to get started',
    failed: 'Connect to the internet to activate AI', retry: 'Retry', refresh: 'Refresh roles',
    roleError: 'Could not load roles. Check your connection and try again.', empty: 'No roles available',
    emptyMine: 'Create your first companion. Give it a name and a voice you love.', selected: 'In use', use: 'Use role',
    switching: 'Switching…', name: 'Role name', placeholder: 'Name your companion', template: 'Personality template',
    voice: 'Voice', choose: 'Select', avatar: 'Avatar', photo: 'Upload from Photos', save: 'Save role', cancel: 'Cancel',
    back: 'Back', remove: 'Delete role', removeTitle: 'Delete this role?',
    removeHint: 'This role will be removed from your account. Choose another companion if it is currently in use.',
    invalid: 'Enter a name and select a personality and voice.', error: 'Could not complete this action. Please try again.',
    limit: 'You can create up to 10 roles', search: 'Search', noMatch: 'No matching options',
    saved: 'After saving, select your role to use it.', male: 'Male voice', female: 'Female voice',
    connect: 'Connect your glasses first', manage: 'Manage roles', loadingChoices: 'Loading personalities and voices…',
    disconnectedTitle: 'Connect your glasses to meet your AI',
    disconnectedBody: 'Keep your glasses powered on and close to your phone. Once connected, view your role, choose a voice or create a companion.',
    connectingTitle: 'Connecting your glasses', connectingBody: 'Confirming the connection. Keep your glasses nearby.',
    connectionAction: 'Connect glasses', connectionHelp: 'Uses Bluetooth. Glasses Wi-Fi is not needed.',
    serviceTitle: 'Getting your companion ready', serviceBody: 'AI activates automatically after connection, then your roles are loaded.',
    rolesTitle: 'Loading your companion', rolesBody: 'Syncing your roles from the cloud. Please wait.',
    rolesFailedTitle: 'Could not load your companion',
  },
};
const AVATARS = Array.from({length: 36}, (_, index) =>
  `https://quapi.doiting.com/api/v1/products/files/role-avatars/avatar-${String(index + 1).padStart(2, '0')}.png`);

function Face({uri, system = false, large = false}: any) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);
  return <View style={[s.face, large && s.faceLarge]}>
    {uri && !system && !failed ? <Image source={{uri}} style={s.faceImage} onError={() => setFailed(true)} />
      : <Feather name={system ? 'cpu' : 'user'} size={large ? 32 : 21} color="#647DB4" />}
  </View>;
}

export default function AiStudio({account, lang, roles, currentRole, selectedId, pendingId,
  loading, failed, activation, connected, connecting = false, connectionError = '', onConnect,
  onActivate, onRefresh, onChoose, getScope, onBusy, onFeedback}: any) {
  const c = COPY[String(lang).toLowerCase().startsWith('zh') ? 'zh' : 'en'];
  const [filter, setFilter] = useState('recommended');
  const [draft, setDraft] = useState<any>(null);
  const [catalogs, setCatalogs] = useState<any>({templates: [], voices: []});
  const [picker, setPicker] = useState('');
  const [search, setSearch] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const cachedCatalogs = useRef<any>(null);
  const alive = useRef(true);
  const lock = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, [account]);
  useEffect(() => { cachedCatalogs.current = null; }, [account]);
  const mine = roles.filter((role: any) => role.isMine);
  const rows = filter === 'mine' ? mine : roles.filter((role: any) => !role.isMine);
  const selected = roles.find((role: any) => role.id === selectedId);
  const currentName = selected?.name || currentRole?.name || c.default;
  const canManage = connected && activation === 'success' && !pendingId;

  const run = async (operation: (scope: any) => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setWorking(true); onBusy(true); setError('');
    const scope = getScope();
    try { await operation(scope); }
    catch (e: any) {
      if (alive.current) {
        const message = e?.code === 'JD_ROLE_LIMIT' ? c.limit : c.error;
        setError(message);
        if (!draft) onFeedback?.(message);
      }
    } finally {
      lock.current = false;
      if (alive.current) { setWorking(false); onBusy(false); }
    }
  };
  const openEditor = (role?: any) => {
    if (!canManage) return;
    if (!role && mine.length >= 10) { setError(c.limit); onFeedback?.(c.limit); return; }
    setPicker(''); setSearch(''); setError('');
    setDraft(role ? {id: role.id, name: role.name, role_code: role.roleCode,
      timbre_id: role.timbreId, img_path: role.avatar} :
      {name: '', role_code: '', timbre_id: '', img_path: AVATARS[0]});
    if (cachedCatalogs.current) {
      setCatalogs(cachedCatalogs.current);
      return;
    }
    void run(async scope => {
      const choices = await account.roleCatalogs(scope);
      if (!alive.current || !scope.isCurrent()) return;
      cachedCatalogs.current = choices;
      setCatalogs(choices);
    });
  };
  const close = () => { if (!working) { setDraft(null); setPicker(''); setError(''); } };
  const save = () => {
    if (!draft.name.trim() || !draft.role_code || !draft.timbre_id) { setError(c.invalid); return; }
    void run(async scope => {
      await account.saveRole(draft, scope);
      if (!alive.current || !scope.isCurrent()) return;
      setDraft(null); setFilter('mine'); await onRefresh();
    });
  };
  const remove = () => Alert.alert(c.removeTitle, c.removeHint, [
    {text: c.cancel, style: 'cancel'},
    {text: c.remove, style: 'destructive', onPress: () => void run(async scope => {
      await account.deleteRole(draft.id, scope);
      if (!alive.current || !scope.isCurrent()) return;
      setDraft(null); await onRefresh();
    })},
  ]);
  const upload = () => void run(async scope => {
    const result = await launchImageLibrary({mediaType: 'photo', selectionLimit: 1,
      maxWidth: 256, maxHeight: 256, quality: 0.8});
    if (result.didCancel) return;
    if (result.errorCode || !result.assets?.[0]?.uri) throw new Error('IMAGE_UNAVAILABLE');
    if (!scope.isCurrent()) return;
    const uri = await account.uploadRoleAvatar(result.assets[0], scope);
    if (alive.current && scope.isCurrent()) { setDraft((old: any) => ({...old, img_path: uri})); setPicker(''); }
  });
  const deferredSearch = useDeferredValue(search);
  const choiceRows = useMemo(() => {
    if (picker !== 'template' && picker !== 'voice') return [];
    const list = picker === 'template' ? catalogs.templates : catalogs.voices;
    return deferredSearch ? list.filter((row: any) => row.title.toLowerCase().includes(deferredSearch.toLowerCase())) : list;
  }, [catalogs, picker, deferredSearch]);

  // Show confirmed device/cloud information only. Cached role data must never
  // look like a live companion while Bluetooth or initial role sync is unavailable.
  if (!connected || activation !== 'success' || (!selected && !currentRole)) {
    const waiting = !connected ? connecting : activation === 'loading' ||
      (activation === 'success' && !failed);
    const title = !connected ? connecting ? c.connectingTitle : c.disconnectedTitle
      : activation !== 'success' ? c.serviceTitle : failed ? c.rolesFailedTitle : c.rolesTitle;
    const body = !connected ? connecting ? c.connectingBody : connectionError || c.disconnectedBody
      : activation !== 'success' ? activation === 'failed' ? c.failed : c.serviceBody
      : failed ? c.roleError : c.rolesBody;
    return <View style={s.welcome}>
      <View style={s.welcomeArtwork}>
        <View style={s.welcomeRing} />
        <View style={s.welcomeIcon}>
          {waiting ? <ActivityIndicator size="large" color="#4267D5" />
            : <Feather name={!connected ? 'bluetooth' : 'cloud'} size={32} color="#647DB4" />}
        </View>
      </View>
      <Text style={s.welcomeEyebrow}>{c.eyebrow}</Text>
      <Text style={s.welcomeTitle}>{title}</Text>
      <Text style={s.welcomeBody}>{body}</Text>
      {!waiting ? <TouchableOpacity accessibilityRole="button" style={s.welcomeButton}
        onPress={!connected ? onConnect : activation !== 'success' ? onActivate : onRefresh}>
        <Text style={s.newText}>{!connected ? c.connectionAction : c.retry}</Text>
        <Feather name="arrow-right" size={17} color="#fff" />
      </TouchableOpacity> : null}
      {!connected ? <Text style={s.welcomeHelp}>{c.connectionHelp}</Text> : null}
    </View>;
  }

  return <View>
    <Text style={s.eyebrow}>{c.eyebrow}</Text>
    <Text style={s.title}>{c.title}</Text>
    <Text style={s.subtitle}>{c.sub}</Text>
    <View style={s.service}>
      <View style={[s.dot, {backgroundColor: activation === 'success' ? '#2E8061' : '#B58E57'}]} />
      <Text style={s.serviceText}>{activation === 'success' ? `${c.service} · ${c.active}`
        : activation === 'loading' ? c.loading : activation === 'failed' ? c.failed : c.inactive}</Text>
      {activation === 'loading' ? <ActivityIndicator size="small" color="#4267D5" />
        : activation !== 'success' && connected ? <TouchableOpacity onPress={onActivate} accessibilityRole="button"><Text style={s.link}>{c.retry}</Text></TouchableOpacity> : null}
    </View>
    <View style={s.current}>
      <Text style={s.currentLabel}>{c.current}</Text>
      <View style={s.currentRow}>
        <Face large uri={selected?.avatar || currentRole?.img_path} system={selected?.isSystem || currentRole?.role_type === 'SYSTEM'} />
        <View style={s.flex}><Text style={s.currentName}>{currentName}</Text>
          <Text style={s.currentVoice}>{selected?.title || currentRole?.timbre_name || 'AI'}</Text></View>
        <Feather name="star" size={22} color="#B0BEEB" />
      </View>
      {currentRole?.prologue ? <Text numberOfLines={3} style={s.prologue}>“{currentRole.prologue}”</Text> : null}
      <Text style={s.currentHint}>{c.next}</Text>
    </View>
    <View style={s.section}>
      <View style={s.sectionHeading}><Text style={s.sectionTitle}>{c.manage}</Text><Text style={s.count}>{mine.length} / 10</Text></View>
      <TouchableOpacity accessibilityRole="button" disabled={!canManage || working || mine.length >= 10}
        onPress={() => openEditor()} style={[s.newButton, (!canManage || working || mine.length >= 10) && s.dim]}>
        {working && !draft ? <ActivityIndicator size="small" color="#fff" /> : <Feather name="plus" size={16} color="#fff" />}
        <Text style={s.newText}>{c.create}</Text>
      </TouchableOpacity>
    </View>
    <View style={s.filters}>
      {['recommended', 'mine'].map(key => <TouchableOpacity key={key} accessibilityRole="tab"
        accessibilityState={{selected: filter === key}} onPress={() => setFilter(key)} style={[s.filter, filter === key && s.filterOn]}>
        <Text style={[s.filterText, filter === key && s.filterTextOn]}>{key === 'mine' ? c.mine : c.recommended}</Text>
      </TouchableOpacity>)}
      <TouchableOpacity accessibilityLabel={c.refresh} accessibilityRole="button" disabled={loading || working || !connected}
        onPress={onRefresh} style={s.refresh}><Feather name="refresh-cw" size={17} color="#6C7484" /></TouchableOpacity>
    </View>
    {loading && !roles.length ? <ActivityIndicator style={{padding: 32}} color="#4267D5" />
      : failed ? <TouchableOpacity accessibilityRole="button" onPress={onRefresh} style={s.empty}><Text style={s.muted}>{c.roleError}</Text><Text style={s.link}>{c.retry}</Text></TouchableOpacity>
      : !rows.length ? <View style={s.empty}><Feather name="users" size={28} color="#A8AFBD" /><Text style={s.muted}>{filter === 'mine' ? c.emptyMine : c.empty}</Text></View>
      : rows.map((role: any) => <View style={s.role} key={role.id}>
        <View style={s.roleTop}><Face uri={role.avatar} system={role.isSystem} /><View style={s.flex}>
          <Text style={s.roleName}>{role.name}</Text><Text style={s.mutedSmall}>{role.title || 'AI'}</Text></View>
          {role.isMine ? <TouchableOpacity accessibilityLabel={`${c.edit} ${role.name}`} accessibilityRole="button"
            disabled={!canManage || working} onPress={() => openEditor(role)} style={s.edit}><Feather name="edit-2" size={17} color="#6C7484" /></TouchableOpacity> : null}
        </View>
        {role.description ? <Text numberOfLines={2} style={s.roleDescription}>{role.description}</Text> : null}
        <TouchableOpacity accessibilityRole="button" accessibilityState={{selected: selectedId === role.id}}
          disabled={!canManage || working || selectedId === role.id} onPress={() => onChoose(role)}
          style={[s.use, selectedId === role.id && s.useOn, !canManage && s.dim]}>
          {pendingId === role.id ? <ActivityIndicator size="small" color="#4267D5" /> : <Feather name={selectedId === role.id ? 'check' : 'arrow-up-right'} size={15} color="#4267D5" />}
          <Text style={s.useText}>{pendingId === role.id ? c.switching : selectedId === role.id ? c.selected : c.use}</Text>
        </TouchableOpacity>
      </View>)}
    <Modal visible={!!draft} transparent animationType="slide" onRequestClose={close}>
      <SafeAreaProvider>
      <KeyboardAvoidingView style={s.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <SafeAreaView edges={['bottom', 'left', 'right']} style={s.sheet}>
          <View style={s.grip} />
          <View style={s.sheetHeader}>
            <Text style={s.sectionTitle}>{picker ? (picker === 'avatar' ? c.avatar : picker === 'template' ? c.template : c.voice) : draft?.id ? c.edit : c.create}</Text>
            <TouchableOpacity accessibilityRole="button" disabled={working} onPress={picker ? () => {setPicker(''); setSearch('');} : close}><Text style={s.link}>{picker ? c.back : c.cancel}</Text></TouchableOpacity>
          </View>
          {error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[s.error, {marginHorizontal: 24}]}>{error}</Text> : null}
          {working && !cachedCatalogs.current ? <Text style={[s.mutedSmall, {marginHorizontal: 24, marginBottom: 12}]}>{c.loadingChoices}</Text> : null}
          {picker === 'template' || picker === 'voice' ? <>
            <View style={s.searchBox}><TextInput value={search} onChangeText={setSearch}
              placeholder={c.search} placeholderTextColor="#9098A6" style={s.input} /></View>
            <FlatList
              data={choiceRows} keyExtractor={(row: any) => row.value}
              keyboardShouldPersistTaps="handled" initialNumToRender={8} maxToRenderPerBatch={8} windowSize={5}
              contentContainerStyle={s.editor} style={s.choiceList}
              extraData={picker === 'template' ? draft?.role_code : draft?.timbre_id}
              ListEmptyComponent={<Text style={s.muted}>{c.noMatch}</Text>}
              renderItem={({item: row}: any) => <TouchableOpacity accessibilityRole="button" style={s.choice}
                onPress={() => {setDraft({...draft, [picker === 'template' ? 'role_code' : 'timbre_id']: row.value}); setPicker(''); setSearch('');}}>
                <View style={s.flex}><Text style={s.roleName}>{row.title}</Text>{row.subtitle ? <Text style={s.mutedSmall}>{row.subtitle === 'male' ? c.male : c.female}</Text> : null}</View>
                <Feather name={(picker === 'template' ? draft?.role_code : draft?.timbre_id) === row.value ? 'check-circle' : 'circle'} size={20} color="#4267D5" />
              </TouchableOpacity>}
            />
          </> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.editor}>
            {picker === 'avatar' ? <>
              <TouchableOpacity accessibilityRole="button" disabled={working} onPress={upload} style={s.upload}>
                <Feather name="image" size={20} color="#4267D5" /><Text style={s.link}>{c.photo}</Text></TouchableOpacity>
              <View style={s.avatarGrid}>{AVATARS.map(uri => <TouchableOpacity key={uri} accessibilityRole="button"
                accessibilityLabel={`${c.avatar} ${AVATARS.indexOf(uri) + 1}`} onPress={() => {setDraft({...draft, img_path: uri}); setPicker('');}}
                style={[s.avatarOption, draft?.img_path === uri && s.avatarSelected]}><Image source={{uri}} style={s.avatarImage} /></TouchableOpacity>)}</View>
            </> : draft ? <>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={c.avatar} disabled={working} onPress={() => setPicker('avatar')} style={s.avatarEdit}>
                <Face large uri={draft.img_path} /><Text style={s.link}>{c.avatar} · {c.edit}</Text></TouchableOpacity>
              <Text style={s.label}>{c.name}</Text>
              <TextInput value={draft.name} onChangeText={name => setDraft({...draft, name})} editable={!working} maxLength={20}
                placeholder={c.placeholder} placeholderTextColor="#9098A6" style={s.input} />
              {(['template', 'voice'] as const).map(key => <View key={key}><Text style={s.label}>{key === 'template' ? c.template : c.voice}</Text>
                <TouchableOpacity disabled={working} accessibilityRole="button" onPress={() => {Keyboard.dismiss(); setPicker(key); setSearch('');}} style={s.choice}>
                  <Text style={s.roleName}>{(key === 'template' ? catalogs.templates : catalogs.voices).find((row: any) => row.value === (key === 'template' ? draft.role_code : draft.timbre_id))?.title || c.choose}</Text>
                  <Feather name="chevron-right" size={18} color="#9098A6" />
                </TouchableOpacity></View>)}
              <Text style={s.mutedSmall}>{c.saved}</Text>
              {draft.id != null ? <TouchableOpacity accessibilityRole="button" disabled={working} onPress={remove} style={s.delete}><Text style={s.deleteText}>{c.remove}</Text></TouchableOpacity> : null}
            </> : null}
          </ScrollView>}
          {working ? <ActivityIndicator style={{padding: 12}} color="#4267D5" /> : null}
          {!picker ? <TouchableOpacity accessibilityRole="button" disabled={working} onPress={save} style={[s.save, working && s.dim]}><Text style={s.newText}>{c.save}</Text></TouchableOpacity> : null}
        </SafeAreaView>
      </KeyboardAvoidingView>
      </SafeAreaProvider>
    </Modal>
  </View>;
}

const s = StyleSheet.create({
  welcome: {paddingHorizontal: 16, paddingTop: 38, paddingBottom: 44, alignItems: 'center'},
  welcomeArtwork: {height: 170, width: 200, alignItems: 'center', justifyContent: 'center', marginBottom: 20},
  welcomeRing: {position: 'absolute', width: 154, height: 154, borderRadius: 77, borderWidth: 1, borderColor: '#E0E6F0'},
  welcomeIcon: {width: 98, height: 98, borderRadius: 32, backgroundColor: '#EAF0F9', alignItems: 'center', justifyContent: 'center'},
  welcomeEyebrow: {fontSize: 10, letterSpacing: 2.2, color: '#929CAF', fontWeight: '600'},
  welcomeTitle: {fontSize: 24, lineHeight: 34, fontWeight: '700', color: '#202D43', textAlign: 'center', marginTop: 14},
  welcomeBody: {fontSize: 14, lineHeight: 24, color: '#77808E', textAlign: 'center', marginTop: 14},
  welcomeButton: {flexDirection: 'row', gap: 12, backgroundColor: '#4267D5', paddingVertical: 16, paddingHorizontal: 28, borderRadius: 28, marginTop: 28, alignItems: 'center'},
  welcomeHelp: {fontSize: 11, lineHeight: 18, textAlign: 'center', color: '#929CAF', marginTop: 18},
  eyebrow: {fontSize: 11, letterSpacing: 2.2, fontWeight: '700', color: '#7382A3', marginTop: 14},
  title: {fontSize: 29, lineHeight: 38, letterSpacing: -0.8, fontWeight: '700', color: '#182231', marginTop: 10},
  subtitle: {fontSize: 14, lineHeight: 22, color: '#77808E', marginTop: 8, marginBottom: 20},
  service: {flexDirection: 'row', alignItems: 'center', paddingBottom: 18, gap: 8},
  dot: {height: 6, width: 6, borderRadius: 3}, serviceText: {flex: 1, color: '#6C7484', fontSize: 12},
  link: {color: '#4267D5', fontSize: 13, fontWeight: '600', paddingVertical: 6},
  current: {backgroundColor: '#202D43', borderRadius: 24, padding: 22, marginBottom: 28},
  currentLabel: {color: '#A7B7D1', fontSize: 11, letterSpacing: 1.3, marginBottom: 20},
  currentRow: {flexDirection: 'row', alignItems: 'center', gap: 15}, flex: {flex: 1},
  currentName: {fontSize: 22, fontWeight: '700', color: '#fff'}, currentVoice: {fontSize: 12, color: '#B9C6DB', marginTop: 8},
  currentHint: {fontSize: 11, lineHeight: 18, color: '#A7B7D1', marginTop: 20},
  prologue: {color: '#DDE5F4', fontSize: 14, lineHeight: 23, marginTop: 18},
  face: {width: 48, height: 48, borderRadius: 16, backgroundColor: '#E8EDF9', alignItems: 'center', justifyContent: 'center', overflow: 'hidden'},
  faceLarge: {width: 76, height: 76, borderRadius: 23}, faceImage: {width: '100%', height: '100%'},
  section: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12},
  sectionHeading: {flexGrow: 1, flexBasis: 112, minWidth: 0},
  sectionTitle: {fontSize: 17, fontWeight: '700', color: '#182231'}, count: {fontSize: 11, color: '#8A93A1', marginTop: 5},
  newButton: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 44, gap: 6, backgroundColor: '#4267D5', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 24},
  newText: {fontSize: 13, fontWeight: '600', color: '#fff'},
  filters: {flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 20, marginBottom: 14},
  filter: {paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20}, filterOn: {backgroundColor: '#E6EBF5'},
  filterText: {fontSize: 13, color: '#7C8593'}, filterTextOn: {color: '#293C62', fontWeight: '600'},
  refresh: {marginLeft: 'auto', padding: 12}, empty: {alignItems: 'center', gap: 12, backgroundColor: '#fff', borderRadius: 22, padding: 30},
  muted: {fontSize: 13, lineHeight: 22, color: '#7C8593', textAlign: 'center'}, mutedSmall: {fontSize: 12, lineHeight: 20, color: '#87909E', marginTop: 4},
  role: {padding: 18, backgroundColor: '#fff', borderRadius: 20, marginBottom: 12}, roleTop: {flexDirection: 'row', alignItems: 'center', gap: 13},
  roleName: {fontSize: 15, color: '#263243', fontWeight: '600', flexShrink: 1}, edit: {padding: 10},
  roleDescription: {fontSize: 13, lineHeight: 21, color: '#7C8593', marginTop: 12},
  use: {alignSelf: 'flex-end', flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 14, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: '#F1F4FA', borderRadius: 20},
  useOn: {backgroundColor: '#E9EFFC'}, useText: {fontSize: 12, color: '#4267D5', fontWeight: '600'}, dim: {opacity: 0.45},
  overlay: {flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(13,24,41,0.42)'},
  sheet: {backgroundColor: '#FAFBFD', borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: '90%', paddingBottom: 12},
  choiceList: {flexGrow: 0, maxHeight: 430}, searchBox: {paddingHorizontal: 24, paddingBottom: 12},
  grip: {height: 4, width: 34, borderRadius: 2, backgroundColor: '#D8DEE8', alignSelf: 'center', marginTop: 10},
  sheetHeader: {paddingHorizontal: 24, paddingVertical: 17, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  editor: {paddingHorizontal: 24, paddingBottom: 20}, avatarEdit: {alignItems: 'center', gap: 10, paddingVertical: 12},
  label: {fontSize: 12, fontWeight: '600', color: '#778294', marginTop: 20, marginBottom: 10},
  input: {padding: 14, backgroundColor: '#fff', borderRadius: 14, color: '#263243', fontSize: 15, minHeight: 50},
  choice: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 16, borderRadius: 14, backgroundColor: '#fff', marginBottom: 8},
  save: {marginHorizontal: 24, backgroundColor: '#4267D5', alignItems: 'center', padding: 17, borderRadius: 28},
  delete: {alignItems: 'center', padding: 18, marginTop: 15}, deleteText: {fontSize: 13, color: '#BC4F4F'},
  error: {color: '#BC4F4F', fontSize: 13, lineHeight: 20, marginVertical: 12},
  avatarGrid: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10},
  avatarOption: {width: '21%', aspectRatio: 1, borderWidth: 2, borderColor: 'transparent', borderRadius: 18, padding: 3},
  avatarSelected: {borderColor: '#4267D5'}, avatarImage: {width: '100%', height: '100%', borderRadius: 13},
  upload: {padding: 18, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#EEF2FA', borderRadius: 14, marginBottom: 18},
});
