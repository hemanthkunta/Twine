import {expect,it} from 'vitest';
import {formatDateHeader,messageDate} from '../src/services/messageTime';

it('keeps a new bubble on the same local day after SQLite confirmation',()=>{
    const now = new Date(2026,11,17,0,9);
    const confirmed = now.toISOString().slice(0,19).replace('T',' ');
    expect(messageDate(confirmed).getTime()).toBe(now.getTime());
    expect(formatDateHeader(confirmed,now)).toBe('Today');
    expect(formatDateHeader(now.toISOString(),now)).toBe('Today');
    expect(formatDateHeader(new Date(2026,11,16,23,59).toISOString(),now)).toBe('Yesterday');
});

it('preserves fractional SQLite seconds and explicit offsets',()=>{
    expect(messageDate('2026-12-16 20:39:00.123').toISOString()).toBe('2026-12-16T20:39:00.123Z');
    expect(messageDate('2026-12-17T02:09:00+05:30').getTime()).toBe(messageDate('2026-12-16 20:39:00').getTime());
    expect(formatDateHeader('unknown')).toBe('Unknown date');
});
