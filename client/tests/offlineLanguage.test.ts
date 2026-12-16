import {afterEach,expect,it,vi} from 'vitest';
import {translateOffline} from '../src/components/LocalTranslation';
import {contextMatches} from '../src/services/topicMatches';

afterEach(()=>vi.unstubAllGlobals());
const pair = {sourceLanguage:'en',targetLanguage:'te'};
it('uses the phrasebook without downloading models or sending private text',async()=>{
    const create = vi.fn(), fetch = vi.fn();
    vi.stubGlobal('Translator',{availability:async()=>'downloadable',create});
    vi.stubGlobal('fetch',fetch);
    expect(await translateOffline('Hello!',pair)).toBe('నమస్కారం');
    expect(await translateOffline('Private text',pair)).toContain('No offline');
    expect(create).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
});
it('uses an installed translator and releases it after failure',async()=>{
    const destroy = vi.fn();
    const translate = vi.fn().mockResolvedValueOnce('result').mockRejectedValueOnce(Error('oops'));
    vi.stubGlobal('Translator',{availability:async()=>'available',create:async()=>({translate,destroy})});
    expect(await translateOffline('Private text',pair)).toBe('result');
    await expect(translateOffline('Private text',pair)).rejects.toThrow('oops');
    expect(destroy).toHaveBeenCalledTimes(2);
});
it('learns context from repeated matches only within the provided chat',()=>{
    const rows = ['Orion club cricket','Orion cricket club','cricket club tonight','club only','unrelated']
      .map(content_text=>({content_text}));
    expect(contextMatches(rows,'Orion')).toEqual(rows.slice(0,3));
    expect(contextMatches(rows.slice(1),'Orion')).toEqual([rows[1]]);
});
