import {expect,it} from 'vitest';
import {locationPin} from '../src/services/locationPin';

it('formats coordinates without adding an external map request',()=>{
    expect(locationPin(-12.345678,0)).toBe('📍 -12.34568, 0.00000');
    expect(()=>locationPin(91,20)).toThrow();
    expect(()=>locationPin(12,Infinity)).toThrow();
});
