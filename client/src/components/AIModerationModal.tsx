import React, { useState } from 'react';
import { Bot, Shield, ShieldAlert, ShieldCheck, X, AlertTriangle, Loader2 } from 'lucide-react';
import { ApiService } from '../services/api';

interface AIModerationModalProps {
  chatTitle: string;
  onClose: () => void;
}

type Sensitivity = 'LOW' | 'MEDIUM' | 'STRICT';

interface ModerationResult {
  flagged: boolean;
  reason?: string;
  action: 'ALLOW' | 'WARN' | 'DELETE';
  category?: 'SPAM' | 'TOXICITY' | 'PHISHING' | 'CLEAN';
}

/**
 * The server's content classifier, run on demand.
 *
 * The backend exposes one thing here: `POST /ai/moderate`, a keyword matcher
 * that classifies a text the caller submits. There is no bot in the chat, no
 * automatic deletion, no automatic warning and no audit log — so this dialog
 * asks for a text, sends it, and shows what the classifier answered. Nothing
 * else is claimed.
 */
export const AIModerationModal: React.FC<AIModerationModalProps> = ({ chatTitle, onClose }) => {
  const [sensitivity, setSensitivity] = useState<Sensitivity>('MEDIUM');
  const [text, setText] = useState('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<ModerationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCheck = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;

    setChecking(true);
    setError(null);
    setResult(null);
    try {
      const response = await ApiService.moderateContent(trimmed, sensitivity);
      setResult(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The classifier could not be reached.');
    } finally {
      setChecking(false);
    }
  };

  const actionBadge = (action: ModerationResult['action']) => {
    if (action === 'DELETE') {
      return 'bg-red-500/20 text-red-300 border-red-500/30';
    }
    if (action === 'WARN') {
      return 'bg-amber-500/20 text-amber-300 border-amber-500/30';
    }
    return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-lg glass-modal rounded-3xl max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain shadow-2xl border border-[rgba(255,255,255,0.12)]">
        {/* Header */}
        <div className="p-4 px-6 bg-[#17212b] border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-purple-500/15 border border-purple-500/30 text-purple-400">
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Content Moderation Check</h3>
              <p className="text-[11px] text-[#7f91a4]">{chatTitle}</p>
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
          {/* What this is, and what it is not */}
          <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-start space-x-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-amber-300">On-demand check only</div>
              <div className="text-amber-200/80 mt-0.5">
                Nothing here runs automatically. The server does not delete messages, does not
                post warnings in the chat and keeps no log of what was checked — this dialog
                sends the text you paste to the classifier and shows its answer.
              </div>
            </div>
          </div>

          {/* Sensitivity Selector */}
          <div>
            <label className="block text-xs font-bold text-[#7f91a4] uppercase tracking-wider mb-2">
              Sensitivity
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'LOW', label: 'Low', desc: 'Phishing only' },
                { id: 'MEDIUM', label: 'Medium', desc: 'Phishing + toxic language' },
                { id: 'STRICT', label: 'Strict', desc: 'Every link, strict tone' },
              ].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSensitivity(s.id as Sensitivity)}
                  className={`p-3 rounded-2xl border text-center transition-all ${
                    sensitivity === s.id
                      ? 'border-purple-500 bg-purple-500/15 shadow-md'
                      : 'border-[rgba(255,255,255,0.06)] bg-[#0f1822] hover:bg-[#17212b]'
                  }`}
                >
                  <div className="text-xs font-bold text-white mb-0.5">{s.label}</div>
                  <div className="text-[10px] text-[#7f91a4]">{s.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* The text to classify */}
          <div>
            <label className="block text-xs font-bold text-[#7f91a4] uppercase tracking-wider mb-2">
              Message to check
            </label>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              placeholder="Paste the message you want the classifier to look at"
              className="w-full px-3 py-2 bg-[#0f1822] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-xs placeholder-[#55677a] focus:border-purple-500/50 outline-none resize-y"
            />
          </div>

          <button
            onClick={handleCheck}
            disabled={checking || !text.trim()}
            className="w-full py-2.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:opacity-95 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-lg shadow-purple-600/25 transition-all flex items-center justify-center space-x-2"
          >
            {checking ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Checking…</span>
              </>
            ) : (
              <>
                <Shield className="w-4 h-4" />
                <span>Run the check</span>
              </>
            )}
          </button>

          {/* The classifier's answer */}
          {result && (
            <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2 text-xs font-bold text-white">
                  {result.action === 'ALLOW' ? (
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-amber-400" />
                  )}
                  <span>Classifier result</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded border font-mono text-[10px] font-bold ${actionBadge(
                    result.action
                  )}`}
                >
                  {result.action}
                  {result.category ? ` · ${result.category}` : ''}
                </span>
              </div>
              {result.reason ? (
                <p className="text-[11px] text-[#7f91a4] leading-relaxed">{result.reason}</p>
              ) : (
                <p className="text-[11px] text-[#7f91a4] leading-relaxed">
                  The classifier found no pattern to flag.
                </p>
              )}
              <p className="text-[10px] text-[#55677a]">
                This is what the server would answer. It does not act on the message.
              </p>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-[11px] text-red-200">
              {error}
            </div>
          )}

          <button
            onClick={onClose}
            className="w-full py-2.5 bg-[#1e2a38] hover:bg-[#28384b] text-white font-semibold text-xs rounded-xl border border-[rgba(255,255,255,0.08)]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
