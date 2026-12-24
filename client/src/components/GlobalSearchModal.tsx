import React, { useState, useEffect } from 'react';
import {messageDate} from '../services/messageTime';
import { Search, X, MessageSquare, Sparkles, Zap, BrainCircuit, Check } from 'lucide-react';
import { Message } from '../types/index';
import { ApiService } from '../services/api';
import { localHistory, downloadHistory } from '../services/localHistory';
import { datedMatches } from '../services/topicMatches';

interface GlobalSearchModalProps {
    onClose: () => void;
    onSelectResult: (chatId: string, message: Message) => void;
    /** When set, search is scoped to this chat (opened from a chat header). */
    scopeChatId?: string | null;
    loadedMessages?: Message[];
    loadOlder?: () => Promise<void>;
    loadingOlder?: boolean;
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
    onClose,
    onSelectResult,
    scopeChatId,
    loadedMessages,
    loadOlder,
    loadingOlder,
}) => {
    const [query, setQuery] = useState('');
    const [mode, setMode] = useState<'keyword' | 'semantic' | 'device'>(
        scopeChatId && loadedMessages ? 'device' : 'keyword'
    );
    const [results, setResults] = useState<
        { message: Message; score?: number; matchReason?: string }[]
    >([]);
    const [loading, setLoading] = useState(false);
    const [failure, setFailure] = useState('');
    const [related, setRelated] = useState(false);
    const [context, setContext] = useState(false);

    useEffect(() => {
        setFailure('');
        if (mode === 'device') {
            setLoading(false);
            setResults(query.trim() && scopeChatId
                ? (related ? datedMatches(localHistory(loadedMessages ?? [], scopeChatId),query,context)
                    : localHistory(loadedMessages ?? [], scopeChatId, query)).map(message => ({ message }))
                : []);
            return;
        }
        if (!query.trim()) {
            setResults([]);
            setLoading(false);
            return;
        }

        setResults([]);
        setLoading(true);
        let active = true;
        const timer = setTimeout(() => {
            if (mode === 'semantic') {
                ApiService.semanticSearch(query, scopeChatId ?? undefined)
                    .then((res) => { if (active) setResults(res.results); })
                    .catch(() => { if (active) setFailure('Search failed. Check your connection and try again.'); })
                    .finally(() => { if (active) setLoading(false); });
            } else {
                ApiService.searchMessages({ query, chatId: scopeChatId ?? undefined })
                    .then((res) => { if (active) setResults(res.messages.map((m) => ({ message: m }))); })
                    .catch(() => { if (active) setFailure('Search failed. Check your connection and try again.'); })
                    .finally(() => { if (active) setLoading(false); });
            }
        }, 250);

        return () => { active = false; clearTimeout(timer); };
    }, [query, mode, scopeChatId, loadedMessages, related, context]);

    function changeMode(next: typeof mode) {
        if (mode === next) return;
        // Never send a device-only query to the server when switching modes.
        setQuery('');
        setResults([]);
        setMode(next);
    }

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <div className="w-full max-w-xl glass-modal rounded-3xl max-h-[92dvh] overflow-y-auto shadow-2xl border border-[rgba(255,255,255,0.12)]">
                {/* Search Header */}
                <div className="p-4 bg-[#17212b] border-b border-[rgba(255,255,255,0.06)] flex items-center space-x-3">
                    {mode === 'semantic' ? (
                        <Sparkles className="w-5 h-5 text-[#3fc5f0] animate-pulse flex-shrink-0" />
                    ) : (
                        <Search className="w-5 h-5 text-[#7f91a4] flex-shrink-0" />
                    )}

                    <input
                        type="text"
                        autoFocus
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={
                            scopeChatId
                                ? 'Search in this conversation...'
                                : mode === 'semantic'
                                  ? 'Ask or search conceptually (e.g. "where we discussed the deploy issue")...'
                                  : 'Search exact words...'
                        }
                        className="flex-1 bg-transparent text-white text-sm focus:outline-none placeholder-[#5e6d7d]"
                    />

                    {scopeChatId && (
                        <span
                            className="px-2 py-1 rounded-lg bg-[#2b5278]/60 border border-[#3fc5f0]/30 text-[10px] font-bold text-[#3fc5f0] flex-shrink-0 select-none"
                            title="Search is scoped to the current conversation"
                        >
                            THIS CHAT
                        </span>
                    )}

                    <button type="button" aria-label="Close"
                        onClick={onClose}
                        className="min-w-9 min-h-9 grid place-items-center shrink-0 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d]"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Mode Selector Pill Bar */}
                <div className="flex bg-[#121c27] px-4 py-2 border-b border-[rgba(255,255,255,0.04)] items-center justify-between text-xs">
                    <div className="flex flex-wrap gap-1">
                        {scopeChatId && loadedMessages && (
                            <button onClick={() => changeMode('device')} aria-pressed={mode === 'device'}
                                className={`px-3 py-1 rounded-xl font-semibold ${mode === 'device' ? 'bg-[#2b5278] text-white' : 'text-[#7f91a4]'}`}>
                                On device
                            </button>
                        )}
                        <button
                            onClick={() => changeMode('semantic')}
                            className={`px-3 py-1 rounded-xl font-semibold flex items-center space-x-1.5 transition-all ${
                                mode === 'semantic'
                                    ? 'bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] text-white shadow-md'
                                    : 'text-[#7f91a4] hover:text-white'
                            }`}
                        >
                            <BrainCircuit className="w-3.5 h-3.5" />
                            <span>✨ AI Semantic Search</span>
                        </button>

                        <button
                            onClick={() => changeMode('keyword')}
                            className={`px-3 py-1 rounded-xl font-semibold flex items-center space-x-1.5 transition-all ${
                                mode === 'keyword'
                                    ? 'bg-[#2b5278] text-white shadow-md'
                                    : 'text-[#7f91a4] hover:text-white'
                            }`}
                        >
                            <Search className="w-3.5 h-3.5" />
                            <span>Exact Keyword</span>
                        </button>
                    </div>

                    <span className="text-[10px] text-[#7f91a4]">
                        {scopeChatId
                            ? 'Scoped to this conversation'
                            : mode === 'semantic'
                              ? 'Conceptual Intent Engine'
                              : 'Substring Match'}
                    </span>
                </div>

                <p className="px-4 py-2 text-xs text-[#7f91a4]" role="note">
                    {mode === 'device' && scopeChatId ? <>
                        Search and export on this device. {loadedMessages?.length ?? 0} messages loaded.
                        <label className="ml-2 inline-flex items-center gap-1 text-sky-200">
                            <input type="checkbox" checked={related} onChange={e => setRelated(e.target.checked)} />
                            Include related words and common phrases
                        </label>
                        {related && <p className="my-1 text-slate-300">Try “invoice from last month” or “meeting this week”. Weeks start Monday in your local time.</p>}
                        {related && <label className="ml-2 inline-flex items-center gap-1 text-sky-200">
                            <input type="checkbox" checked={context} onChange={e=>setContext(e.target.checked)} />
                            Suggest similar messages from repeated context
                        </label>}
                        {loadOlder && <button className="ml-2 underline text-[#3fc5f0]" disabled={loadingOlder} onClick={async () => {
                            setFailure('');
                            try { await loadOlder(); }
                            catch { setFailure('Older messages could not be loaded. Try again.'); }
                        }}>{loadingOlder ? 'Loading history…' : 'Include older messages'}</button>}
                        <button disabled={loadingOlder} className="ml-2 underline text-[#3fc5f0]" onClick={() => {
                            if (window.confirm('Save loaded chat text as an unencrypted JSON file? Anyone with the file can read it. Attachments and disappearing messages are excluded.')) {
                                downloadHistory(loadedMessages ?? [], scopeChatId);
                            }
                        }}>Export loaded text</button>
                        <button disabled={loadingOlder} className="ml-2 underline text-[#3fc5f0]" onClick={() => {
                            if (window.confirm('Save an unencrypted JSON copy of loaded text without timestamps or sender IDs? Common emails and phone numbers are masked. Names and other identifying details may remain. Review the file before sharing.')) {
                                downloadHistory(loadedMessages ?? [], scopeChatId, true);
                            }
                        }}>Export masked text</button>
                    </> : 'Server search covers unencrypted messages only.'}
                </p>
                {/* Results Stream */}
                <div className="max-h-96 overflow-y-auto p-3 space-y-2 divide-y divide-[rgba(255,255,255,0.03)]">
                    {failure ? <p role="alert" className="p-3 text-sm text-rose-200">{failure}</p> : loading ? (
                        <div className="py-12 text-center text-xs text-[#7f91a4] flex flex-col items-center space-y-2">
                            <span className="animate-spin text-lg">✨</span>
                            <span>Searching…</span>
                        </div>
                    ) : query && results.length === 0 ? (
                        <div className="py-12 text-center text-xs text-[#7f91a4]">
                            No messages found matching "{query}"
                        </div>
                    ) : !query ? (
                        <div className="py-10 text-center text-xs text-[#7f91a4] space-y-1">
                            <p className="font-semibold text-white/80">
                                {scopeChatId
                                    ? 'Searching This Conversation'
                                    : mode === 'keyword' ? 'Keyword search' : 'Search by meaning'}
                            </p>
                            <p>
                                {scopeChatId
                                    ? 'Results are limited to the current chat.'
                                    : mode === 'keyword' ? 'Enter words from a message.' : 'Type any topic or concept to find messages by meaning.'}
                            </p>
                        </div>
                    ) : (
                        results.map((item, idx) => (
                            <div
                                key={item.message.id || idx}
                                role="button"
                                tabIndex={0}
                                onKeyDown={event => {
                                    if (event.key === 'Enter' || event.key === ' ') {
                                        event.preventDefault();
                                        event.currentTarget.click();
                                    }
                                }}
                                onClick={() => {
                                    onSelectResult(item.message.chat_id, item.message);
                                    onClose();
                                }}
                                className="p-3 rounded-2xl hover:bg-[#1e2a38] cursor-pointer transition-colors pt-3"
                            >
                                <div className="flex items-center justify-between mb-1">
                                    <div className="flex items-center space-x-2">
                                        <span className="text-xs font-bold text-[#3fc5f0]">
                                            {item.message.sender?.display_name || 'User'}
                                        </span>
                                        {item.score && (
                                            <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono font-bold text-emerald-400">
                                                {Math.round(item.score * 100)}% match
                                            </span>
                                        )}
                                    </div>

                                    <span className="text-[10px] text-[#7f91a4]">
                                        {messageDate(item.message.created_at).toLocaleDateString([], {
                                            month: 'short',
                                            day: 'numeric',
                                        })}
                                    </span>
                                </div>

                                <p className="text-xs text-white/90 line-clamp-2 leading-relaxed">
                                    {item.message.content_text}
                                </p>

                                {item.matchReason && (
                                    <div className="mt-1 text-[10px] text-purple-300 font-mono">
                                        💡 {item.matchReason}
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                </div>
            </div>
        </div>
    );
};
