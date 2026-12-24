import React, { useState, useEffect } from 'react';
import { Network, X, Globe2, AlertTriangle, Link2 } from 'lucide-react';
import { ApiService } from '../services/api';

interface FederationBridgeModalProps {
  onClose: () => void;
}

interface FederationStatus {
  enabled: boolean;
  homeserver: string | null;
  roomAlias: string | null;
  xmppBridge: string | null;
  federationConnected: boolean;
  syncedEventsCount: number;
  lastSyncTime: string | null;
  supportedProtocols: string[];
  note?: string;
  recent?: {time:number;outcome:string}[];
}

/**
 * The state of the Matrix/XMPP bridge, as the server reports it.
 *
 * The local announcement form is visible only to the configured operator.
 */
export const FederationBridgeModal: React.FC<FederationBridgeModalProps> = ({ onClose }) => {
  const [status, setStatus] = useState<FederationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [body,setBody]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const request=React.useRef<{body:string;id:string} | null>(null);

  async function publish() {
    const room=status?.roomAlias;
    if (!room || !body.trim() || busy || !window.confirm('Publish this text to '+room+' as the Matrix bridge account?')) return;
    setBusy(true);
    try {
      if(request.current?.body!==body) request.current={body,id:crypto.randomUUID()};
      await ApiService.publishAnnouncement(body,request.current.id,room);
      request.current=null;
      setBody('');
      setNotice('Published to Matrix.');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Delivery unconfirmed. Check the room before editing.');
    } finally {
      setBusy(false);
      void ApiService.getFederationStatus().then(setStatus).catch(()=>{});
    }
  }

  useEffect(() => {
    ApiService.getFederationStatus()
      .then((data) => setStatus(data))
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'The federation status could not be loaded.')
      )
      .finally(() => setLoading(false));
  }, []);

  const connected = Boolean(status?.enabled && status?.federationConnected);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-md glass-modal rounded-3xl max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain shadow-2xl border border-[rgba(255,255,255,0.12)]">
        {/* Header */}
        <div className="p-4 px-6 bg-[#17212b] border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-400">
              <Network className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Matrix & XMPP Federation</h3>
              <p className="text-[11px] text-[#7f91a4]">Decentralized Interop Gateway</p>
            </div>
          </div>

          <button type="button" aria-label="Close"
            onClick={onClose}
            className="min-w-9 min-h-9 grid place-items-center shrink-0 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          {loading ? (
            <div className="py-6 text-center text-xs text-[#7f91a4]">Loading the bridge status…</div>
          ) : error ? (
            <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-[11px] text-red-200">
              {error}
            </div>
          ) : (
            <>
              <div className="p-3.5 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2 text-xs font-bold text-white">
                    <Globe2 className="w-4 h-4 text-cyan-400" />
                    <span>Federation Status</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-mono font-bold ${
                      connected
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                        : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                    }`}
                  >
                    {connected ? 'CONNECTED' : status?.enabled ? 'UNAVAILABLE' : 'NOT CONFIGURED'}
                  </span>
                </div>

                <p className="text-[11px] text-[#7f91a4] leading-relaxed">
                  {status?.note ??
                    'The server reports the state of the bridge. No gateway is configured, so nothing is bridged.'}
                </p>
              </div>

              <div className="space-y-2">
                <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.04)] space-y-1">
                  <div className="text-[10px] text-[#7f91a4] uppercase font-bold tracking-wider">
                    Matrix Homeserver
                  </div>
                  <div className="text-xs font-mono font-semibold text-white truncate">
                    {status?.homeserver ?? 'Not configured'}
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.04)] space-y-1">
                  <div className="text-[10px] text-[#7f91a4] uppercase font-bold tracking-wider">
                    Federated Room Alias
                  </div>
                  <div className="text-xs font-mono font-semibold text-cyan-300 truncate">
                    {status?.roomAlias ?? 'Not configured'}
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.04)] flex items-center justify-between text-xs">
                  <span className="text-[#7f91a4]">Events relayed to a federated network</span>
                  <span className="font-mono font-bold text-white">
                    {status?.syncedEventsCount ?? 0} events
                  </span>
                </div>

                {status?.supportedProtocols?.length ? (
                  <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.04)] space-y-1">
                    <div className="text-[10px] text-[#7f91a4] uppercase font-bold tracking-wider">
                      Protocols this bridge is planned for
                    </div>
                    <div className="text-[11px] text-[#7f91a4] font-mono">
                      {status.supportedProtocols.join(' · ')}
                    </div>
                  </div>
                ) : null}
              </div>

              {status?.enabled && status.recent && <section className="space-y-2 text-sm text-white">
                <label>Matrix announcement
                  <textarea className="block w-full p-3 rounded-lg bg-slate-900" rows={4}
                    placeholder="Write a public announcement" value={body} maxLength={2000}
                    disabled={busy} onChange={event=>setBody(event.target.value)}/>
                </label>
                <button type="button" disabled={busy || !connected || !body.trim()} onClick={publish}
                  className="bg-blue-700 px-4 py-2 rounded-xl disabled:opacity-50">{busy?'Publishing…':'Publish to Matrix'}</button>
                <p role="status">{notice}</p>
                <details><summary>Recent attempts · last 24 hours on this gateway</summary>
                  {status.recent.map((e,i)=><p key={i}>{new Date(e.time).toLocaleString()} · {e.outcome}</p>)}
                </details>
              </section>}
              {!status?.enabled && (
                <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-start space-x-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                  <span>
                    No message leaves Twine through this bridge. Set up a Matrix homeserver or an
                    XMPP gateway on the server before any channel can federate.
                  </span>
                </div>
              )}

              <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] text-[11px] text-[#7f91a4] flex items-start space-x-2">
                <Link2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>
                  Every number on this screen comes from the server&apos;s status route; none of
                  them is a placeholder.
                </span>
              </div>
            </>
          )}

          <button
            onClick={onClose}
            className="w-full py-2.5 bg-gradient-to-r from-cyan-600 to-blue-600 hover:opacity-95 text-white font-bold text-xs rounded-xl shadow-lg shadow-cyan-600/25 transition-all"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
