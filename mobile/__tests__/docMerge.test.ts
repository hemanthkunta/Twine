import {expect,it} from '@jest/globals';
import {mergeEdits,mergeHeads,rebaseDraft} from '../src/services/docMerge';

const graph=new Map([
    ['a',{text:'red apple',parents:[]}],
    ['b',{text:'green apple',parents:['a']}],
    ['c',{text:'red pear',parents:['a']}],
    ['d',{text:'green pears',parents:['b','c']}],
    ['e',{text:'a green pear',parents:['b','c']}],
]);

it('converges regardless of arrival order and supports subsequent merged edits',()=>{
    expect(mergeHeads(graph,['c','b'])).toBe('green pear');
    expect(mergeHeads(graph,['b','c'])).toBe('green pear');
    expect(mergeHeads(graph,['e','d'])).toBe('a green pears');
    expect(mergeEdits('🍎 tea',['🍐 tea','🍎 coffee','🍐 tea'])).toBe('🍐 coffee');
});
it('rebases offline text without dropping remote changes',()=>{
    expect(rebaseDraft(graph,['b'],'green apple',['a'],'red pear')).toBe('green pear');
    expect(rebaseDraft(graph,['b'],'green apple',['a'],'blue apple')).toBeNull();
    expect(rebaseDraft(graph,['b'],'green apple',['missing'],'red pear')).toBeNull();
});
it('requires review for conflicts, absent ancestry and oversized results',()=>{
    expect(mergeEdits('abc',['axbc','aybc'])).toBeNull();
    expect(mergeEdits('abc',['','axc'])).toBeNull();
    expect(mergeEdits('a',['x'.repeat(999)+'a','ab'])).toBeNull();
    expect(mergeHeads(new Map([['b',graph.get('b')!],['c',graph.get('c')!]]),['b','c'])).toBeNull();
});
