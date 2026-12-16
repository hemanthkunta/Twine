import { ApiService } from './api';
const request = (id: string, update?: {previous:string|null; envelope:string|null}) => ApiService.draft(id, update);
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const encode = (s: string) => new TextEncoder().encode(s);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);
async function crypt(mode: 'encrypt'|'decrypt', key: Uint8Array, iv: Uint8Array, aad: Uint8Array, data: Uint8Array) {
  const secret = await crypto.subtle.importKey('raw', new Uint8Array(key), 'AES-GCM', false, [mode]);
  return new Uint8Array(await crypto.subtle[mode]({name:'AES-GCM', iv:new Uint8Array(iv), additionalData:new Uint8Array(aad)}, secret, new Uint8Array(data)));
}
const encrypt = crypt.bind(null, 'encrypt');
const decrypt = crypt.bind(null, 'decrypt');
import { useEffect, useRef, useState } from 'react';

const hex = (data: Uint8Array) => Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
const bytes = (s: string) => Uint8Array.from(s.match(/../g)!, pair => parseInt(pair, 16));

// Domain separation prevents a draft envelope being accepted as a setting.
export const createSettingsKey = () => hex(random(16));
export async function sealQuality(user:string, key:string, value:number) {
  if (!user || !/^[a-f0-9]{32}$/.test(key) || ![0,1,2].includes(value)) throw Error('Invalid setting');
  const iv = random(12);
  const data = await encrypt(bytes(key), iv, encode(JSON.stringify(['twine-quality-v1',user])), Uint8Array.of(value));
  return 'p1:' + hex(iv) + hex(data);
}
export async function openQuality(user:string, key:string, value:string) {
  if (!user || !/^[a-f0-9]{32}$/.test(key) || !/^p1:[a-f0-9]{58}$/.test(value)) throw Error('Invalid setting');
  const plain = await decrypt(bytes(key), bytes(value.slice(3,27)),
    encode(JSON.stringify(['twine-quality-v1',user])), bytes(value.slice(27)));
  if (plain.length !== 1 || plain[0] > 2) throw Error('Unknown quality');
  return plain[0];
}

export function useDraft(user: string, chat: string, text: string, restore: (value: string) => void) {
  const [key, setKey] = useState('');
  const [notice, report] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, toggle] = useState(false);
  const revision = useRef<string | null>(null);
  const baseline = useRef('');
  const firstCheck = useRef(true);
  const generation = useRef(0);
  const [automatic, setAutomatic] = useState(false);
  useEffect(() => {
    revision.current = null;
    baseline.current = '';
    setAutomatic(false);
    setBusy(false);
    lock.current = false;
    report('');
    return () => { generation.current++; };
  }, [user, chat]);
  useEffect(() => { setKey(''); toggle(false); }, [user, chat]);
  const lock = useRef(false);
  const current = useRef(text);
  current.current = text;
  function change(value: string) {
    setAutomatic(false);
    baseline.current = '';
    revision.current = null;
    setKey(value.trim());
    report('');
  }
  function sync() {
    if (!automatic && !/^[a-f0-9]{32}$/.test(key)) return report('Generate or enter a valid key first.');
    setAutomatic(!automatic);
    firstCheck.current = true;
    report(automatic ? 'Sync off.' : 'Checking saved draft…');
  }
  useEffect(() => {
    if (!automatic || busy || !user || !chat) return;
    const delay = firstCheck.current || text !== baseline.current ? 1500 : 10000;
    const timer = setTimeout(() => { void run('Sync'); }, delay);
    return () => clearTimeout(timer);
  }, [automatic, busy, user, chat, text, key]);
  async function run(action: 'Save' | 'Restore' | 'Remove' | 'Sync') {
    if (lock.current || !user || !chat) return;
    const epoch = generation.current;
    const stale = () => epoch !== generation.current;
    const syncing = action === 'Sync';
    firstCheck.current = false;
    if (!syncing) setAutomatic(false);
    if (!/^[a-f0-9]{32}$/.test(key)) return report('Generate a key or enter the 32 characters from your other device.');
    if (action === 'Save' && (!text.trim() || text.length > 4000)) return report('Enter 1–4000 characters.');
    if (action === 'Restore' && text) return report('Empty the composer before restoring.');
    lock.current = true;
    setBusy(true);
    if (!syncing) report('');
    try {
      const aad = encode(JSON.stringify(['twine-draft-v1', user, chat]));
      const secret = bytes(key);
      if (syncing && text !== baseline.current) {
        if (text.length > 4000 || (text && !text.trim())) {
          setAutomatic(false);
          return report('Sync paused. Enter 1–4000 characters.');
        }
        action = text ? 'Save' : 'Remove';
      }
      if (action === 'Restore' || action === 'Sync') {
        const { envelope } = await request(chat);
        if (stale()) return;
        if (syncing && envelope === revision.current) {
          if (!envelope) {
            // Keep polling while the other device starts composing.
            report('Sync on. No saved draft.');
          }
          return;
        }
        if (syncing && !envelope) {
          setAutomatic(false);
          return report('Saved copy removed elsewhere. Sync paused. Your text is still here.');
        }
        if (!envelope) { revision.current = null; return report('No saved draft.'); }
        if (!/^v1:(?:[a-f0-9]{2}){29,20000}$/.test(envelope)) throw Error();
        const plain = await decrypt(secret, bytes(envelope.slice(3,27)), aad, bytes(envelope.slice(27)));
        if (stale()) return;
        if (current.current !== (syncing ? baseline.current : '')) {
          setAutomatic(false);
          return report('The composer changed. Sync paused. Restore again when empty.');
        }
        revision.current = envelope;
        baseline.current = decode(plain);
        restore(baseline.current);
        if (syncing) return report('Draft synced.');
        report('Restored. The saved copy stays until you remove it.');
      } else {
        let envelope = null;
        if (action === 'Save') {
          const iv = random(12);
          envelope = 'v1:' + hex(iv) + hex(await encrypt(secret, iv, aad, encode(text)));
        } else if (!revision.current) return report('Restore the saved draft before removing it.');
        if (stale()) return;
        await request(chat, { previous: revision.current, envelope });
        if (stale()) return;
        revision.current = envelope;
        baseline.current = envelope ? text : '';
        if (syncing) return report(envelope ? 'Draft synced.' : 'Saved copy removed.');
        report(envelope ? 'Saved. Keep your key before leaving this chat.' : 'Saved copy removed.');
      }
    } catch {
      if (stale()) return;
      setAutomatic(false);
      report('Sync paused. Check your key and connection. Copy local edits before clearing and restoring another version.');
    } finally {
      if (!stale()) { setBusy(false); lock.current = false; }
    }
  }
  return { open, toggle, key, change, busy, notice, run, sync, automatic, generate: () => change(hex(random(16))) };
}
