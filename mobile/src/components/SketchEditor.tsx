import React, {useRef,useState} from 'react';
import {Modal,Text,TouchableOpacity,View,type GestureResponderEvent} from 'react-native';
import {sketchPreview} from './SketchPreview';

const prefix = '[Twine sketch v1] ';
export function SketchEditor({base,send,close}:{
  base?:string; send:(body:string)=>boolean|Promise<boolean>; close:()=>void;
}) {
  const [body,setBody] = useState(()=>base && sketchPreview(base) ? base : prefix);
  const current = useRef(body);
  const [color,choose] = useState(0);
  const [busy,setBusy] = useState(false);
  const [status,report] = useState('');
  const drawing = useRef(false);
  function update(value:string) {
    current.current=value;
    setBody(value);
    report('');
  }
  function draw(event:GestureResponderEvent,start:boolean) {
    if (busy || (!start && !drawing.current)) return;
    const {locationX,locationY} = event.nativeEvent;
    const x=Math.max(0,Math.min(360,Math.round(locationX*2)));
    const y=Math.max(0,Math.min(200,Math.round(locationY*2)));
    const point=x+','+y;
    const old=current.current;
    if (!start && (old.endsWith(' '+point)||old.endsWith(':'+point))) return;
    const next=old+(start ? (old===prefix?'':';')+color+':' : ' ')+point;
    if (next.length>3800 || next.slice(prefix.length).split(';').reduce(
      (total,line)=>total+Math.max(1,line.split(' ').length-1),0)>384) {
      drawing.current=false;
      report('Sketch full. Undo or send this version.');
      return;
    }
    drawing.current=true;
    update(next);
  }
  function cancel() { if (!busy) close(); }
  return <Modal visible transparent onRequestClose={cancel}>
    <View style={{flex:1,justifyContent:'center',alignItems:'center',backgroundColor:'#101928ef'}}>
      <Text style={{color:'white',padding:12}}>Draw a sketch · Send a separate copy</Text>
      <View testID="sketch-pad" style={{width:180,height:100,backgroundColor:'white'}}
        onStartShouldSetResponder={()=>!busy} onResponderGrant={e=>draw(e,true)}
        onResponderMove={e=>draw(e,false)} onResponderRelease={()=>{drawing.current=false;}}
        onResponderTerminate={()=>{drawing.current=false;}}>
        <View pointerEvents="none">{sketchPreview(body)}</View>
      </View>
      <View style={{flexDirection:'row'}}>
        {['Ink','Green','Red','Purple'].map((name,index)=>
          <TouchableOpacity key={name} accessibilityRole="button" accessibilityState={{selected:index===color}}
            disabled={busy} onPress={()=>choose(index)}>
            <Text style={{color:index===color?'#83daff':'white',padding:12}}>{name}</Text>
          </TouchableOpacity>)}
      </View>
      <View style={{flexDirection:'row'}}>
        <TouchableOpacity disabled={busy||body===prefix} onPress={()=>update(body.includes(';')?body.slice(0,body.lastIndexOf(';')):prefix)}>
          <Text style={{padding:12,color:'white'}}>Undo</Text>
        </TouchableOpacity>
        <TouchableOpacity disabled={busy} onPress={cancel}><Text style={{padding:12,color:'white'}}>Cancel</Text></TouchableOpacity>
        <TouchableOpacity disabled={busy||body===prefix||body===base} onPress={async()=>{
          setBusy(true);
          try { if(await send(body)) { close(); return; } }
          catch { /* retain the drawing for retry */ }
          finally { setBusy(false); }
          report('Send failed. Try again.');
        }}><Text style={{padding:12,color:'#83daff'}}>Send sketch</Text></TouchableOpacity>
      </View>
      <Text style={{color:'white'}}>{status}</Text>
    </View>
  </Modal>;
}
