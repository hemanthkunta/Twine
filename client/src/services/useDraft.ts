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
import { useRef, useState } from 'react';

const hex = (data: Uint8Array) => Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
const bytes = (s: string) => Uint8Array.from(s.match(/../g)!, pair => parseInt(pair, 16));

export function useDraft(user: string, chat: string, text: string, restore: (value: string) => void) {
  const [key, setKey] = useState('');
  const [notice, report] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, toggle] = useState(false);
  const revision = useRef<string | null>(null);
  const lock = useRef(false);
  const current = useRef(text);
  current.current = text;
  function change(value: string) {
    revision.current = null;
    setKey(value.trim());
    report('');
  }
  async function run(action: 'Save' | 'Restore' | 'Remove') {
    if (lock.current) return;
    if (!/^[a-f0-9]{32}$/.test(key)) return report('Generate a key or enter the 32 characters from your other device.');
    if (action === 'Save' && (!text.trim() || text.length > 4000)) return report('Enter 1–4000 characters.');
    if (action === 'Restore' && text) return report('Empty the composer before restoring.');
    lock.current = true;
    setBusy(true);
    report('');
    try {
      const aad = encode(JSON.stringify(['twine-draft-v1', user, chat]));
      const secret = bytes(key);
      if (action === 'Restore') {
        const { envelope } = await request(chat);
        if (!envelope) { revision.current = null; return report('No saved draft.'); }
        if (!/^v1:(?:[a-f0-9]{2}){29,20000}$/.test(envelope)) throw Error();
        const plain = await decrypt(secret, bytes(envelope.slice(3,27)), aad, bytes(envelope.slice(27)));
        if (current.current) return report('The composer changed. Restore again when empty.');
        revision.current = envelope;
        restore(decode(plain));
        report('Restored. The saved copy stays until you remove it.');
      } else {
        let envelope = null;
        if (action === 'Save') {
          const iv = random(12);
          envelope = 'v1:' + hex(iv) + hex(await encrypt(secret, iv, aad, encode(text)));
        } else if (!revision.current) return report('Restore the saved draft before removing it.');
        await request(chat, { previous: revision.current, envelope });
        revision.current = envelope;
        report(envelope ? 'Saved. Keep your key before leaving this chat.' : 'Saved copy removed.');
      }
    } catch { report('Check the key and connection. If a draft already exists, restore its latest version first.'); }
    finally { setBusy(false); lock.current = false; }
  }
  return { open, toggle, key, change, busy, notice, run, generate: () => change(hex(random(16))) };
}
