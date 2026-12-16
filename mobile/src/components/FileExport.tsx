import React, {useEffect, useRef, useState} from 'react';
import {Alert, Text, TouchableOpacity} from 'react-native';
import {File, Paths} from 'expo-file-system';
import {mediaSource, uploadUri} from '../services/mediaSource';
import {randomBytes} from '../services/cryptoPolyfill';

export default function FileExport({url}:{url:string}) {
  const [busy,setBusy] = useState(false);
  const active = useRef(false);
  const pending = useRef(false);
  useEffect(()=>{
    active.current=true;
    return ()=>{ active.current=false; };
  },[]);
  if (!uploadUri(url)) return null;

  async function download() {
    if (!active.current || pending.current) return;
    pending.current=true;
    setBusy(true);
    let file:File|undefined;
    try {
      const sharing = require('expo-sharing') as typeof import('expo-sharing');
      if (!await sharing.isAvailableAsync()) throw Error();
      const {uri,headers}=await mediaSource(url);
      if (!active.current) return;
      const extension = uri.slice(uri.lastIndexOf('.')+1);
      const id = Array.from(randomBytes(12), x=>x.toString(16).padStart(2,'0')).join('');
      file = new File(Paths.cache,'twine-'+id+'.'+extension);
      await File.downloadFileAsync(uri,file,{headers});
      if (!active.current) return;
      await sharing.shareAsync(file.uri,{dialogTitle:'Export attachment'});
      // Android can resolve before the chosen app has opened the file.
      const exported=file;
      setTimeout(()=>remove(exported), 5*60_000);
      file=undefined;
    } catch {
      if (active.current) Alert.alert('Export unavailable','Check your connection and try again in an updated Twine build.');
    } finally {
      if (file) remove(file);
      pending.current=false;
      if (active.current) setBusy(false);
    }
  }
  function remove(file:File) {
    try { if (file.exists) file.delete(); } catch { /* OS-managed temporary cache */ }
  }
  return <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={()=>Alert.alert(
    'Export this attachment?', 'Twine will download a temporary copy. Apps you choose can keep their own copies.',
    [{text:'Cancel',style:'cancel'},{text:'Continue',onPress:()=>void download()}])}>
    <Text style={{color:'#bde6ff',paddingVertical:10}}>{busy?'Downloading…':'Save or share file'}</Text>
  </TouchableOpacity>;
}
