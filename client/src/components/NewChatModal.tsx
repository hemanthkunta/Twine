import React, { useState, useEffect } from 'react';
import { Search, X, MessageSquarePlus, User as UserIcon } from 'lucide-react';
import { UserSummary } from '../types/index';
import { ApiService } from '../services/api';
import { UserAvatar } from './UserAvatar';

interface NewChatModalProps {
  onClose: () => void;
  onSelectUser: (userId: string) => void;
}

export const NewChatModal: React.FC<NewChatModalProps> = ({ onClose, onSelectUser }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [invite, setInvite] = useState('');
  const [joining, setJoining] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    let active = true;
    const timer = setTimeout(() => {
      ApiService.searchUsers(query)
        .then((res) => { if (active) setResults(res.users); })
        .catch(() => { if (active) setFailed(true); })
        .finally(() => { if (active) setLoading(false); });
    }, 200);

    return () => { active = false; clearTimeout(timer); };
  }, [query, attempt]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="w-full max-w-md glass-modal rounded-2xl max-h-[92dvh] overflow-y-auto shadow-2xl border border-[rgba(255,255,255,0.1)] pointer-events-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[rgba(255,255,255,0.06)] bg-[#17212b]">
          <div className="flex items-center space-x-2.5">
            <MessageSquarePlus className="w-5 h-5 text-[#3fc5f0]" />
            <h3 className="text-base font-semibold text-white">Start New Conversation</h3>
          </div>
          <button
            aria-label="Close new chat"
            onClick={onClose}
            className="p-2.5 rounded-lg text-[#aabed1] hover:text-white hover:bg-[#242f3d] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <details className="px-4 py-3 text-sm text-[#80dfff]">
          <summary className="cursor-pointer">Join by invitation</summary>
          <form className="mt-3 space-y-2" onSubmit={async event => {
            event.preventDefault();
            if (joining) return;
            const prefix = window.location.origin + '/#join=';
            const value = invite.trim();
            const code = value.startsWith(prefix) ? value.slice(prefix.length) : value;
            if (!/^[\w-]{43}$/.test(code)) {
              setNotice('Enter a valid invitation for this server.');
              return;
            }
            setJoining(true);
            setNotice('');
            try {
              await ApiService.requestMembership(code);
              setInvite('');
              setNotice('Request sent. An administrator must approve it.');
            } catch {
              setNotice('Could not request access. Check your connection or ask for a fresh invite.');
            } finally { setJoining(false); }
          }}>
            <input aria-label="Invitation link or code" placeholder="Invitation link or code"
              className="w-full rounded-lg bg-[#242f3d] p-3 text-white" autoComplete="off" spellCheck={false}
              disabled={joining} value={invite} onChange={e => setInvite(e.target.value)} />
            <button disabled={joining} className="rounded-lg bg-[#24689d] px-4 py-2 text-white">
              {joining ? 'Requesting…' : 'Request to join'}
            </button>
            <p role="status" className="text-white">{notice}</p>
          </form>
        </details>

        {/* Search bar */}
        <div className="p-4 bg-[#17212b] border-b border-[rgba(255,255,255,0.06)]">
          <div className="relative">
            <Search className="w-4 h-4 text-[#7f91a4] absolute left-3.5 top-3" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search people" placeholder="Search by name, @username or phone..."
              className="w-full pl-10 pr-4 py-2 bg-[#0f1822] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-sm focus:border-[#2f88ff] focus:outline-none"
            />
          </div>
        </div>

        {/* User list */}
        <div className="max-h-80 overflow-y-auto p-2 divide-y divide-[rgba(255,255,255,0.03)]">
          {loading ? (
            <div role="status" className="py-8 text-center text-xs text-[#adc2d5]">Searching users...</div>
          ) : failed ? (
            <div role="alert" className="py-6 text-center text-sm text-red-300">
              Could not search for people.
              <button type="button" className="p-3 text-sky-300 underline"
                onClick={() => setAttempt(value => value + 1)}>Retry search</button>
            </div>
          ) : results.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#7f91a4]">
              No matching users found. Try searching another name or @username.
            </div>
          ) : (
            results.map((user) => (
              <button
                key={user.id}
                onClick={() => {
                  onSelectUser(user.id);
                  onClose();
                }}
                className="w-full flex items-center justify-between p-3 rounded-xl hover:bg-[#242f3d] transition-all text-left group"
              >
                <div className="flex min-w-0 [overflow-wrap:anywhere] mr-2 items-center space-x-3">
                  <UserAvatar name={user.display_name} avatarUrl={user.avatar_url} size="md" isOnline={user.is_online} />
                  <div>
                    <div className="text-sm font-semibold text-white group-hover:text-[#3fc5f0] transition-colors">
                      {user.display_name}
                    </div>
                    <div className="text-xs text-[#7f91a4]">@{user.username}</div>
                  </div>
                </div>
                <span className="text-xs font-medium text-[#2f88ff] group-hover:underline">
                  Message
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
