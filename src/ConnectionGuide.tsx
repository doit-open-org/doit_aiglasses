import React from 'react';
import {Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import Feather from 'react-native-vector-icons/Feather';

type Step = {title: string; path: string; row: string; icon: string; toggle?: boolean; hint?: string};

export default function ConnectionGuide({mode, lang, onClose}: {
  mode: 'audio' | 'pan'; lang: string; onClose: () => void;
}) {
  const l = (zh: string, en: string) => lang.toLowerCase().startsWith('zh') ? zh : en;
  const ios = Platform.OS === 'ios';
  const steps: Step[] = [
    {title: l('打开眼镜电源，开启手机蓝牙', 'Power on your glasses and turn on Bluetooth'),
      path: l('手机设置 › 蓝牙', 'Phone settings › Bluetooth'), row: l('蓝牙', 'Bluetooth'), icon: 'bluetooth', toggle: true},
    {title: l('在蓝牙列表中点选眼镜', 'Select the glasses in the Bluetooth list'),
      path: l('蓝牙 › 设备列表', 'Bluetooth › Devices'), row: 'CL_GLASSES_PAN', icon: 'headphones',
      hint: l('按提示配对并允许通话和媒体音频。听到连接提示音后即可继续。若已改名，请选择修改后的名称。', 'Pair when prompted and allow calls and media audio. Listen for the connection tone. If renamed, select the new name.')},
  ];
  if (mode === 'pan') {
    steps.push(ios
      ? {title: l('开启蜂窝数据', 'Turn on cellular data'), path: l('设置 › 蜂窝网络', 'Settings › Cellular'), row: l('蜂窝数据', 'Cellular Data'), icon: 'bar-chart', toggle: true}
      : {title: l('打开网络共享设置', 'Open tethering settings'), path: l('设置 › 网络和互联网', 'Settings › Network & internet'), row: l('热点与网络共享', 'Hotspot & tethering'), icon: 'settings', hint: l('菜单可能叫“个人热点”。也可以在设置中搜索“蓝牙网络共享”。', 'Menu names vary. Search Settings for “Bluetooth tethering” if needed.')});
    steps.push({title: l('共享手机网络', 'Share your internet connection'),
      path: ios ? l('设置 › 个人热点', 'Settings › Personal Hotspot') : l('热点与网络共享', 'Hotspot & tethering'),
      row: ios ? l('允许其他人加入', 'Allow Others to Join') : l('蓝牙网络共享', 'Bluetooth tethering'),
      icon: 'link', toggle: true, hint: l('确认手机本身能上网，然后返回 App 查看眼镜状态。', 'Check that your phone has internet access, then return to the app.')});
  }
  return <Modal visible transparent animationType="fade" onRequestClose={onClose}>
    <View style={s.overlay}><View style={s.card}>
      <View style={s.header}><Text accessibilityRole="header" style={s.title}>{mode === 'audio' ? l('连接经典蓝牙', 'Connect Classic Bluetooth') : l('通过蓝牙共享网络', 'Share internet over Bluetooth')}</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={l('关闭', 'Close')} style={s.close} onPress={onClose}><Feather name="x" size={20} color="#49556A" /></TouchableOpacity></View>
      <ScrollView contentContainerStyle={s.content}>
        {steps.map((step, index) => <View key={step.title} style={s.step}>
          <Text style={s.stepTitle}>{index + 1}. {step.title}</Text>
          <View style={s.example} accessible accessibilityLabel={[step.path, step.row].join(', ')}>
            <Text style={s.path}>{step.path}</Text>
            <View style={s.row}><Feather name={step.icon as any} size={20} color="#4267D5" />
              <Text style={s.label}>{step.row}</Text>
              {step.toggle ? <View style={s.track}><View style={s.thumb} /></View> : <Feather name="chevron-right" size={19} color="#4267D5" />}
            </View>
          </View>
          {step.hint && <Text style={s.hint}>{step.hint}</Text>}
        </View>)}
      </ScrollView>
    </View></View>
  </Modal>;
}
const s = StyleSheet.create({
  overlay: {flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(13,24,41,0.42)'},
  card: {maxHeight: '86%', borderRadius: 24, backgroundColor: 'white', overflow: 'hidden'},
  header: {flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 8, paddingVertical: 8},
  title: {flex: 1, fontSize: 20, fontWeight: '700', color: '#17202E'}, close: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  content: {paddingHorizontal: 20, paddingBottom: 20}, step: {marginTop: 12}, stepTitle: {fontSize: 15, fontWeight: '600', color: '#17202E'},
  example: {marginTop: 8, padding: 12, backgroundColor: '#F2F5FA', borderRadius: 14}, path: {color: '#616D80', fontSize: 12, marginBottom: 7},
  row: {minHeight: 42, padding: 10, gap: 8, flexDirection: 'row', alignItems: 'center', borderRadius: 10, backgroundColor: 'white', borderColor: '#B9C9EE', borderWidth: 1},
  label: {flex: 1, color: '#17202E', fontSize: 14}, track: {width: 36, height: 22, borderRadius: 11, backgroundColor: '#25845D', alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: 2},
  thumb: {width: 18, height: 18, borderRadius: 9, backgroundColor: 'white'}, hint: {fontSize: 12, lineHeight: 19, marginTop: 6, color: '#616D80'},
});
