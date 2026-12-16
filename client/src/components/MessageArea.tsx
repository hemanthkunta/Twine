import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Message, User } from '../types/index';
import { StatusTicks } from './StatusTicks';
import { LiveWallpaper } from './LiveWallpaper';
import {
    Reply,
    Smile,
    Pin,
    Edit3,
    Trash2,
    Globe,
    Play,
    Pause,
    Download,
    FileText,
    Volume2,
    Shield,
    Bot,
    MessageSquare,
    Eye,
    BarChart2,
    Forward,
} from 'lucide-react';
import { ApiService } from '../services/api';
import { PollCard } from './PollCard';
import { LinkPreview } from './LinkPreview';

interface MessageAreaProps {
    messages: Message[];
    currentUser: User;
    pinnedMessage?: Message;
    onReply: (message: Message) => void;
    onEdit: (message: Message) => void;
    onDelete: (messageId: string) => void;
    onReact: (messageId: string, emoji: string) => void;
    onPin: (messageId: string, isPinned: boolean) => void;
    onForward?: (message: Message) => void;
    onOpenThread?: (message: Message) => void;
    /** Load the page of history before the one on screen. */
    onLoadOlder?: () => Promise<void> | void;
    /** Is there a page before the one on screen? */
    hasOlder?: boolean;
    /** Is that page being fetched right now? */
    loadingOlder?: boolean;
    /**
     * May the signed-in account moderate this chat?
     *
     * An owner or an admin of a group or a channel may remove anybody's
     * message — the *moderation* right, which is different from the right to
     * delete one's own message. The server checks it against the chat's roles
     * again on every frame, so this flag only decides whether the button is
     * offered; it is never the authority.
     */
    canModerate?: boolean;
}

const REACTION_EMOJIS = ['👍', '❤️', '🔥', '👏', '😂', '🚀'];

// Simple lightweight Markdown formatter for rich Telegram text
const renderFormattedText = (text: string) => {
    if (!text) return null;

    // Split by newlines
    const lines = text.split('\n');
    return lines.map((line, lIdx) => {
        // Process bold (**text**), mentions (@username), and bullet points
        const parts = line.split(/(\*\*[^*]+\*\*|@[a-zA-Z0-9_]+)/g);

        return (
            <div
                key={lIdx}
                className={
                    line.trim().startsWith('•') || /^\d+\./.test(line.trim()) ? 'my-0.5' : 'my-0'
                }
            >
                {parts.map((part, pIdx) => {
                    if (part.startsWith('**') && part.endsWith('**')) {
                        return (
                            <strong key={pIdx} className="font-semibold text-white">
                                {part.slice(2, -2)}
                            </strong>
                        );
                    }
                    if (part.startsWith('@')) {
                        return (
                            <span
                                key={pIdx}
                                className="font-medium text-[#3fc5f0] hover:underline cursor-pointer"
                            >
                                {part}
                            </span>
                        );
                    }
                    return <span key={pIdx}>{part}</span>;
                })}
            </div>
        );
    });
};

export const MessageArea: React.FC<MessageAreaProps> = ({
    messages,
    currentUser,
    pinnedMessage,
    onReply,
    onEdit,
    onDelete,
    onReact,
    onPin,
    onForward,
    onOpenThread,
    onLoadOlder,
    hasOlder = false,
    loadingOlder = false,
    canModerate = false,
}) => {
    const bottomRef = useRef<HTMLDivElement | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    // Where the viewport was before an older page was fetched, so the view can
    // be put back where the reader left it once the page is prepended.
    const olderAnchorRef = useRef<{ height: number; top: number } | null>(null);
    // Set while an older page is on its way, so the auto-scroll-to-bottom
    // effect does not yank the reader away from the history they are reading.
    const prependingOlderRef = useRef(false);
    // True while an older page is being fetched. A ref, not the prop: the
    // parent only learns about it after it re-renders.
    const loadingOlderRef = useRef(false);
    const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
    const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
    const [audioProgress, setAudioProgress] = useState<Record<string, number>>({});
    const [audioDuration, setAudioDuration] = useState<Record<string, number>>({});
    const [translations, setTranslations] = useState<Record<string, string>>({});
    const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
    const audioRefs = useRef<Record<string, HTMLAudioElement>>({});

    // Waveform DOM references.
    // These allow us to update the waveform without re-rendering
    // the entire MessageArea on every audio frame.
    const waveformBarRefs = useRef<Record<string, HTMLDivElement[]>>({});
    const audioTimeRefs = useRef<Record<string, HTMLSpanElement | null>>({});

    // Animation frame used only while audio is playing.
    const playbackAnimationRefs = useRef<Record<string, number>>({});

    useEffect(() => {
        // An older page was prepended: keep the reader where they were instead
        // of scrolling to the bottom.
        if (prependingOlderRef.current) {
            prependingOlderRef.current = false;
            return;
        }
        bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    /**
     * Ask for the page of history before the one on screen.
     *
     * The scroll position is remembered first: prepending older messages makes
     * the container taller, and without an anchor the reader would be thrown
     * to the bottom of the *new* content — which is exactly the message they
     * were reading a moment ago.
     */
    const requestOlder = useCallback(async () => {
        const element = scrollRef.current;
        if (!element || !hasOlder || !onLoadOlder) return;
        // The guard is a ref, not the prop: the parent only learns that a
        // page is on its way after it re-renders, and two clicks in the same
        // tick would both slip through.
        if (loadingOlderRef.current || loadingOlder) return;

        loadingOlderRef.current = true;
        olderAnchorRef.current = { height: element.scrollHeight, top: element.scrollTop };
        prependingOlderRef.current = true;
        try {
            await onLoadOlder();
        } catch (err) {
            // The fetch failed: forget the anchor, and let the next message
            // scroll the view normally again.
            olderAnchorRef.current = null;
            prependingOlderRef.current = false;
            console.warn('Failed to load older messages:', err);
        } finally {
            loadingOlderRef.current = false;
        }
    }, [hasOlder, loadingOlder, onLoadOlder]);

    // Put the viewport back where it was once the older page is in the DOM.
    useLayoutEffect(() => {
        const anchor = olderAnchorRef.current;
        if (!anchor) return;
        const element = scrollRef.current;
        olderAnchorRef.current = null;
        if (!element) return;
        const grew = element.scrollHeight - anchor.height;
        if (grew > 0) {
            element.scrollTop = anchor.top + grew;
        }
    }, [messages.length]);

    /** The reader reached the top of the loaded history: fetch the page before it. */
    const handleScroll = useCallback(() => {
        const element = scrollRef.current;
        if (!element) return;
        if (element.scrollTop <= 48) {
            void requestOlder();
        }
    }, [requestOlder]);

    useEffect(() => {
        let cancelled = false;

        const loadProtectedMedia = async () => {
            const mediaMessages = messages.filter((msg) => msg.media_url && msg.type !== 'POLL' &&
                msg.type !== 'FILE' && (msg.media_metadata?.size ?? 0) <= 50 * 1024 * 1024);

            for (const msg of mediaMessages) {
                if (!msg.media_url) {
                    continue;
                }

                try {
                    const mediaUrl = ApiService.getMediaUrl(msg.media_url);
                    const token = ApiService.getToken();

                    const response = await fetch(mediaUrl, {
                        headers: token
                            ? {
                                  Authorization: `Bearer ${token}`,
                              }
                            : {},
                    });

                    if (!response.ok) {
                        console.warn(`Failed to load media ${msg.id}: HTTP ${response.status}`);
                        continue;
                    }

                    const blob = await response.blob();

                    if (!blob.size) {
                        console.warn(`Media ${msg.id} returned an empty file`);
                        continue;
                    }

                    const objectUrl = URL.createObjectURL(blob);

                    if (cancelled) {
                        URL.revokeObjectURL(objectUrl);
                        return;
                    }

                    setMediaUrls((prev) => {
                        // Don't recreate an existing URL.
                        if (prev[msg.id]) {
                            URL.revokeObjectURL(objectUrl);
                            return prev;
                        }

                        return {
                            ...prev,
                            [msg.id]: objectUrl,
                        };
                    });
                } catch (error) {
                    console.error(`Failed to load media ${msg.id}:`, error);
                }
            }
        };

        loadProtectedMedia();

        return () => {
            cancelled = true;
        };
    }, [messages]);

    const mediaUrlsRef = useRef<Record<string, string>>({});
    mediaUrlsRef.current = mediaUrls;

    const updateWaveformUI = (msgId: string, progress: number, duration?: number) => {
        const clampedProgress = Math.max(0, Math.min(1, progress));

        const bars = waveformBarRefs.current[msgId] || [];

        if (bars.length > 0) {
            const playedIndex = Math.floor(clampedProgress * bars.length);

            for (let i = 0; i < bars.length; i++) {
                const bar = bars[i];

                if (!bar) continue;

                const played = i < playedIndex;

                if (played) {
                    bar.dataset.played = 'true';
                } else {
                    bar.dataset.played = 'false';
                }
            }
        }

        const timeElement = audioTimeRefs.current[msgId];

        if (timeElement && duration && Number.isFinite(duration) && duration > 0) {
            const currentSeconds = clampedProgress * duration;

            const minutes = Math.floor(currentSeconds / 60);
            const seconds = Math.floor(currentSeconds % 60);

            const timeText = `${minutes}:${seconds.toString().padStart(2, '0')}`;

            if (timeElement.textContent !== timeText) {
                timeElement.textContent = timeText;
            }
        }
    };

    const startWaveformAnimation = (msgId: string, audio: HTMLAudioElement) => {
        const previousFrame = playbackAnimationRefs.current[msgId];

        if (previousFrame) {
            cancelAnimationFrame(previousFrame);
        }

        const animate = () => {
            if (audio.paused || audio.ended) {
                delete playbackAnimationRefs.current[msgId];
                return;
            }

            const duration = audio.duration;

            if (Number.isFinite(duration) && duration > 0) {
                const progress = audio.currentTime / duration;

                updateWaveformUI(msgId, progress, duration);
            }

            playbackAnimationRefs.current[msgId] = requestAnimationFrame(animate);
        };

        playbackAnimationRefs.current[msgId] = requestAnimationFrame(animate);
    };

    useEffect(() => {
        return () => {
            // Revoke protected media object URLs.
            Object.values(mediaUrlsRef.current).forEach((url) => {
                if (url.startsWith('blob:')) {
                    URL.revokeObjectURL(url);
                }
            });

            // Stop all audio and cancel waveform animation frames.
            Object.entries(audioRefs.current).forEach(([msgId, audio]) => {
                if (audio) {
                    audio.pause();
                    audio.src = '';
                }

                const frame = playbackAnimationRefs.current[msgId];

                if (frame) {
                    cancelAnimationFrame(frame);
                    delete playbackAnimationRefs.current[msgId];
                }
            });

            waveformBarRefs.current = {};
            audioTimeRefs.current = {};
        };
    }, []);

    const handleTranslate = async (msgId: string, text: string) => {
        try {
            const res = await ApiService.translateMessage(text, 'es');
            setTranslations((prev) => ({ ...prev, [msgId]: res.translated }));
        } catch (e) {
            console.error(e);
        }
    };

    const toggleAudio = async (msgId: string, audioUrl: string) => {
        const existing = audioRefs.current[msgId];

        // --------------------------------
        // Existing audio instance
        // --------------------------------
        if (existing) {
            try {
                if (activeAudioId === msgId && !existing.paused) {
                    existing.pause();
                    setActiveAudioId(null);
                    return;
                } else {
                    if (
                        activeAudioId &&
                        activeAudioId !== msgId &&
                        audioRefs.current[activeAudioId]
                    ) {
                        audioRefs.current[activeAudioId].pause();
                    }
                    if (existing.ended || existing.currentTime >= (existing.duration || 0)) {
                        existing.currentTime = 0;
                    }
                    existing.playbackRate = playbackSpeed;
                    await existing.play();
                    setActiveAudioId(msgId);
                    return;
                }
            } catch (error) {
                console.warn('Audio resume failed, recreating audio instance:', error);
            }
        }

        // Stop any other voice note.
        if (activeAudioId && audioRefs.current[activeAudioId]) {
            const previousId = activeAudioId;
            const currentAudio = audioRefs.current[previousId];

            currentAudio.pause();
            currentAudio.currentTime = 0;

            const frame = playbackAnimationRefs.current[previousId];

            if (frame) {
                cancelAnimationFrame(frame);
                delete playbackAnimationRefs.current[previousId];
            }

            updateWaveformUI(
                previousId,
                0,
                Number.isFinite(currentAudio.duration) ? currentAudio.duration : undefined
            );

            setAudioProgress((prev) => ({
                ...prev,
                [previousId]: 0,
            }));

            setActiveAudioId(null);
        }

        if (!audioUrl) {
            console.error('Voice note media is not loaded yet:', msgId);
            return;
        }

        try {
            const mediaUrl = ApiService.getMediaUrl(audioUrl);
            const audio = new Audio(mediaUrl);

            audio.preload = 'auto';
            audio.playbackRate = playbackSpeed;

            audioRefs.current[msgId] = audio;

            audio.onloadedmetadata = () => {
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                    setAudioDuration((prev) => ({
                        ...prev,
                        [msgId]: audio.duration,
                    }));

                    updateWaveformUI(msgId, 0, audio.duration);
                }
            };

            audio.onplay = () => {
                startWaveformAnimation(msgId, audio);
            };

            audio.ontimeupdate = () => {
                // Intentionally left lightweight.
                //
                // The waveform itself is updated by requestAnimationFrame
                // instead of causing a React render on every timeupdate.
            };

            audio.onended = () => {
                const frame = playbackAnimationRefs.current[msgId];

                if (frame) {
                    cancelAnimationFrame(frame);
                    delete playbackAnimationRefs.current[msgId];
                }

                updateWaveformUI(msgId, 0, audio.duration);

                setAudioProgress((prev) => ({
                    ...prev,
                    [msgId]: 0,
                }));

                setActiveAudioId(null);
                audio.currentTime = 0;
            };

            audio.onerror = () => {
                console.error('[VOICE PLAYBACK] Audio error:', audio.error);
                setActiveAudioId(null);
            };

            audio.onpause = () => {
                const frame = playbackAnimationRefs.current[msgId];

                if (frame) {
                    cancelAnimationFrame(frame);
                    delete playbackAnimationRefs.current[msgId];
                }

                if (!audio.ended) {
                    setActiveAudioId((current) => (current === msgId ? null : current));
                }
            };

            await audio.play();
            setActiveAudioId(msgId);
        } catch (error) {
            console.error('Voice-note playback failed:', error);
            setActiveAudioId(null);
        }
    };

    const seekAudio = async (msgId: string, audioUrl: string, progress: number) => {
        let audio = audioRefs.current[msgId];

        if (!audio) {
            await toggleAudio(msgId, audioUrl);
            audio = audioRefs.current[msgId];
        }

        if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) {
            return;
        }

        const clamped = Math.max(0, Math.min(1, progress));

        audio.currentTime = clamped * audio.duration;

        updateWaveformUI(msgId, clamped, audio.duration);

        setAudioProgress((prev) => ({
            ...prev,
            [msgId]: clamped,
        }));
    };

    const cycleSpeed = () => {
        const nextSpeed = playbackSpeed === 1 ? 1.5 : playbackSpeed === 1.5 ? 2 : 1;
        setPlaybackSpeed(nextSpeed);
        if (activeAudioId && audioRefs.current[activeAudioId]) {
            audioRefs.current[activeAudioId].playbackRate = nextSpeed;
        }
    };
    const handleDownload = async (msg: Message) => {
        if (!msg.media_url) return;

        try {
            const large = (msg.media_metadata?.size ?? 0) > 50 * 1024 * 1024;
            const picker = (window as Window & {
                showSaveFilePicker?:(options:{suggestedName:string})=>Promise<{createWritable():Promise<WritableStream<Uint8Array>>}>
            }).showSaveFilePicker;
            if (large && !picker) return window.alert('Open Twine in a browser supporting direct file saving over HTTPS to download this large attachment.');
            const destination = large ? await picker!.call(window,{
                suggestedName:(msg.media_metadata?.file_name || 'attachment').replace(/[\\/:*?"<>|]/g,'_')
            }) : null;
            const mediaUrl = ApiService.getMediaUrl(msg.media_url);
            const token = ApiService.getToken();

            const response = await fetch(mediaUrl, {
                headers: token
                    ? {
                          Authorization: `Bearer ${token}`,
                      }
                    : {},
            });

            if (!response.ok) {
                throw new Error(`Download failed: ${response.status}`);
            }

            if (destination && response.body) {
                await response.body.pipeTo(await destination.createWritable());
                return;
            }
            if (destination || Number(response.headers.get('content-length'))>50*1024*1024) {
                await response.body?.cancel();
                throw Error('Streaming download unavailable');
            }
            const blob = await response.blob();
            const blobUrl = URL.createObjectURL(blob);

            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = msg.media_metadata?.file_name || `aether-${msg.id}`;

            document.body.appendChild(link);
            link.click();
            link.remove();

            URL.revokeObjectURL(blobUrl);
        } catch (error) {
            if ((error as Error)?.name !== 'AbortError') window.alert('Download failed. Please try again.');
        }
    };

    const formatMessageTime = (dateStr: string) => {
        try {
            const d = new Date(dateStr);
            return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch {
            return '';
        }
    };

    const formatDateHeader = (dateStr: string) => {
        try {
            const d = new Date(dateStr);
            const now = new Date();
            if (d.toDateString() === now.toDateString()) return 'Today';
            const yesterday = new Date();
            yesterday.setDate(now.getDate() - 1);
            if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
            return d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
        } catch {
            return 'Today';
        }
    };

    const groupedMessages: { date: string; items: Message[] }[] = [];
    messages.forEach((msg) => {
        const dateLabel = formatDateHeader(msg.created_at);
        const existing = groupedMessages.find((g) => g.date === dateLabel);
        if (existing) existing.items.push(msg);
        else groupedMessages.push({ date: dateLabel, items: [msg] });
    });

    return (
        <div className="flex-1 relative flex flex-col min-h-0 overflow-hidden chat-pattern-bg">
            <LiveWallpaper />
            <div
                ref={scrollRef}
                onScroll={handleScroll}
                className="relative z-10 flex-1 overflow-y-auto flex flex-col items-center scrollbar-thin"
            >
                <div className="w-full max-w-3xl px-4 py-4 space-y-3 flex-1 flex flex-col min-h-full">
                    {/* Older history. The scroll handler fetches the page above
                        automatically; this button is the keyboard- and
                        click-reachable way to do the same thing. */}
                    {hasOlder && (
                        <div className="flex justify-center pb-1">
                            <button
                                type="button"
                                onClick={() => void requestOlder()}
                                disabled={loadingOlder}
                                data-testid="load-older-messages"
                                className="text-xs text-[#7f91a4] hover:text-white px-3 py-1 rounded-lg bg-[#17212b]/80 hover:bg-[#242f3d] border border-[rgba(255,255,255,0.08)] disabled:opacity-60 disabled:cursor-wait"
                            >
                                {loadingOlder ? 'Loading older messages…' : 'Load older messages'}
                            </button>
                        </div>
                    )}
                    {/* Pinned Message Top Banner */}
                    {pinnedMessage && (
                        <div className="sticky top-2 z-20 w-full mb-3 p-2.5 px-4 rounded-2xl bg-[#17212b]/95 backdrop-blur-md border border-[rgba(255,255,255,0.08)] flex items-center justify-between shadow-lg">
                            <div className="flex items-center space-x-2.5 min-w-0">
                                <Pin className="w-4 h-4 text-[#3fc5f0] flex-shrink-0" />
                                <div className="text-xs min-w-0">
                                    <div className="font-bold text-[#3fc5f0]">Pinned Message</div>
                                    <div className="text-white/80 truncate">
                                        {pinnedMessage.content_text}
                                    </div>
                                </div>
                            </div>
                            <button
                                onClick={() => onPin(pinnedMessage.id, false)}
                                className="text-[11px] text-[#7f91a4] hover:text-white ml-2 px-2 py-0.5 rounded-lg hover:bg-[#242f3d]"
                            >
                                Unpin
                            </button>
                        </div>
                    )}

                    {messages.length === 0 ? (
                        <div className="flex flex-col items-center justify-center my-auto text-center space-y-2 opacity-60">
                            <div className="w-14 h-14 rounded-2xl bg-[#182533] flex items-center justify-center text-2xl shadow-inner">
                                💬
                            </div>
                            <p className="text-sm font-semibold text-white">
                                No messages here yet...
                            </p>
                            <p className="text-xs text-[#7f91a4]">
                                Send a message to start the conversation!
                            </p>
                        </div>
                    ) : (
                        groupedMessages.map((group) => (
                            <div key={group.date} className="space-y-2.5">
                                {/* Centered Date Badge */}
                                <div className="flex justify-center my-2">
                                    <span className="px-3.5 py-1 bg-[#17212b]/85 backdrop-blur-md border border-[rgba(255,255,255,0.06)] rounded-full text-[11px] font-semibold text-[#8e9aa8] shadow-sm">
                                        {group.date}
                                    </span>
                                </div>

                                {group.items.map((msg) => {
                                    const isOut = msg.sender_id === currentUser.id;
                                    const isSystem = msg.type === 'SYSTEM';

                                    if (isSystem) {
                                        return (
                                            <div
                                                key={msg.id}
                                                className="flex justify-center my-1.5"
                                            >
                                                <span className="px-3 py-1 rounded-full bg-[#182533]/85 text-[#7f91a4] text-xs font-medium border border-[rgba(255,255,255,0.04)] shadow-sm">
                                                    {msg.content_text}
                                                </span>
                                            </div>
                                        );
                                    }

                                    return (
                                        <div
                                            key={msg.id}
                                            className={`flex flex-col ${isOut ? 'items-end' : 'items-start'} message-pop group relative my-1`}
                                        >
                                            {/* Floating Action Toolbar. Kept mounted and revealed with CSS so hovering never unmounts it: conditionally rendering it tore the button out from under the pointer (and out from under Playwright) whenever the message list re-rendered. */}
                                            <div
                                                className={`absolute -top-7 ${
                                                    isOut ? 'right-1' : 'left-1'
                                                } z-30 flex items-center space-x-1 p-1 rounded-xl bg-[#1e2a38] border border-[rgba(255,255,255,0.12)] shadow-xl opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto`}
                                            >
                                                    {REACTION_EMOJIS.slice(0, 3).map((emoji) => (
                                                        <button
                                                            key={emoji}
                                                            onClick={() => onReact(msg.id, emoji)}
                                                            className="hover:scale-125 transition-transform text-xs px-1"
                                                        >
                                                            {emoji}
                                                        </button>
                                                    ))}

                                                     <button
                                                        onClick={() => onReply(msg)}
                                                        className="p-1 text-[#7f91a4] hover:text-white rounded hover:bg-[#28384b]"
                                                        title="Reply"
                                                    >
                                                        <Reply className="w-3.5 h-3.5" />
                                                    </button>

                                                    {onForward && !isSystem && (
                                                        <button
                                                            onClick={() => onForward(msg)}
                                                            className="p-1 text-[#7f91a4] hover:text-[#3fc5f0] rounded hover:bg-[#28384b]"
                                                            title="Forward"
                                                        >
                                                            <Forward className="w-3.5 h-3.5" />
                                                        </button>
                                                    )}

                                                    {isOut && (
                                                        <button
                                                            onClick={() => onEdit(msg)}
                                                            className="p-1 text-[#7f91a4] hover:text-white rounded hover:bg-[#28384b]"
                                                            title="Edit"
                                                        >
                                                            <Edit3 className="w-3.5 h-3.5" />
                                                        </button>
                                                    )}

                                                    <button
                                                        onClick={() =>
                                                            handleTranslate(
                                                                msg.id,
                                                                msg.content_text
                                                            )
                                                        }
                                                        className="p-1 text-[#7f91a4] hover:text-[#3fc5f0] rounded hover:bg-[#28384b]"
                                                        title="Translate message"
                                                    >
                                                        <Globe className="w-3.5 h-3.5" />
                                                    </button>

                                                    <button
                                                        onClick={() =>
                                                            onPin(msg.id, !msg.is_pinned)
                                                        }
                                                        className="p-1 text-[#7f91a4] hover:text-amber-400 rounded hover:bg-[#28384b]"
                                                        title={msg.is_pinned ? 'Unpin' : 'Pin'}
                                                    >
                                                        <Pin className="w-3.5 h-3.5" />
                                                    </button>

                                                    {/*
                                                     * The delete button is offered to the sender of the
                                                     * message, and — for a moderator — to everybody
                                                     * else. The title says which one it is, so a
                                                     * moderator knows they are removing somebody
                                                     * else's message.
                                                     */}
                                                    {(isOut || canModerate) && (
                                                        <button
                                                            onClick={() => onDelete(msg.id)}
                                                            data-testid={
                                                                isOut
                                                                    ? 'delete-message'
                                                                    : 'moderate-delete-message'
                                                            }
                                                            className="p-1 text-[#7f91a4] hover:text-red-400 rounded hover:bg-[#28384b]"
                                                            title={
                                                                isOut
                                                                    ? 'Delete'
                                                                    : 'Remove this message (moderator)'
                                                            }
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5" />
                                                        </button>
                                                    )}
                                                </div>

                                            {/* Speech Bubble */}
                                            <div
                                                className={`msg-bubble relative min-w-[130px] max-w-[85%] md:max-w-[560px] rounded-2xl px-3.5 py-2.5 shadow-md transition-all ${
                                                    isOut
                                                        ? 'msg-bubble-out bg-[#2b5278] text-white rounded-br-xs'
                                                        : 'msg-bubble-in bg-[#182533] text-white rounded-bl-xs border border-[rgba(255,255,255,0.05)]'
                                                }`}
                                            >
                                                {!isOut && (
                                                    <div className="text-xs font-semibold text-[#3fc5f0] mb-1 flex items-center space-x-1.5">
                                                        <span>
                                                            {msg.sender?.display_name || 'User'}
                                                        </span>
                                                        {msg.sender?.is_bot && (
                                                            <span className="inline-flex items-center space-x-0.5 px-1.5 py-0.2 rounded bg-[#3fc5f0]/20 text-[9px] font-bold text-[#3fc5f0]">
                                                                <Bot className="w-2.5 h-2.5" />
                                                                <span>BOT</span>
                                                            </span>
                                                        )}
                                                    </div>
                                                )}

                                                {/* Forwarded provenance header */}
                                                {msg.forwardedFrom && (
                                                    <div className="mb-1 flex items-center space-x-1 text-[11px] italic text-[#8e9aa8]">
                                                        <Forward className="w-3 h-3" />
                                                        <span>
                                                            {msg.forwardedFrom.senderName
                                                                ? `Forwarded from ${msg.forwardedFrom.senderName}`
                                                                : 'Forwarded'}
                                                        </span>
                                                    </div>
                                                )}

                                                {/* Reply to quote preview */}
                                                {msg.reply_to && (
                                                    <div className="mb-2 pl-2.5 py-1 border-l-2 border-[#3fc5f0] bg-black/25 rounded text-xs">
                                                        <div className="font-semibold text-[#3fc5f0]">
                                                            {msg.reply_to.sender_name}
                                                        </div>
                                                        <div className="text-white/80 truncate text-[11px]">
                                                            {msg.reply_to.content_text}
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Media Type: Pure Voice Note */}
                                                {msg.type === 'VOICE' && (
                                                    <div className="my-1 w-full max-w-[260px] sm:max-w-xs md:max-w-sm min-w-0">
                                                        <div className="flex items-center space-x-2 sm:space-x-3">
                                                            <button
                                                                onClick={() =>
                                                                    toggleAudio(
                                                                        msg.id,
                                                                        mediaUrls[msg.id] ||
                                                                            msg.media_url ||
                                                                            ''
                                                                    )
                                                                }
                                                                className="w-10 h-10 rounded-full bg-[#3fc5f0] text-black flex items-center justify-center shadow-md flex-shrink-0 hover:opacity-90 active:scale-95 transition-all"
                                                                title={
                                                                    activeAudioId === msg.id
                                                                        ? 'Pause Voice Note'
                                                                        : 'Play Voice Note'
                                                                }
                                                            >
                                                                {activeAudioId === msg.id ? (
                                                                    <Pause className="w-5 h-5 fill-current" />
                                                                ) : (
                                                                    <Play className="w-5 h-5 fill-current ml-0.5" />
                                                                )}
                                                            </button>

                                                            <div
                                                                className="flex-1 flex items-center space-x-[2px] sm:space-x-1 h-8 cursor-pointer select-none py-1"
                                                                onClick={(event) => {
                                                                    const rect =
                                                                        event.currentTarget.getBoundingClientRect();

                                                                    const x =
                                                                        event.clientX - rect.left;
                                                                    const progress = Math.max(
                                                                        0,
                                                                        Math.min(1, x / rect.width)
                                                                    );

                                                                    seekAudio(
                                                                        msg.id,
                                                                        mediaUrls[msg.id] ||
                                                                            msg.media_url ||
                                                                            '',
                                                                        progress
                                                                    );
                                                                }}
                                                                title="Click to seek"
                                                            >
                                                                {(
                                                                    msg.media_metadata
                                                                        ?.waveform || [
                                                                        0.4, 0.7, 0.9, 0.5, 0.8,
                                                                        0.4, 0.9, 0.6, 0.3, 0.7,
                                                                        0.5, 0.8, 0.4, 0.9, 0.6,
                                                                        0.3, 0.8, 0.5,
                                                                    ]
                                                                ).map(
                                                                    (
                                                                        bar: number,
                                                                        i: number,
                                                                        arr: number[]
                                                                    ) => {
                                                                        return (
                                                                            <div
                                                                                key={i}
                                                                                ref={(element) => {
                                                                                    if (!element)
                                                                                        return;

                                                                                    if (
                                                                                        !waveformBarRefs
                                                                                            .current[
                                                                                            msg.id
                                                                                        ]
                                                                                    ) {
                                                                                        waveformBarRefs.current[
                                                                                            msg.id
                                                                                        ] = [];
                                                                                    }

                                                                                    waveformBarRefs.current[
                                                                                        msg.id
                                                                                    ][i] = element;
                                                                                }}
                                                                                className="voice-wave-bar flex-1 rounded-full bg-white/20"
                                                                                style={{
                                                                                    height: `${Math.max(20, bar * 100)}%`,
                                                                                    minWidth: '2px',
                                                                                }}
                                                                            />
                                                                        );
                                                                    }
                                                                )}
                                                            </div>

                                                            <div className="flex items-center space-x-1.5 flex-shrink-0">
                                                                <span
                                                                    ref={(element) => {
                                                                        audioTimeRefs.current[
                                                                            msg.id
                                                                        ] = element;
                                                                    }}
                                                                    className="text-[10px] font-mono text-white/80 min-w-[28px] text-right"
                                                                >
                                                                    {msg.media_metadata?.duration
                                                                        ? `${Math.floor(msg.media_metadata.duration / 60)}:${(
                                                                              msg.media_metadata
                                                                                  .duration % 60
                                                                          )
                                                                              .toString()
                                                                              .padStart(2, '0')}`
                                                                        : '0:05'}
                                                                </span>
                                                                <button
                                                                    onClick={cycleSpeed}
                                                                    className="px-1.5 py-0.5 rounded bg-black/30 text-[10px] font-mono font-bold text-white hover:bg-black/50 transition-colors"
                                                                    title="Change playback speed"
                                                                >
                                                                    {playbackSpeed}x
                                                                </button>
                                                            </div>
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Media Type: Image */}
                                                {msg.type === 'IMAGE' && msg.media_url && (
                                                    <div className="my-1 max-w-sm">
                                                        <div className="relative rounded-xl overflow-hidden">
                                                            <img
                                                                src={mediaUrls[msg.id]}
                                                                alt={
                                                                    msg.media_metadata?.file_name ||
                                                                    'Attachment'
                                                                }
                                                                className="w-full h-auto object-cover rounded-xl"
                                                            />

                                                            <button
                                                                type="button"
                                                                onClick={() => handleDownload(msg)}
                                                                title="Download image"
                                                                className="absolute bottom-2 right-2 w-9 h-9 rounded-full
                                                            bg-black/70 hover:bg-black/90
                                                            text-white flex items-center justify-center
                                                            transition-colors backdrop-blur-sm"
                                                            >
                                                                <Download className="w-4 h-4" />
                                                            </button>
                                                        </div>

                                                        {msg.media_metadata?.file_name && (
                                                            <div className="mt-1 text-xs text-white/60 truncate">
                                                                {msg.media_metadata.file_name}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                {/* Media Type: Video */}
                                                {msg.type === 'VIDEO' && msg.media_url && (
                                                    <div className="my-1 max-w-sm">
                                                        <div className="relative rounded-xl overflow-hidden bg-black">
                                                            <video
                                                                src={mediaUrls[msg.id]}
                                                                controls
                                                                preload="metadata"
                                                                aria-label={msg.media_metadata?.video_note ? 'Video note' : 'Video'}
                                                                className={msg.media_metadata?.video_note ? 'w-56 max-w-full aspect-square rounded-full object-cover' : 'w-full max-h-[420px] rounded-xl'}
                                                            />

                                                            <button
                                                                type="button"
                                                                onClick={() => handleDownload(msg)}
                                                                title="Download video"
                                                                className="absolute top-2 right-2 w-9 h-9 rounded-full
                                                            bg-black/70 hover:bg-black/90
                                                            text-white flex items-center justify-center
                                                            transition-colors backdrop-blur-sm"
                                                            >
                                                                <Download className="w-4 h-4" />
                                                            </button>
                                                        </div>

                                                        {msg.media_metadata?.file_name && (
                                                            <div className="mt-1 text-xs text-white/60 truncate">
                                                                {msg.media_metadata.file_name}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                {/* Media Type: Audio File */}
                                                {msg.type === 'AUDIO' && msg.media_url && (
                                                    <div className="my-1 min-w-[260px] max-w-sm">
                                                        <audio
                                                            src={mediaUrls[msg.id]}
                                                            controls
                                                            preload="metadata"
                                                            className="w-full"
                                                        />

                                                        {msg.media_metadata?.file_name && (
                                                            <div className="mt-1 text-xs text-white/60 truncate">
                                                                {msg.media_metadata.file_name}
                                                            </div>
                                                        )}

                                                        <button
                                                            type="button"
                                                            onClick={() => handleDownload(msg)}
                                                            className="mt-2 flex items-center gap-2 px-3 py-2 rounded-lg
                                                        bg-[#3fc5f0]/15 hover:bg-[#3fc5f0]/30
                                                        text-[#3fc5f0] text-xs transition-colors"
                                                        >
                                                            <Download className="w-4 h-4" />
                                                            Download audio
                                                        </button>
                                                    </div>
                                                )}

                                                {/* Media Type: File / Document */}
                                                {msg.media_url &&
                                                    msg.type !== 'IMAGE' &&
                                                    msg.type !== 'VIDEO' &&
                                                    msg.type !== 'VOICE' &&
                                                    msg.type !== 'AUDIO' &&
                                                    msg.type !== 'POLL' &&
                                                    msg.type !== 'SYSTEM' && (
                                                        <div className="my-1 min-w-[260px] max-w-sm">
                                                            <div className="flex items-center gap-3 p-3 rounded-xl bg-black/20 border border-white/10">
                                                                <div className="w-11 h-11 rounded-xl bg-[#3fc5f0]/15 flex items-center justify-center flex-shrink-0">
                                                                    <FileText className="w-5 h-5 text-[#3fc5f0]" />
                                                                </div>

                                                                <div className="min-w-0 flex-1">
                                                                    <div className="text-sm font-medium text-white truncate">
                                                                        {msg.media_metadata
                                                                            ?.file_name ||
                                                                            'Attachment'}
                                                                    </div>

                                                                    <div className="text-[11px] text-white/50">
                                                                        {msg.media_metadata
                                                                            ?.mime_type || 'File'}
                                                                        {msg.media_metadata?.size
                                                                            ? ` • ${(msg.media_metadata.size / 1024 / 1024).toFixed(2)} MB`
                                                                            : ''}
                                                                    </div>
                                                                </div>

                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        handleDownload(msg)
                                                                    }
                                                                    title="Download file"
                                                                    className="w-9 h-9 rounded-full bg-[#3fc5f0]/15
                                                                hover:bg-[#3fc5f0]/30
                                                                text-[#3fc5f0]
                                                                flex items-center justify-center
                                                                transition-colors flex-shrink-0"
                                                                >
                                                                    <Download className="w-4 h-4" />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}

                                                {/* Interactive Community Poll / Quiz */}
                                                {(msg.type === 'POLL' || msg.poll) && msg.poll && (
                                                    <PollCard
                                                        poll={msg.poll}
                                                        currentUserId={currentUser.id}
                                                    />
                                                )}

                                                {/* Link Preview */}
                                                {(msg.linkPreview ||
                                                    (msg.media_metadata &&
                                                        msg.media_metadata.url)) && (
                                                    <div className="my-2">
                                                        <LinkPreview
                                                            url={
                                                                msg.linkPreview?.url ??
                                                                msg.media_metadata?.url ??
                                                                ''
                                                            }
                                                            previewData={msg.linkPreview}
                                                            onPreviewGenerated={(data) => {
                                                                // Update message with link preview data if missing
                                                                if (!msg.linkPreview) {
                                                                    console.log(
                                                                        '[MessageArea] Link preview generated:',
                                                                        data
                                                                    );
                                                                    // Note: In a real app, you might want to update the message in state or backend
                                                                }
                                                            }}
                                                        />
                                                    </div>
                                                )}

                                                {/* Text Body with Clean Formatting */}
                                                {msg.content_text && msg.type !== 'POLL' && (
                                                    <div
                                                        data-testid="message-text"
                                                        className="text-sm font-normal leading-relaxed break-words pr-14 pb-0.5"
                                                    >
                                                        {renderFormattedText(msg.content_text)}
                                                    </div>
                                                )}

                                                {/* Translated text banner */}
                                                {translations[msg.id] && (
                                                    <div className="mt-1.5 pt-1.5 border-t border-white/10 text-xs text-[#3fc5f0] italic">
                                                        🌐 {translations[msg.id]}
                                                    </div>
                                                )}

                                                {/* Thread Replies Button & Spacing */}
                                                {onOpenThread && (
                                                    <div className="mt-1.5 pt-1 flex items-center justify-between border-t border-white/5 pr-14">
                                                        <button
                                                            onClick={() => onOpenThread(msg)}
                                                            className="flex items-center space-x-1.5 px-2 py-0.5 rounded-lg bg-black/25 hover:bg-black/40 text-[10px] text-[#3fc5f0] font-semibold border border-white/5 transition-all select-none"
                                                        >
                                                            <MessageSquare className="w-3 h-3" />
                                                            <span>
                                                                {msg.thread_message_count &&
                                                                msg.thread_message_count > 0
                                                                    ? `${msg.thread_message_count} ${msg.thread_message_count === 1 ? 'reply' : 'replies'}`
                                                                    : 'Reply in thread'}
                                                            </span>
                                                        </button>
                                                    </div>
                                                )}

                                                {/* Bottom Meta */}
                                                <div className="absolute right-2.5 bottom-1.5 flex items-center space-x-1 text-[10px] text-white/60 select-none">
                                                    {msg.views_count && (
                                                        <span className="flex items-center space-x-0.5 text-[9px] text-white/50 mr-0.5">
                                                            <Eye className="w-2.5 h-2.5" />
                                                            <span>{msg.views_count}</span>
                                                        </span>
                                                    )}
                                                    {msg.transport_mode === 'MESH' && (
                                                        <span className="text-[9px] px-1 py-0.2 bg-purple-500/25 text-purple-300 rounded font-mono font-medium flex items-center space-x-0.5">
                                                            <span>📡</span>
                                                            <span>
                                                                {msg.hop_count === 1
                                                                    ? '1 hop'
                                                                    : `${msg.hop_count || 1} hops`}
                                                            </span>
                                                        </span>
                                                    )}
                                                    {isOut && msg.status === 'FAILED' && (
                                                        <span className="text-xs text-amber-300" role="status">
                                                            Delivery unconfirmed. Check before resending.
                                                        </span>
                                                    )}
                                                    {msg.status === 'QUEUED' && (
                                                        <span className="text-[9px] text-amber-300 font-medium">
                                                            ⏳ Queued
                                                        </span>
                                                    )}
                                                    {msg.is_edited && (
                                                        <span className="text-[9px]">edited</span>
                                                    )}
                                                    <span>{formatMessageTime(msg.created_at)}</span>
                                                    {isOut && (
                                                        <StatusTicks
                                                            status={msg.status}
                                                            isSending={msg.isSending}
                                                        />
                                                    )}
                                                </div>

                                                {/* Emoji Reaction Badges */}
                                                {msg.reactions &&
                                                    Object.keys(msg.reactions).length > 0 && (
                                                        <div className="flex flex-wrap gap-1 mt-1.5 pt-1">
                                                            {Object.entries(msg.reactions).map(
                                                                ([emoji, uids]) => {
                                                                    const count = uids.length;
                                                                    const hasReacted =
                                                                        uids.includes(
                                                                            currentUser.id
                                                                        );
                                                                    return (
                                                                        <button
                                                                            key={emoji}
                                                                            onClick={() =>
                                                                                onReact(
                                                                                    msg.id,
                                                                                    emoji
                                                                                )
                                                                            }
                                                                            className={`flex items-center space-x-1 px-2 py-0.5 rounded-full text-xs transition-all ${
                                                                                hasReacted
                                                                                    ? 'bg-[#3fc5f0]/30 border border-[#3fc5f0]/50 text-white'
                                                                                    : 'bg-black/30 border border-white/10 text-white/80 hover:bg-black/40'
                                                                            }`}
                                                                        >
                                                                            <span>{emoji}</span>
                                                                            <span className="text-[10px] font-bold">
                                                                                {count}
                                                                            </span>
                                                                        </button>
                                                                    );
                                                                }
                                                            )}
                                                        </div>
                                                    )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        ))
                    )}
                    <div ref={bottomRef} />
                </div>
            </div>
        </div>
    );
};
