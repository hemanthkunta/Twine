import {afterEach, expect, it, vi} from 'vitest';
import {preparePhoto, readQuality, saveQuality} from '../src/services/photoQuality';

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it('stores quality by account and preserves originals by default', () => {
    const store = new Map();
    vi.stubGlobal('localStorage', {getItem:store.get.bind(store), setItem:store.set.bind(store)});
    saveQuality('alice','Compact');
    expect(readQuality('alice')).toBe('Compact');
    expect(readQuality('bob')).toBe('High');
});

it('preserves high-quality originals and animated files', async () => {
    const jpg = new File(['x'],'a.jpg',{type:'image/jpeg'});
    const gif = new File(['x'],'a.gif',{type:'image/gif'});
    expect(await preparePhoto(jpg,'High')).toBe(jpg);
    expect(await preparePhoto(gif,'Compact')).toBe(gif);
});

it.each([['Compact',1280,0.5],['Balanced',2048,0.8]] as const)('scales %s JPEG locally and releases bitmap', async (mode,width,quality) => {
    const bitmap = {width:4000,height:2000,close:vi.fn()};
    vi.stubGlobal('createImageBitmap',async()=>bitmap);
    const drawImage = vi.fn();
    const toBlob = vi.fn((resolve:BlobCallback) => resolve(new Blob(['a'],{type:'image/jpeg'})));
    vi.spyOn(document,'createElement').mockReturnValue({getContext:()=>({drawImage}), toBlob} as unknown as HTMLCanvasElement);
    const result = await preparePhoto(new File(['large'],'a.jpg',{type:'image/jpeg'}),mode);
    expect(result.size).toBe(1);
    expect(drawImage).toHaveBeenCalledWith(bitmap,0,0,width,width/2);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function),'image/jpeg',quality);
    expect(bitmap.close).toHaveBeenCalledOnce();
});
