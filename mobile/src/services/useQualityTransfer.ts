import {useEffect, useRef, useState} from 'react';
import type {Quality} from './photoQuality';
import {createSettingsKey, sealQuality, openQuality} from './useDraft';
import api from './api';
const request = (update?:{previous:string|null; envelope:string|null}) =>
  api.call<{envelope:string|null}>(update?'PUT':'GET','/me/encrypted-preferences',update);
const levels: Quality[] = ['Compact','Balanced','High'];
export type TransferProps = {user:string; quality:Quality; apply:(value:Quality)=>void|Promise<void>};
export function useQualityTransfer({user,quality,apply}:TransferProps) {
  const [key,setKey] = useState('');
  const [notice,report] = useState('');
  const [remote,preview] = useState<Quality>();
  const [busy,setBusy] = useState(false);
  const previous = useRef<string|null>(null);
  const epoch = useRef(0);
  const locked = useRef(false);
  function change(value:string) {
    epoch.current++;
    previous.current = null;
    preview(undefined);
    report('');
    setKey(value.trim().toLowerCase());
  }
  useEffect(()=>{
    change('');
    setBusy(false);
    locked.current = false;
    return ()=>{epoch.current++;};
  },[user]);
  async function run(action:'Check'|'Save'|'Remove'|'Apply') {
    if (locked.current) return;
    if (!/^[a-f0-9]{32}$/.test(key)) return report('Generate a private key or enter the 32 characters from your other device.');
    const start = epoch.current;
    const stale = () => epoch.current !== start;
    locked.current = true;
    setBusy(true);
    try {
      if (action === 'Check') {
        const {envelope} = await request();
        const value = envelope ? levels[await openQuality(user,key,envelope)] : undefined;
        if (stale()) return;
        previous.current = envelope;
        preview(value);
        report(value ? 'Saved quality is '+value+'. Apply to this device or save your own selection.' : 'No saved copy.');
      } else if (action === 'Apply') {
        if (!remote) return;
        await apply(remote);
        if (!stale()) report('Applied '+remote+' on this device.');
      } else {
        if (action === 'Remove' && !previous.current) return;
        const envelope = action === 'Save' ? await sealQuality(user,key,levels.indexOf(quality)) : null;
        if (stale()) return;
        await request({previous:previous.current,envelope});
        if (stale()) return;
        previous.current = envelope;
        preview(envelope ? quality : undefined);
        report(envelope ? 'Saved '+quality+'. Keep your key before leaving settings.' : 'Removed the encrypted copy. Device settings are unchanged.');
      }
    } catch {
      if (!stale()) {
        previous.current = null;
        preview(undefined);
        report('Could not sync. Check the key, connection and latest saved copy before trying again.');
      }
    } finally {
      if (!stale()) { locked.current = false; setBusy(false); }
    }
  }
  return {key,change,generate:()=>change(createSettingsKey()),notice,busy,remote,run};
}
