import { useEffect, useState } from 'react';
import { offlineStorage } from '../services/storage';
import { wsClient } from '../services/ws';

type Entry = {id:string; chat_id:string; request_id?:string; created_at:string; submitted?:boolean};

export function OutboxReview({owner}: {owner:string}) {
  const [rows, setRows] = useState<Entry[]>([]);
  const [notice, setNotice] = useState('');
  const [version, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    offlineStorage.getOutbox().then(items => {
      if (!active) return;
      setRows(items.filter(item => owner && item.owner === owner).map(
        ({id, chat_id, request_id, created_at, submitted}) => ({id,chat_id,request_id,created_at,submitted})));
    }).catch(() => { if (active) setNotice('Could not read this browser’s queue.'); });
    return () => { active = false; };
  }, [owner, version]);

  async function review(row:Entry) {
    try {
      if (!row.request_id) {
        if (!window.confirm('Discard this older queue entry from this browser? This cannot undo a delivery or recover an unsent message.')) return;
        const removed = await offlineStorage.updateOutbox(row.id,owner,row.request_id,'discard-legacy');
        setNotice(removed ? 'Removed from this browser’s queue.' : 'Entry changed. Review the list again.');
        refresh(n => n+1);
      } else if (row.submitted) {
        if (wsClient.sendOwner !== owner) return setNotice('Reconnect this account first.');
        wsClient.send('chat:send_status', {temp_id:row.id, chat_id:row.chat_id, request_id:row.request_id});
        setNotice('Status requested. Refresh the list after checking the conversation. An unconfirmed message may already have arrived.');
      }
    } catch { setNotice('Could not complete the queue action.'); }
  }

  return <section className="rounded-lg bg-black/20 p-3 text-sm text-white space-y-2">
    <div className="flex justify-between"><strong>Offline sends on this browser ({rows.length})</strong>
      <button className="text-sky-300" onClick={() => {setNotice(''); refresh(n => n+1);}}>Refresh queue</button>
    </div>
    <p className="text-xs text-slate-300">Only entries linked to this account appear. Older entries without a tracking reference cannot be checked or resent automatically.</p>
    {rows.map(row => <div key={row.id} className="border-t border-white/10 pt-2">
      <time>{new Date(row.created_at).toLocaleString()}</time>{' · '}
      {!row.request_id ? 'No tracking reference' : row.submitted ? 'Awaiting confirmation' : 'Queued'}
      {(!row.request_id || row.submitted) && <button className="block text-sky-300 py-1" onClick={() => void review(row)}>
        {row.request_id ? 'Check delivery' : 'Discard older entry'}
      </button>}
    </div>)}
    <p role="status">{notice}</p>
  </section>;
}
