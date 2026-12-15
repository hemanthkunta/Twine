import React, {useEffect, useState} from 'react';
import {ActivityIndicator, Modal, Text, TouchableOpacity, View} from 'react-native';
import {mediaSource} from '../services/mediaSource';

type Source = Awaited<ReturnType<typeof mediaSource>>;

function Player({source, failed}: {source: Source; failed: () => void}) {
  const {useVideoPlayer, VideoView} = require('expo-video') as typeof import('expo-video');
  const player = useVideoPlayer(source, instance => instance.play());
  useEffect(() => {
    const subscription = player.addListener('statusChange', event => {
      if (event.status === 'error') failed();
    });
    if (player.status === 'error') failed();
    return () => subscription.remove();
  }, [player, failed]);
  return <VideoView player={player} nativeControls contentFit="contain" style={{flex:1}} />;
}

export default function ChatVideo({url, duration, note}: {url:string; duration?:string | null; note?:boolean}) {
  const [visible, show] = useState(false);
  const [source, setSource] = useState<Source>();
  const [error, setError] = useState(false);
  const failed = React.useCallback(() => setError(true), []);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void mediaSource(url).then(result => { if (active) setSource(result); })
      .catch(() => { if (active) failed(); });
    return () => { active = false; };
  }, [visible, url, failed]);
  const close = () => { show(false); setSource(undefined); setError(false); };
  return <>
    <TouchableOpacity accessibilityLabel={note ? 'Play video note' : 'Play video'} accessibilityRole="button"
      onPress={() => show(true)} style={{width:200,height:note ? 200 : 116,backgroundColor:'#132739',borderRadius:note ? 100 : 12,alignItems:'center',justifyContent:'center'}}>
      <Text style={{fontSize:26,color:'#7ad4ff'}}>▶</Text>
      <Text style={{color:'white',marginTop:8}}>{note ? 'Video note' : 'Play video'}{duration ? ' · ' + duration : ''}</Text>
    </TouchableOpacity>
    {visible && <Modal visible onRequestClose={close} animationType="fade">
      <View style={{flex:1,backgroundColor:'black',paddingVertical:48}}>
        <TouchableOpacity accessibilityRole="button" onPress={close} style={{alignSelf:'flex-end',padding:16}}>
          <Text style={{color:'#7ad4ff',fontSize:16}}>Close video</Text>
        </TouchableOpacity>
        {error ? <Text style={{color:'white',textAlign:'center'}}>Video unavailable. Close and try again.</Text>
          : source ? <Player source={source} failed={failed} /> : <ActivityIndicator color="#7ad4ff" />}
      </View>
    </Modal>}
  </>;
}
