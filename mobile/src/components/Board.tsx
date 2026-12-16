import React,{useState} from 'react';
import {Text,TouchableOpacity,View} from 'react-native';
import {useBoard,type BoardProps} from '../services/useBoard';
import {sketchPreview} from './SketchPreview';

export function Board(props:BoardProps) {
  const board=useBoard(props);
  const [open,toggle]=useState(false);
  const label={color:'white',padding:8};
  return <View>
    <TouchableOpacity accessibilityRole="button" onPress={()=>toggle(!open)}>
      <Text style={label}>Shared whiteboard {open?'−':'+'}</Text>
    </TouchableOpacity>
    {open && <>
      <Text style={label}>Each stroke sends a chat message on release. Only recent loaded strokes appear.</Text>
      <View style={{width:180,height:100,backgroundColor:'white'}} accessibilityLabel="Shared drawing surface"
        onStartShouldSetResponder={()=>!board.busy&&!board.failed}
        onResponderTerminationRequest={()=>false}
        onResponderGrant={e=>board.draw(e.nativeEvent.locationX*2,e.nativeEvent.locationY*2,true)}
        onResponderMove={e=>board.draw(e.nativeEvent.locationX*2,e.nativeEvent.locationY*2)}
        onResponderRelease={()=>void board.publish()} onResponderTerminate={board.reset}>
        <View pointerEvents="none">{sketchPreview(board.preview)}</View>
        <View pointerEvents="none" style={{position:'absolute',left:0,top:0}}>{sketchPreview(board.overlay,true)}</View>
      </View>
      <View style={{flexDirection:'row',flexWrap:'wrap'}}>
        {['Ink','Green','Red','Purple'].map((name,i)=><TouchableOpacity key={name} accessibilityRole="button"
          accessibilityState={{selected:i===board.color}} onPress={()=>board.choose(i)}>
          <Text style={[label,i===board.color && {textDecorationLine:'underline'}]}>{name}</Text>
        </TouchableOpacity>)}
      </View>
      {board.busy?<Text style={label}>Sending…</Text>:board.failed && <View style={{flexDirection:'row'}}>
        <Text style={label}>Stroke failed</Text>
        <TouchableOpacity onPress={board.publish}><Text style={label}>Retry</Text></TouchableOpacity>
        <TouchableOpacity onPress={board.reset}><Text style={label}>Discard</Text></TouchableOpacity>
      </View>}
    </>}
  </View>;
}
