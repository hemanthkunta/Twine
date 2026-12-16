import React, {useCallback,useState} from 'react';
import {Modal,ScrollView,Text,TextInput,TouchableOpacity,View,StyleSheet,KeyboardAvoidingView,Platform} from 'react-native';
import {useLiveDoc} from '../services/useLiveDoc';
import type {Message} from '../types';

const labels = {
  idle:'Ready', waiting:'Waiting to send…', sending:'Sending…',
  failed:'Could not send. Keep this chat open and retry.',
  conflict:'Concurrent edits. Combine the versions in the editor and share the result.',
  incomplete:'Missing or invalid revisions. Close this panel and load older messages.',
};

export default function LiveNote({chatId,messages,sendMessage}:{
  chatId:string; messages:Message[]; sendMessage:(id:string,text:string)=>Promise<boolean>;
}) {
  const [open,setOpen]=useState(false);
  const send=useCallback((body:string)=>sendMessage(chatId,body),[chatId,sendMessage]);
  const {text,edit,status,versions,resolve,flush}=useLiveDoc(chatId,messages,send);
  const close=()=>setOpen(false);
  const conflict=status==='conflict';
  return <>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel="Live note" style={s.action} onPress={()=>setOpen(true)}>
      <Text style={s.link}>Note{conflict || status==='failed'?' !':''}</Text>
    </TouchableOpacity>
    {open && <Modal visible onRequestClose={close} animationType="slide" presentationStyle="pageSheet">
      <KeyboardAvoidingView style={s.page} behavior={Platform.OS==='ios'?'padding':undefined}>
        <View style={s.row}>
          <Text style={s.title}>Live note</Text>
          <TouchableOpacity accessibilityRole="button" style={s.action} onPress={close}><Text style={s.link}>Close</Text></TouchableOpacity>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled">
          <Text style={s.body}>Edits automatically send as chat messages after a pause, even when hidden. Everyone in the chat can read them. Only loaded history is included. Send changes before leaving this chat.</Text>
          <Text accessibilityLiveRegion="polite" style={s.link}>{labels[status]}</Text>
          <TextInput multiline textAlignVertical="top" maxLength={1000} accessibilityLabel="Shared note"
            editable={status!=='incomplete' && status!=='sending'} style={s.editor} value={text} onChangeText={edit}/>
          <Text style={s.body}>{text.length}/1000</Text>
          {conflict && versions.map((version,i)=><View key={i} style={s.version}>
            <Text style={s.link}>Version {i+1}</Text>
            <Text selectable style={s.body}>{version || '(empty)'}</Text>
          </View>)}
          {(conflict || status==='failed' || status==='waiting') &&
            <TouchableOpacity accessibilityRole="button" style={s.action} onPress={()=>conflict?resolve(text):flush()}>
              <Text style={s.link}>{conflict?'Share merged version':status==='failed'?'Retry':'Send now'}</Text>
            </TouchableOpacity>}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>}
  </>;
}

const s=StyleSheet.create({
  page:{flex:1,backgroundColor:'#101c29',padding:18,paddingTop:38},
  row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
  action:{minHeight:44,paddingHorizontal:10,justifyContent:'center'},
  title:{fontSize:21,fontWeight:'600',color:'white'},
  link:{fontSize:15,color:'#80cfff'},
  body:{color:'#c1d4e4',lineHeight:21,marginVertical:10},
  editor:{backgroundColor:'#21354a',color:'white',minHeight:170,maxHeight:320,borderRadius:10,padding:12,fontSize:16,marginTop:12},
  version:{borderTopWidth:1,borderColor:'#405164',paddingTop:10},
});
