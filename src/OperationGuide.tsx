import React, {useState} from 'react';
import {Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import Svg, {Circle, Path, Text as SvgText} from 'react-native-svg';
import Feather from 'react-native-vector-icons/Feather';

// Numbered locations follow the supplied three-quarter product drawing.
const parts = [
  [177, 71, '拍照键', 'Capture button'], [75, 108, '多功能触摸区', 'Touch strip'],
  [159, 103, '电源拨动键', 'Power switch'], [236, 68, '摄像头', 'Camera'],
  [327, 67, '隐私灯', 'Privacy light'], [201, 125, 'Type-C 充电口', 'USB-C port'],
] as const;
const commands = [
  ['拍照', 'Photo', '拍张照片', 'Take a photo'],
  ['录像', 'Video', '开始录像 / 结束录像', 'Start / stop video recording'],
  ['独立录音', 'Audio recording', '开始录音 / 结束录音', 'Start / stop audio recording'],
  ['下载热点', 'Transfer hotspot', '开启热点 / 关闭热点', 'Turn the hotspot on / off'],
];
const phoneCommands = [
  ['手机音乐', 'Music', '播放音乐 / 暂停播放', 'Play / pause music'],
  ['切歌', 'Tracks', '上一曲 / 下一曲', 'Previous / next track'],
  ['音量', 'Volume', '增大音量 / 减小音量', 'Turn the volume up / down'],
  ['来电响铃时', 'Incoming call', '接听电话 / 拒接电话', 'Answer / decline the call'],
];
export default function OperationGuide({lang, onClose}: {lang: string; onClose: () => void}) {
  const zh = lang.toLowerCase().startsWith('zh');
  const l = (cn: string, en: string) => zh ? cn : en;
  const [tab, setTab] = useState(0);
  const tabs = [l('按键', 'Controls'), l('语音指令', 'Commands'), l('AI 对话', 'AI chat')];
  const row = (title: string, detail: string) => <View key={title} style={s.row}><Text style={s.label}>{title}</Text><Text style={s.body}>{detail}</Text></View>;
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <SafeAreaProvider><SafeAreaView style={s.page}>
      <View style={s.header}><TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel={l('返回','Back')} style={s.back}><Feather name="arrow-left" size={22} color="#17202E" /></TouchableOpacity><Text style={s.heading}>{l('眼镜操作指南','Glasses guide')}</Text></View>
      <View style={s.tabs}>{tabs.map((title,i)=><TouchableOpacity key={title} accessibilityRole="tab" accessibilityState={{selected: tab===i}} onPress={()=>setTab(i)} style={[s.tab, tab===i && s.selected]}><Text numberOfLines={1} adjustsFontSizeToFit style={s.label}>{title}</Text></TouchableOpacity>)}</View>
      <ScrollView key={tab} contentContainerStyle={s.content}>
        {tab===0 && <>
          <View style={s.card}><Text style={s.heading}>{l('认识眼镜','Find the controls')}</Text>
          <Svg accessible={false} width="100%" height={180} viewBox="0 0 350 185">
            <Path d="M231 62 Q174 77 72 109 Q35 120 18 160 Q12 174 23 178 Q32 181 39 165 Q55 134 83 128 L234 85 Z M316 82 L182 130 Q160 139 148 167 L142 177 Q134 184 127 178 Q122 174 128 163 L140 138 Q148 122 165 117 L307 66 Z" fill="#DBE2EA" stroke="#344253" strokeWidth={3}/>
            <Path d="M226 61 Q257 42 282 57 L295 69 Q307 51 321 56 Q339 61 340 94 Q341 120 328 125 Q311 129 303 107 L296 82 Q290 72 286 81 L283 106 Q279 129 261 131 Q242 133 237 111 Z" fill="#E9EFF4" stroke="#344253" strokeWidth={5}/>
            <Path d="M70 114 L119 99 M160 98 L171 95 M175 78 L186 75 M202 121 L210 118" stroke="#65758B" strokeWidth={3}/>
            {parts.map(([x,y],i)=><React.Fragment key={i}><Circle cx={x} cy={y} r={8} fill="#405EC1"/><SvgText x={x} y={y+3.3} textAnchor="middle" fontSize={10} fontWeight="bold" fill="white">{String(i+1)}</SvgText></React.Fragment>)}
          </Svg>
          <View style={s.legend}>{parts.map((part,i)=><Text key={i} style={s.legendItem}>{i+1}  {zh?part[2]:part[3]}</Text>)}</View></View>
          <View style={s.card}><Text style={s.heading}>{l('拍照键','Capture button')}</Text>
          {row(l('拍照','Photo'),l('空闲时单击。听到快门声、隐私灯闪两次后，在相册确认照片。','Press once when idle. Listen for the shutter and watch for two flashes, then check Gallery.'))}
          {row(l('录像','Video'),l('连续双击开始，再双击停止并保存。','Double-press to start. Double-press again to stop and save.'))}
          {row(l('独立录音','Audio recording'),l('连续三击开始，单击停止并保存。','Triple-press to start. Press once to stop and save.'))}
          {row(l('电话','Calls'),l('来电单击接听，长按约 3 秒拒接；通话中单击挂断。','Press once to answer or end a call. Hold for about 3 seconds to decline.'))}</View>
          <View style={s.card}><Text style={s.heading}>{l('镜腿触摸区','Temple touch strip')}</Text>
          {row(l('音乐与音量','Music and volume'),l('单击播放或暂停，双击下一曲，三击上一曲，滑动调节音量。','Tap to play or pause, double-tap for next, triple-tap for previous. Slide to adjust volume.'))}
          {row(l('结束导入后','After importing'),l('长按触摸区约 2.5 秒关闭已开启的下载热点，再拍摄或录音。','Hold the touch strip for about 2.5 seconds to close the transfer hotspot before recording again.'))}</View>
        </>}
        {tab===1 && <View style={s.card}>
          <Text accessibilityRole="header" style={s.heading}>{l('确保退出 AI 对话后，直接说出下面的指令。', 'Exit AI chat, then say one of these commands.')}</Text>
          {commands.map(([cn, en, phrase, meaning]) => row(l(cn, en), l(phrase, meaning)))}
          <Text style={s.note}>{l('录制中可说对应的结束口令。请等文件保存完成再关机或导入。','Use the matching stop phrase while recording. Let the file finish saving before importing or powering off.')}</Text>
          <Text accessibilityRole="header" style={[s.heading, s.phoneCommandHeading]}>{l('请先将手机连接到眼镜的经典蓝牙，再使用以下指令。', 'Connect your phone to the glasses via Classic Bluetooth before using these commands.')}</Text>
          {phoneCommands.map(([cn, en, phrase, meaning]) => row(l(cn, en), l(phrase, meaning)))}
        </View>}
        {tab===2 && <View style={s.card}><Text style={s.heading}>{l('开始一次对话','Start a conversation')}</Text>
          {row(l('先让眼镜联网','Get online'),l('完成 AI 服务激活，连接手机经典蓝牙并开启蓝牙网络共享。','Activate the AI service, connect the glasses over Bluetooth and enable internet sharing on your phone.'))}
          {row(l('任选一种方式唤醒','Wake AI either way'),l('长按拍照键约 1 秒，或说“小乐小乐”。两种方式都是听到提示音表示已进入 AI，听到欢迎语后再讲话。','Hold the capture button for about one second or use the wake word. The tone signals entry. Start speaking after the welcome message.'))}
          {row(l('打断或退出','Interrupt or exit'),l('单击拍照键可以打断当前回复，继续提问。要结束 AI 对话，说“退出对话”，或长按拍照键直到听到提示音。','Press the camera button once to interrupt a reply and ask another question. To end the conversation, use the voice command to exit or hold the camera button until you hear a tone.'))}
          {row(l('拍摄与识图','Capture and visual questions'),l('“帮我拍张照片”“开始录像”“停止录像”“开始录音”“停止录音”。想了解眼前的物体时，稳住镜头说“帮我看看前面有什么”。','Ask your glasses to take a photo or start or stop a recording. To identify something, hold the camera steady and ask about the object in front of you.'))}
          {row(l('翻译与有声书','Translation and audiobooks'),l('说“进入英语翻译模式”，结束时说“退出翻译模式”。说“播放有声书”，再告诉眼镜书名或内容。','Ask for translation into the language you need and tell the glasses when to end translation. For an audiobook, ask to play one and give its title.'))}
        </View>}
      </ScrollView>
    </SafeAreaView></SafeAreaProvider>
  </Modal>;
}
const s=StyleSheet.create({
  phoneCommandHeading: {marginTop: 24},
  page:{flex:1,backgroundColor:'#F5F6F8'},header:{flexDirection:'row',alignItems:'center',padding:10,gap:8},
  back:{width:44,height:44,alignItems:'center',justifyContent:'center'},heading:{fontSize:18,fontWeight:'700',color:'#17202E'},
  tabs:{flexDirection:'row',gap:4,paddingHorizontal:16},tab:{flex:1,paddingVertical:12,alignItems:'center',borderRadius:16},selected:{backgroundColor:'#E4EAF9'},
  content:{padding:16,gap:12},card:{padding:18,borderRadius:20,backgroundColor:'#fff'},row:{marginTop:16},
  label:{fontSize:14,fontWeight:'600',color:'#263447'},body:{fontSize:14,lineHeight:22,marginTop:4,color:'#566375'},
  note:{fontSize:13,lineHeight:20,marginTop:18,color:'#566375'},legend:{flexDirection:'row',flexWrap:'wrap'},legendItem:{width:'50%',paddingVertical:5,fontSize:12,color:'#43546B'},
});
