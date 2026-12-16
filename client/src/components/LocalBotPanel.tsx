import React, {useEffect, useState} from 'react';
import {ApiService} from '../services/api';

export function LocalBotPanel() {
  const [expires, setExpires] = useState(0);
  const [command, setCommand] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(true);
  async function run(method:'GET'|'PUT'|'DELETE'|'POST') {
    setBusy(true);
    setStatus('');
    try {
      const reply = await ApiService.localBot(method, method === 'POST' ? command : undefined);
      if (method === 'POST') {
        setStatus('Command accepted.');
        setCommand('');
      } else setExpires(reply?.expires ?? 0);
    } catch {
      setStatus(method === 'POST' ? 'Delivery unconfirmed. Check the receiver before resending.'
        : 'Consent change or lookup failed. Check the local gateway.');
    } finally { setBusy(false); }
  }
  useEffect(() => { void run('GET'); }, []);
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(() => setExpires(0), Math.max(0,expires-Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);
  return <fieldset disabled={busy} className="mt-4 space-y-2 text-sm">
    <legend className="font-semibold">Local bot preview</legend>
    <p>The gateway’s local bot receives only commands you submit here and an event ID. Revoking access stops future deliveries.</p>
    {expires > Date.now() ? <>
      <button type="button" className="text-red-400" onClick={() => run('DELETE')}>Revoke access</button>
      <input className="block w-full rounded bg-slate-800 p-2 text-white" aria-label="Bot command"
        value={command} maxLength={512} onChange={event => setCommand(event.target.value)} />
      <button type="button" className="text-blue-400 disabled:opacity-50"
        disabled={!command.trim()} onClick={() => run('POST')}>Send command</button>
    </> : <button type="button" className="text-blue-400" onClick={() => run('PUT')}>Allow commands for one hour</button>}
    <p role="status">{status}</p>
  </fieldset>;
}
