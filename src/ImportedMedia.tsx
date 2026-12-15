import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, AppState, FlatList, Image, Modal, StyleSheet, Text, TouchableOpacity, UIManager, View} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import Video from 'react-native-video';
import Feather from 'react-native-vector-icons/Feather';
import {formatFileSize, getExtension, getMediaKind} from './utils/protocol';
import {prepareOpusFile, removeLocalFiles} from './services/documentExport';

const uriOf = (path: string) => `file://${path.split('/').map(encodeURIComponent).join('/')}`;
export default function ImportedMedia({items, lang}: any) {
  const zh = String(lang).startsWith('zh');
  const [filter, setFilter] = useState('all');
  const [preview, setPreview] = useState<any>(null);
  const [source, setSource] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(true);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const videoRef = useRef<any>(null);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => { if (state !== 'active') setPaused(true); });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!preview) { setSource(''); setPaused(true); return undefined; }
    let live = true;
    let temporary = '';
    setSource(''); setError(''); setPaused(true); setTime(0); setDuration(0);
    setPreparing(true);
    void (async () => {
      try {
        if (getMediaKind(preview.fileName) !== 'image' && UIManager?.getViewManagerConfig &&
          !UIManager.getViewManagerConfig('RCTVideo')) {
          if (live) {
            setError(zh ? '当前 App 尚未集成播放组件，请更新 App。文件已保留。' : 'This app needs its media player module. Update the app to play this file. The file is kept.');
            setPreparing(false);
          }
          return;
        }
        let path = preview.path;
        if (getExtension(preview.fileName) === 'opus') {
          const ready = await prepareOpusFile(preview);
          path = ready.path;
          temporary = ready.temporaryDirectory || ready.temporaryPath || '';
        }
        if (live) { setSource(uriOf(path)); setPreparing(false); }
        else if (temporary) await removeLocalFiles([{path: temporary}]);
      } catch (_) {
        if (live) { setError(zh ? '暂时无法处理这个文件，原文件已保留。' : 'Could not prepare this file. The original is kept.'); setPreparing(false); }
      }
    })();
    return () => { live = false; if (temporary) void removeLocalFiles([{path: temporary}]); };
  }, [preview, zh]);
  const labels = zh ? ['全部', '照片', '视频', '录音'] : ['All', 'Photos', 'Videos', 'Audio'];
  const rows = useMemo(() => filter === 'all' ? items : items.filter((item: any) => getMediaKind(item.fileName) === filter), [items, filter]);
  const renderItem = useCallback(({item}: any) => {
    const media = getMediaKind(item.fileName);
    return <TouchableOpacity accessibilityRole="button" accessibilityLabel={item.fileName}
      style={s.tile} onPress={() => setPreview(item)}>
      <View style={s.thumbnail}>{media === 'image' ? <Image source={{uri: uriOf(item.path)}} style={s.photo} resizeMode="cover" />
        : <Feather name={media === 'video' ? 'play-circle' : media === 'audio' ? 'headphones' : 'file'} size={34} color="#778BAE" />}
        <View style={s.badge}><Text style={s.badgeText}>{getExtension(item.fileName).toUpperCase()}</Text></View></View>
      <Text style={s.name} numberOfLines={1}>{item.fileName}</Text>
      <Text style={s.size}>{formatFileSize(item.size)}</Text>
    </TouchableOpacity>;
  }, []);
  const kind = preview ? getMediaKind(preview.fileName) : '';
  const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  return <View style={s.library}>
    <Text style={s.hint}>{zh ? '保存在这台手机，断开眼镜也能查看。' : 'Saved on this phone. Browse without your glasses.'}</Text>
    <View style={s.filters}>{['all', 'image', 'video', 'audio'].map((key, index) => <TouchableOpacity
      key={key} accessibilityRole="tab" accessibilityState={{selected: key === filter}} onPress={() => setFilter(key)}
      style={[s.filter, key === filter && s.filterOn]}><Text style={[s.filterText, key === filter && s.filterTextOn]}>{labels[index]}</Text></TouchableOpacity>)}</View>
    <FlatList data={rows} renderItem={renderItem} keyExtractor={(item: any) => item.id}
      numColumns={2} initialNumToRender={6} maxToRenderPerBatch={6} windowSize={5}
      columnWrapperStyle={s.grid} contentContainerStyle={s.listContent}
      ListEmptyComponent={<View style={s.empty}><Feather name="image" size={34} color="#A1ABBA" />
      <Text style={s.emptyTitle}>{zh ? '还没有导入内容' : 'No imported captures yet'}</Text>
      <Text style={s.hint}>{zh ? '从“眼镜内容”导入后，会保留在这里。' : 'Import from Glasses to keep your captures here.'}</Text></View>}
    />
    <Modal visible={!!preview} animationType="fade" onRequestClose={() => setPreview(null)}>
      <SafeAreaProvider><SafeAreaView style={s.preview}>
        <View style={s.previewHeader}><Text numberOfLines={1} style={s.previewName}>{preview?.fileName}</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={zh ? '关闭预览' : 'Close preview'}
            onPress={() => {setPaused(true); setPreview(null);}} style={s.close}><Feather name="x" size={24} color="#fff" /></TouchableOpacity></View>
        <View style={s.player}>
          {preparing ? <ActivityIndicator size="large" color="#A8BBF0" /> : error ? <View style={s.playError}>
            <Feather name="alert-circle" size={32} color="#AEBBCD" /><Text style={s.errorText}>{error}</Text></View>
            : preview && source && kind === 'image' ? <Image source={{uri: source}} resizeMode="contain" style={s.photo}
              onError={() => setError(zh ? '图片暂时无法显示，原文件已保留。' : 'Cannot display this image. The original is kept.')} />
            : preview && source ? <>
              {kind === 'audio' ? <View style={s.audioArtwork}><Feather name="headphones" size={70} color="#A8BBF0" />
                <Text style={s.audioTitle}>{zh ? '我的录音' : 'Your recording'}</Text></View> : null}
              <Video ref={videoRef} source={{uri: source}} style={kind === 'audio' ? s.audioPlayer : s.photo}
                controls={kind === 'video'} resizeMode="contain" paused={paused} playInBackground={false} playWhenInactive={false}
                onLoad={(event: any) => {setDuration(event.duration || 0); setPaused(false);}}
                onProgress={(event: any) => setTime(event.currentTime || 0)}
                onEnd={() => {setPaused(true); videoRef.current?.seek(0); setTime(0);}}
                onError={(event: any) => {
                  const detail = event?.error || {};
                  console.warn('[AiGlassesPanel] local playback failed', JSON.stringify({
                    extension: getExtension(preview.fileName), code: detail.errorCode,
                    domain: detail.domain, decoder: String(detail.errorException || detail.errorString || '').slice(0, 350),
                  }));
                  setError(getExtension(preview.fileName) === 'avi'
                    ? zh ? '当前播放器无法解码此 AVI 视频。眼镜的 MJPEG 视频需要额外解码支持，原文件已保留。' : 'This player cannot decode this AVI video. Glasses MJPEG video needs additional decoding support. The original is kept.'
                    : zh ? '播放失败，文件已保留。可检查文件格式或稍后重试。' : 'Playback failed. The original is kept. Check the format or try again.');
                }} />
            </> : null}
        </View>
        {source && !error && kind === 'audio' ? <View style={s.audioControls}>
          <Text style={s.time}>{clock(time)} / {clock(duration)}</Text>
          <View style={s.controlsRow}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={zh ? '后退15秒' : 'Back 15 seconds'} onPress={() => videoRef.current?.seek(Math.max(0, time - 15))}><Feather name="rotate-ccw" size={25} color="#fff" /></TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={paused ? (zh ? '播放' : 'Play') : (zh ? '暂停' : 'Pause')}
              onPress={() => setPaused(!paused)} style={s.playButton}><Feather name={paused ? 'play' : 'pause'} size={28} color="#1E2A40" /></TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={zh ? '前进15秒' : 'Forward 15 seconds'} onPress={() => videoRef.current?.seek(Math.min(duration, time + 15))}><Feather name="rotate-cw" size={25} color="#fff" /></TouchableOpacity>
          </View>
        </View> : null}
      </SafeAreaView></SafeAreaProvider>
    </Modal>
  </View>;
}

const s = StyleSheet.create({
  library: {flex: 1, minHeight: 0}, listContent: {paddingBottom: 24},
  hint: {fontSize: 12, color: '#8993A1', lineHeight: 20, marginVertical: 12},
  filters: {flexDirection: 'row', gap: 5, marginBottom: 18}, filter: {paddingHorizontal: 14, paddingVertical: 9, borderRadius: 22}, filterOn: {backgroundColor: '#E7ECF7'},
  filterText: {fontSize: 12, color: '#8993A1'}, filterTextOn: {color: '#4267D5', fontWeight: '600'},
  empty: {alignItems: 'center', padding: 28, borderRadius: 24, backgroundColor: '#fff', marginTop: 12}, emptyTitle: {fontSize: 16, fontWeight: '600', marginTop: 18, color: '#273447'},
  grid: {justifyContent: 'space-between', gap: 12, marginBottom: 12},
  tile: {width: '48%', paddingBottom: 12, backgroundColor: '#fff', borderRadius: 18, overflow: 'hidden'},
  thumbnail: {height: 128, backgroundColor: '#E9EEF6', alignItems: 'center', justifyContent: 'center'}, photo: {width: '100%', height: '100%'},
  badge: {position: 'absolute', bottom: 8, right: 8, backgroundColor: 'rgba(27,40,60,0.65)', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7}, badgeText: {fontSize: 9, color: '#fff'},
  name: {fontSize: 12, fontWeight: '500', color: '#28374B', paddingHorizontal: 10, marginTop: 10}, size: {fontSize: 10, color: '#97A1AF', paddingHorizontal: 10, marginTop: 5},
  preview: {flex: 1, backgroundColor: '#121D2D'}, previewHeader: {flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12}, previewName: {flex: 1, color: '#E5EAF2', fontSize: 13}, close: {padding: 8},
  player: {flex: 1, alignItems: 'center', justifyContent: 'center'}, playError: {padding: 32, alignItems: 'center', gap: 20}, errorText: {color: '#BDC8D9', textAlign: 'center', lineHeight: 24},
  audioArtwork: {width: 220, height: 220, backgroundColor: '#202F45', borderRadius: 40, alignItems: 'center', justifyContent: 'center', gap: 24}, audioTitle: {color: '#BDC8D9', fontSize: 14},
  audioPlayer: {width: 1, height: 1, position: 'absolute'}, audioControls: {padding: 32, paddingBottom: 50}, time: {color: '#A3B2C8', textAlign: 'center', marginBottom: 24}, controlsRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly'}, playButton: {width: 64, height: 64, borderRadius: 32, backgroundColor: '#D9E3FA', alignItems: 'center', justifyContent: 'center'},
});
