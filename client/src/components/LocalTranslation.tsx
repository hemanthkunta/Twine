import {useState} from 'react';
import {phraseTranslation} from '../services/phrasebook';

type Pair = {sourceLanguage:string; targetLanguage:string};
type LocalModel = {
    availability(pair:Pair): Promise<string>;
    create(pair:Pair): Promise<{translate(text:string):Promise<string>; destroy():void}>;
};
const unavailable = 'No offline translation available for this text and language pair.';

export async function translateOffline(text:string, pair:Pair) {
    const known = phraseTranslation(text, pair.targetLanguage);
    if (known) return known;
    const api = (window as Window & {Translator?:LocalModel}).Translator;
    if (!api || await api.availability(pair) !== 'available') return unavailable;
    const model = await api.create(pair);
    try { return await model.translate(text); }
    finally { model.destroy(); }
}

const languages = {en:'English', hi:'हिन्दी', te:'తెలుగు', es:'Español', fr:'Français', de:'Deutsch'};
export function LocalTranslation({text}:{text:string}) {
    const [sourceLanguage, source] = useState(/\p{Script=Telugu}/u.test(text) ? 'te' :
        /\p{Script=Devanagari}/u.test(text) ? 'hi' : 'en');
    const [targetLanguage, target] = useState(sourceLanguage === 'en' ? 'es' : 'en');
    const [result, show] = useState('');
    const [busy, wait] = useState(false);
    const options = Object.entries(languages).map(([code,label]) => <option key={code} value={code}>{label}</option>);
    return <div className="mt-2 flex flex-wrap items-center gap-1 text-xs" onClick={e=>e.stopPropagation()}>
        <select aria-label="Translate from" className="bg-slate-900 text-white" disabled={busy}
            value={sourceLanguage} onChange={e=>{source(e.target.value); show('');}}>{options}</select>
        →
        <select aria-label="Translate into" className="bg-slate-900 text-white" disabled={busy}
            value={targetLanguage} onChange={e=>{target(e.target.value); show('');}}>{options}</select>
        <button type="button" className="underline disabled:opacity-50" disabled={busy || sourceLanguage===targetLanguage}
            onClick={async ()=>{
                wait(true);
                try { show(await translateOffline(text,{sourceLanguage,targetLanguage})); }
                catch { show(unavailable); }
                finally { wait(false); }
            }}>{busy ? 'Translating…' : 'Translate on device'}</button>
        <div role="status" className="basis-full whitespace-pre-wrap">{result}</div>
    </div>;
}
