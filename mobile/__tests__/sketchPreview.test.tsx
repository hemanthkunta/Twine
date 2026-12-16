import {expect,it} from '@jest/globals';
import {sketchPreview} from '../src/components/SketchPreview';

const prefix = '[Twine sketch v1] ';
it('renders a web line and a separate dot with browser colors',()=>{
  const drawing = sketchPreview(prefix+'0:0,0 360,200;2:30,40');
  const marks = drawing!.props.children;
  expect(marks).toHaveLength(2);
  expect(marks[0].props.style.backgroundColor).toBe('#15324a');
  expect(marks[1].props.style).toMatchObject({width:1.5,backgroundColor:'#b52e47'});
});
it('uses the original message for malformed or excessive drawings',()=>{
  for (const body of ['','1:361,0','4:0,0','1:0,201','2:0,0;bad','1:0,0'+' 1,2'.repeat(385)]) {
    expect(sketchPreview(prefix+body)).toBeNull();
  }
  expect(sketchPreview('hello')).toBeNull();
});
