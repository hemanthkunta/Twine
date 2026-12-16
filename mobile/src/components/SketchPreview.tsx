import React from 'react';
import {View} from 'react-native';

const prefix = '[Twine sketch v1] ';
const colors = ['#15324a','#057964','#b52e47','#6445c7'];

// Match the browser's 360 × 200 canvas at half scale. Limit native views
// per bubble even for highly compressed sketches with many tiny marks.
export function sketchPreview(text?: string | null, transparent=false) {
  if (!text?.startsWith(prefix) || text.length > 3800) return null;
  const segments: React.ReactElement[] = [];
  for (const stroke of text.slice(prefix.length).split(';')) {
    if (!/^[0-3]:\d{1,3},\d{1,3}( \d{1,3},\d{1,3})*$/.test(stroke)) return null;
    const points = stroke.slice(2).split(' ');
    let x = 0, y = 0;
    for (const [index,point] of points.entries()) {
      const [a,b] = point.split(',').map(Number);
      if (a > 360 || b > 200) return null;
      if (!index) {
        x = a; y = b;
        if (points.length > 1) continue;
      }
      if (segments.length >= 384) return null;
      const width = Math.hypot(a-x,b-y)/2 + 1.5;
      segments.push(<View key={segments.length} style={{
        position:'absolute', backgroundColor:colors[Number(stroke[0])],
        left:(x+a)/4-width/2, top:(y+b)/4-0.75, width, height:1.5, borderRadius:0.75,
        transform:[{rotate:Math.atan2(b-y,a-x)+'rad'}],
      }}/>);
      x = a; y = b;
    }
  }
  return <View accessible accessibilityRole="image" accessibilityLabel="Shared sketch"
    style={{width:180,height:100,overflow:'hidden',backgroundColor:transparent?'transparent':'#fff',borderRadius:6}}>
    {segments}
  </View>;
}
