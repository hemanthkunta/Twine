import React, { useState, useRef, useEffect } from 'react';
import {SketchEditor, decodeSketch} from './Sketch';
import {SplitExpense} from './SplitExpense';
import {
    Send,
    Smile,
    Paperclip,
    Mic,
    X,
    Image,
    FileText,
    MapPin,
    Sparkles,
    Check,
    Edit3,
    Clock,
} from 'lucide-react';
import { Message } from '../types/index';
import { VoiceRecorder } from './VoiceRecorder';
import { ApiService } from '../services/api';
import { useDraft } from '../services/useDraft';
import { VideoNoteRecorder } from './VideoNoteRecorder';
import { locationPin } from '../services/locationPin';
import { preparePhoto, readQuality } from '../services/photoQuality';
import { reactionShelf, type Shelf } from '../services/reactionShelf';

interface MessageInputProps {
    draftUser?: string;
    chatId: string;
    replyToMessage: Message | null;
    editingMessage: Message | null;
    onClearReply: () => void;
    onClearEdit: () => void;
    onSendMessage: (
        text: string,
        replyToId?: string,
        mediaUrl?: string,
        mediaType?: any,
        mediaMetadata?: any
    ) => boolean | Promise<boolean>;
    onEditSubmit: (messageId: string, newText: string) => Promise<boolean>;
    /** Queue the current draft for future server-side delivery. */
    onScheduleMessage?: (text: string, scheduledAtIso: string, replyToId?: string) => void;
    onTyping: (isTyping: boolean) => void;
}

export function localMinute(date:Date) {
    return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

const COMMON_EMOJIS = [
    '👍',
    '❤️',
    '🔥',
    '🎉',
    '😂',
    '🚀',
    '✨',
    '👏',
    '👀',
    '💯',
    '🙏',
    '⚡',
    '🔐',
    '💡',
    '🤖',
    '🤝',
];

export const MessageInput: React.FC<MessageInputProps> = ({
    chatId, draftUser,
    replyToMessage,
    editingMessage,
    onClearReply,
    onClearEdit,
    onSendMessage,
    onEditSubmit,
    onScheduleMessage,
    onTyping,
}) => {
    const [text, setText] = useState('');
    const [searchPack, setSearchPack] = useState<string|null>(null);
    const [shelf, setShelf] = useState<Shelf>('All');
    const [, refreshShelf] = useState(0);
    const library = searchPack === null ? null : reactionShelf(draftUser);
    const results = library?.list(shelf, searchPack ?? '') ?? [];
    useEffect(() => { setSearchPack(null); }, [chatId, draftUser, editingMessage]);
    const draft = useDraft(editingMessage ? '' : draftUser ?? '', chatId, text, setText);
    const [savingEdit, setSavingEdit] = useState(false);
    const currentEditor = useRef(editingMessage);
    currentEditor.current = editingMessage;
    const [isVoiceRecording, setIsVoiceRecording] = useState(false);
    const [videoNote, setVideoNote] = useState(false);
    const [locating, setLocating] = useState(false);
    const locationRequest = useRef(0);
    useEffect(() => {
        locationRequest.current++;
        setLocating(false);
        return () => { locationRequest.current++; };
    }, [chatId, editingMessage]);
    function addLocation() {
        setShowAttachMenu(false);
        if (!navigator.geolocation) {
            setUploadNotice('Location is unavailable in this browser.');
            return;
        }
        const id = ++locationRequest.current;
        setLocating(true);
        setUploadNotice('');
        navigator.geolocation.getCurrentPosition(({coords}) => {
            if (id !== locationRequest.current) return;
            setLocating(false);
            const pin = locationPin(coords.latitude,coords.longitude);
            setText(previous => previous ? previous + '\n' + pin : pin);
            inputRef.current?.focus();
        }, () => {
            if (id !== locationRequest.current) return;
            setLocating(false);
            setUploadNotice('Could not get your location. Check browser permissions or type a meeting place.');
        }, {maximumAge:0, timeout:15000, enableHighAccuracy:false});
    }
    const [showEmojiPicker, setShowEmojiPicker] = useState(false);
    const [showAttachMenu, setShowAttachMenu] = useState(false);
    const [expense,setExpense] = useState(false);
    useEffect(()=>setExpense(false),[chatId,draftUser,editingMessage?.id]);
    const [sketch,setSketch] = useState(false);
    useEffect(()=>setSketch(false), [chatId,draftUser,replyToMessage?.id,editingMessage?.id]);
    const [showSchedulePicker, setShowSchedulePicker] = useState(false);
    const [scheduleAt, setScheduleAt] = useState('');
    const [isUploading, setIsUploading] = useState(false);
    const upload = useRef<AbortController | null>(null);
    const [progress, setProgress] = useState(0);
    const [retryNote, setRetryNote] = useState<{ file: File; replyId?: string }>();
    const [uploadNotice, setUploadNotice] = useState('');
    useEffect(() => () => upload.current?.abort(), [chatId, draftUser]);

    const typingTimeoutRef = useRef<any>(null);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const photoInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        if (editingMessage) {
            setText(editingMessage.content_text);
        }
        inputRef.current?.focus();
    }, [chatId, replyToMessage, editingMessage]);

    // Grow the composer with its content, up to a cap, and shrink back again.
    // A textarea is required for this: a single-line <input> silently drops
    // line breaks, so a multi-line message could never be composed at all.
    useEffect(() => {
        const el = inputRef.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }, [text]);

    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const value = e.target.value;
        setText(value);

        // An emptied composer means "I stopped typing" — and it has to be
        // announced immediately. Announcing typing here and stopping only when
        // the idle timer expires re-arms the peer's indicator for another two
        // seconds (and for its full six-second expiry if the stop frame is
        // lost), so the peer keeps showing "typing" after the text is gone.
        if (!value.trim()) {
            if (typingTimeoutRef.current) {
                clearTimeout(typingTimeoutRef.current);
                typingTimeoutRef.current = null;
            }
            onTyping(false);
            return;
        }

        onTyping(true);
        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = setTimeout(() => onTyping(false), 2000);
    };

    const handleSend = async () => {
        const trimmed = text.trim();
        if (!trimmed) return;

        // The user stopped typing: the text is on its way. The stop is
        // announced at once, not after the send has finished — the peer must
        // not keep the typing badge up while the client is still sealing.
        onTyping(false);

        if (editingMessage) {
            if (savingEdit) return;
            setSavingEdit(true);
            try {
                if (!await onEditSubmit(editingMessage.id, trimmed) || currentEditor.current !== editingMessage) return;
            } finally {
                setSavingEdit(false);
            }
            onClearEdit();
            setText('');
            setShowEmojiPicker(false);
            setShowAttachMenu(false);
            return;
        }

        // The composer is emptied only once the message was actually handed
        // over. A send that fails — the peer has not published its keys, the
        // network is down, the message was refused — keeps the text, so the
        // user can retry instead of discovering that their message vanished.
        let accepted: boolean;
        try {
            accepted = await onSendMessage(trimmed, replyToMessage?.id);
        } catch (err) {
            console.error('Sending the message failed:', err);
            accepted = false;
        }

        if (accepted === false) {
            // Put the text back so nothing is lost.
            setText(trimmed);
            return;
        }

        onClearReply();
        setText('');
        setShowEmojiPicker(false);
        setShowAttachMenu(false);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        // Enter sends; Shift+Enter inserts a line break.
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void handleSend();
        }
    };

    const handleSchedule = () => {
        const trimmed = text.trim();
        if (!trimmed || !scheduleAt || !onScheduleMessage) return;
        const when = new Date(scheduleAt);
        if (isNaN(when.getTime()) || when.getTime() <= Date.now() || localMinute(when)!==scheduleAt) return;
        onScheduleMessage(trimmed, when.toISOString(), replyToMessage?.id);
        setText('');
        onTyping(false);
        setShowSchedulePicker(false);
        setScheduleAt('');
        onClearReply();
    };

    const handleSendVoiceNote = async (
        audioBase64: string,
        mimeType: string,
        duration: number,
        waveform: number[]
    ) => {
        setIsVoiceRecording(false);

        try {
            const cleanMimeType = mimeType.split(';')[0];

            const extension = cleanMimeType === 'audio/ogg' ? 'ogg' : 'webm';

            const fileName = `voice_note_${Date.now()}.${extension}`;

            console.log('Uploading voice note:', {
                fileName,
                mimeType: cleanMimeType,
                duration,
            });

            const res = await ApiService.uploadMedia({
                base64Data: audioBase64,
                fileName,
                mimeType: cleanMimeType,
                waveform,
            });

            if (!res?.media?.url) {
                throw new Error('Server did not return a media URL.');
            }

            // The send is awaited: the send path can fail (the peer has not
            // published its keys, the socket is down) and a fire-and-forget
            // call would turn that failure into an unhandled rejection.
            const accepted = await onSendMessage('', replyToMessage?.id, res.media.url, 'VOICE', {
                duration,
                waveform,
                mime_type: cleanMimeType,
                file_name: fileName,
            });

            if (accepted === false) {
                console.warn('The voice note was not accepted by the send path.');
                return;
            }

            onClearReply();
        } catch (err) {
            console.error('Failed to send voice note:', err);
        }
    };

    const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) await uploadAttachment(file, false, e.target === photoInputRef.current);
    };

    const uploadAttachment = async (file: File, note = false, photo = false, replyId: string | null = replyToMessage?.id ?? null) => {
        if (!file || upload.current) return;
        const large = file.size > 50 * 1024 * 1024;
        if (file.size > 2 ** 31 || (large && (!file.type || file.type==='application/json' || note))) {
            setUploadNotice('Choose a supported file up to 2 GiB. JSON and video notes are limited to 50 MiB.');
            return;
        }
        if (note) setRetryNote(undefined);
        const controller = new AbortController();
        upload.current = controller;
        setProgress(0);
        setUploadNotice('');
        const finish = () => {
            if (upload.current !== controller) return;
            upload.current = null;
            setIsUploading(false);
        };

        setIsUploading(true);
        setShowAttachMenu(false);

        if (large) {
            try {
                const media = await ApiService.uploadLarge(file,controller.signal,setProgress);
                if (controller.signal.aborted) return;
                setProgress(100);
                const sent = await onSendMessage('📎 Shared file: '+file.name,replyToMessage?.id,
                    media.url,'FILE',{file_name:file.name,size:file.size,mime_type:file.type});
                if (sent===false) setUploadNotice('File uploaded. Message delivery was not accepted.');
            } catch {
                if (!controller.signal.aborted) setUploadNotice('Large file upload interrupted. Check server support and select the same file to resume.');
            } finally { finish(); }
            return;
        }

        try {
            if (photo && draftUser) {
                file = await preparePhoto(file, readQuality(draftUser));
                if (controller.signal.aborted) return finish();
            }
            const reader = new FileReader();

            reader.onload = async () => {
                let uploaded = false;
                try {
                    if (controller.signal.aborted) return;
                    const base64Data = reader.result as string;

                    const isImg = file.type.startsWith('image/');
                    const isVideo = file.type.startsWith('video/');
                    const isAudio = file.type.startsWith('audio/');

                    let mediaType: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FILE' = 'FILE';

                    if (isImg) {
                        mediaType = 'IMAGE';
                    } else if (isVideo) {
                        mediaType = 'VIDEO';
                    } else if (isAudio) {
                        mediaType = 'AUDIO';
                    }

                    const res = await ApiService.uploadMedia({
                        base64Data,
                        fileName: file.name,
                        mimeType: file.type,
                    }, {signal:controller.signal, progress:setProgress});
                    if (controller.signal.aborted) return;
                    setProgress(100);

                    uploaded = true;
                    const contentText =
                        mediaType === 'IMAGE' || mediaType === 'VIDEO' || mediaType === 'AUDIO'
                            ? ''
                            : `📎 Shared file: ${file.name} (${Math.round(file.size / 1024)} KB)`;

                    // Awaited for the same reason as the voice note: a
                    // rejected send must not become an unhandled rejection.
                    const accepted = await onSendMessage(
                        contentText,
                        replyId ?? undefined,
                        res.media.url,
                        mediaType,
                        {
                            file_name: file.name,
                            ...(note ? {video_note:true} : {}),
                            size: file.size,
                            mime_type: file.type,
                        }
                    );

                    if (accepted === false) {
                        setUploadNotice('The attachment was uploaded but the message was not accepted.');
                    }

                } catch {
                    if (controller.signal.aborted) return;
                    if (uploaded) {
                        setUploadNotice('Delivery could not be confirmed. Check the conversation before sending again.');
                    } else if (note) {
                        setRetryNote({ file, replyId: replyId ?? undefined });
                    } else {
                        setUploadNotice('Upload interrupted. Select the same file to retry.');
                    }
                } finally { finish(); }
            };

            reader.onerror = () => {
                setUploadNotice('Unable to read this file. Select it again.');
                finish();
            };
            reader.onabort = finish;
            controller.signal.addEventListener('abort', () => {
                if (reader.readyState === FileReader.LOADING) reader.abort();
            }, {once:true});

            reader.readAsDataURL(file);
        } catch (err) {
            if (!controller.signal.aborted) setUploadNotice(photo
                ? 'Unable to prepare this photo. Choose Document / File to send the original.'
                : 'Unable to open this file. Select it again.');
            finish();
        }
    };

    return (
        <div className="w-full bg-[#0e1621] px-2 sm:px-4 pb-4 pt-1 flex justify-center select-none">
            <div className="w-full max-w-3xl relative">
                {isUploading && <div className="flex items-center gap-3 py-2 text-sm text-sky-100">
                    <span role="status">{progress === 100 ? 'Sending attachment…' : 'Uploading ' + progress + '%'}</span>
                    <progress className="flex-1 min-w-0" max={100} value={progress} aria-label="Upload progress" />
                    {progress < 100 && <button type="button" onClick={() => {
                        upload.current?.abort();
                        setUploadNotice('Attachment cancelled.');
                    }}>Cancel</button>}
                </div>}
                {retryNote && <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-sky-100">
                    <span>Video upload interrupted. Your clip is available until you leave this chat.</span>
                    <button type="button" disabled={isUploading} className="py-2 underline"
                        onClick={() => void uploadAttachment(retryNote.file, true, false, retryNote.replyId ?? null)}>
                        Retry upload
                    </button>
                    <button type="button" className="py-2 text-red-300" onClick={() => setRetryNote(undefined)}>Discard clip</button>
                </div>}
                {uploadNotice && <p role="status" className="text-sm text-sky-100">{uploadNotice}</p>}
                {draftUser && !editingMessage && <div className="text-xs text-sky-200">
                    <button type="button" className="py-2" aria-expanded={draft.open}
                      onClick={() => draft.toggle(!draft.open)}>Transfer draft{draft.automatic ? ' · Sync on' : ''}</button>
                    {!draft.open && draft.notice && <p role="status">{draft.notice}</p>}
                    {draft.open && <fieldset disabled={draft.busy} className="space-y-2 pb-2">
                      <p>Save an encrypted copy. Keep the key private and enter it on your other device. Sending does not remove the copy.</p>
                      <input className="w-full rounded bg-slate-800 p-2 font-mono select-text" aria-label="Private draft key"
                        placeholder="Private draft key" autoComplete="off" spellCheck={false} value={draft.key}
                        onChange={e => draft.change(e.target.value)} />
                      <div className="flex flex-wrap gap-4">
                        {!draft.key && <button type="button" onClick={draft.generate}>Generate key</button>}
                        {(['Save','Restore','Remove'] as const).map(a =>
                          <button type="button" key={a} onClick={() => draft.run(a)}>{a} draft</button>)}
                      </div>
                      <button type="button" aria-pressed={draft.automatic} onClick={draft.sync}>
                        {draft.automatic ? 'Stop draft sync' : 'Sync while this chat is open'}
                      </button>
                      <p>Use the same private key on both devices. Clearing or sending removes the synced copy after a short delay.</p>
                      <p role="status">{draft.notice}</p>
                    </fieldset>}
                </div>}
                {/* Hidden File Picker Input */}
                <input type="file" ref={photoInputRef} accept="image/*,video/*" onChange={handleFileSelected} className="hidden" />
                <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleFileSelected}
                    className="hidden"
                />

                {/* Reply Banner */}
                {replyToMessage && (
                    <div className="flex items-center justify-between px-3.5 py-2 mb-2 bg-[#17212b] border-l-2 border-[#3fc5f0] rounded-r-xl border border-[rgba(255,255,255,0.06)] shadow-sm">
                        <div className="text-xs min-w-0">
                            <div className="font-semibold text-[#3fc5f0]">
                                Replying to {replyToMessage.sender?.display_name || 'User'}
                            </div>
                            <div className="text-[#7f91a4] truncate">
                                {decodeSketch(replyToMessage.content_text) ? 'Shared sketch' : replyToMessage.content_text}
                            </div>
                        </div>
                        <button type="button" aria-label="Cancel reply"
                            onClick={onClearReply}
                            className="p-1 text-[#7f91a4] hover:text-white rounded-lg"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                )}

                {/* Editing Banner */}
                {editingMessage && (
                    <div className="flex items-center justify-between px-3.5 py-2 mb-2 bg-[#17212b] border-l-2 border-amber-400 rounded-r-xl border border-[rgba(255,255,255,0.06)] shadow-sm">
                        <div className="text-xs min-w-0 flex items-center space-x-2">
                            <Edit3 className="w-3.5 h-3.5 text-amber-400" />
                            <span className="font-semibold text-amber-400">{savingEdit ? 'Saving edit…' : 'Editing Message'}</span>
                        </div>
                        <button type="button" aria-label="Cancel edit"
                            onClick={onClearEdit}
                            className="p-1 text-[#7f91a4] hover:text-white rounded-lg"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                )}

                {/* Emoji Picker Popover */}
                {showEmojiPicker && (
                    <div className="absolute bottom-16 left-2 z-20 p-3 bg-[#1e2a38] border border-[rgba(255,255,255,0.1)] rounded-2xl shadow-2xl flex flex-wrap gap-2 max-w-[300px]">
                        {COMMON_EMOJIS.map((emoji) => (
                            <button
                                key={emoji}
                                onClick={() => {
                                    setText((prev) => prev + emoji);
                                    inputRef.current?.focus();
                                }}
                                className="text-lg hover:scale-125 transition-transform p-1 rounded hover:bg-[#28384b]"
                            >
                                {emoji}
                            </button>
                        ))}
                    </div>
                )}

                {/* Schedule-Send Popover */}
                {showSchedulePicker && (
                    <div className="absolute bottom-16 right-2 z-20 p-3 bg-[#1e2a38] border border-[rgba(255,255,255,0.1)] rounded-2xl shadow-2xl w-64 space-y-2">
                        <p className="text-xs font-bold text-white flex items-center space-x-1.5">
                            <Clock className="w-3.5 h-3.5 text-[#3fc5f0]" />
                            <span>Schedule Message</span>
                        </p>
                        <input
                            type="datetime-local"
                            aria-label="Schedule in local time"
                            value={scheduleAt}
                            min={localMinute(new Date(Date.now()+60000))}
                            onChange={(e) => setScheduleAt(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs rounded-lg bg-[#0e1621] border border-[rgba(255,255,255,0.1)] text-white [color-scheme:dark]"
                        />
                        <button
                            onClick={handleSchedule}
                            disabled={!text.trim() || !scheduleAt || !(Date.parse(scheduleAt)>Date.now()) || localMinute(new Date(scheduleAt))!==scheduleAt}
                            className="w-full py-2 bg-[#2f88ff] hover:bg-[#2575dc] disabled:opacity-40 text-white text-xs font-bold rounded-xl transition-colors"
                        >
                            Schedule Send
                        </button>
                        <p className="text-xs text-sky-200">Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
                        {scheduleAt && (!(Date.parse(scheduleAt)>Date.now()) || localMinute(new Date(scheduleAt))!==scheduleAt) &&
                            <p role="alert" className="text-xs text-amber-200">Choose a valid future time.</p>}
                    </div>
                )}

                {/* Attachment Popover */}
                {locating && <button type="button" className="p-2 text-sm text-sky-200" onClick={() => {
                    locationRequest.current++; setLocating(false);
                }}>Finding location… Cancel</button>}
                {videoNote && <VideoNoteRecorder close={() => setVideoNote(false)} send={file => {
                    setVideoNote(false);
                    void uploadAttachment(file,true);
                }} />}
                {searchPack !== null && library && !editingMessage && <section aria-label="Stickers and GIFs"
                    className="absolute bottom-full left-0 z-50 w-80 max-w-full rounded-xl bg-[#17243e] text-white p-3 shadow-xl">
                    <div className="flex gap-2 mb-2">
                        <input autoFocus aria-label="Search stickers and GIFs" placeholder="Try love, cool or GIF"
                            className="min-w-0 flex-1 rounded bg-black/25 px-2 py-1 text-sm" value={searchPack}
                            onKeyDown={e=>{if(e.key==='Escape') setSearchPack(null);}}
                            onChange={e=>setSearchPack(e.target.value)}/>
                        <button type="button" onClick={()=>setSearchPack(null)}>Close</button>
                    </div>
                    {draftUser && <div className="flex gap-2 mb-2 text-xs" title="Kept until page reload">
                        {(['All','Favorites','Recent'] as const).map(name=>
                            <button key={name} type="button" aria-pressed={shelf===name}
                                className="rounded px-2 py-1 aria-pressed:bg-sky-700"
                                onClick={()=>setShelf(name)}>{name}</button>)}
                    </div>}
                    <div className="grid grid-cols-3 gap-1 max-h-[40vh] overflow-auto">
                        {results.map(r=><div key={r.id} className="relative">
                            <button type="button" className="rounded-lg hover:bg-white/10 p-1 text-xs"
                                onClick={()=>{
                                    if (!window.confirm('Send '+r.label+'? This image will be uploaded without end-to-end encryption.')) return;
                                    const bytes = Uint8Array.from(atob(r.data), c=>c.charCodeAt(0));
                                    library.select(r.id);
                                    setSearchPack(null);
                                    void uploadAttachment(new File([bytes],r.id,{type:r.mime}));
                                }}>
                                <img src={'data:'+r.mime+';base64,'+r.data} alt="" width={80} height={80}/>{r.label}
                            </button>
                            {draftUser && <button type="button" aria-label={'Favorite '+r.label}
                                aria-pressed={library.saved(r.id)} className="absolute right-0 top-0 bg-slate-900 rounded-full w-7 h-7 text-yellow-300"
                                onClick={()=>{library.toggle(r.id); refreshShelf(n=>n+1);}}>
                                {library.saved(r.id) ? '★' : '☆'}
                            </button>}
                        </div>)}
                    </div>
                    {!results.length && <p>No matching stickers or GIFs</p>}
                </section>}
                {sketch && !editingMessage && <SketchEditor key={JSON.stringify([draftUser,chatId,replyToMessage?.id])}
                    base={replyToMessage?.expires_at ? undefined : replyToMessage?.content_text}
                    send={async body=>onSendMessage(body,replyToMessage?.id)} close={()=>setSketch(false)} />}
                {expense && !editingMessage && <SplitExpense key={JSON.stringify([chatId,draftUser])}
                    close={()=>setExpense(false)} insert={value=>{
                        if (text.length+value.length+(text ? 1 : 0)>10000) {
                            window.alert('Shorten the draft before adding this split.');
                            return;
                        }
                        setText(previous=>previous ? previous+'\n'+value : value);
                        setExpense(false);
                        inputRef.current?.focus();
                    }}/>}
                {showAttachMenu && (
                    <div className="absolute bottom-16 left-10 z-20 p-2 bg-[#1e2a38] border border-[rgba(255,255,255,0.1)] rounded-2xl shadow-2xl space-y-1 w-48 max-h-[55dvh] overflow-y-auto">
                        {!editingMessage && <button type="button" className="w-full p-2 text-xs text-left hover:bg-white/10 rounded-xl"
                            onClick={()=>{setShowAttachMenu(false);setExpense(true);}}>Split an expense</button>}
                        {!editingMessage && <button type="button" className="w-full p-2 text-xs text-left hover:bg-white/10 rounded-xl"
                            onClick={()=>{setShowAttachMenu(false);setSketch(true);}}>Sketch</button>}
                        <button
                            onClick={() => photoInputRef.current?.click()}
                            className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                        >
                            <Image className="w-4 h-4 text-[#3fc5f0]" />
                            <span>Photo or Video</span>
                        </button>
                        {!editingMessage && <button type="button" disabled={isUploading || isVoiceRecording}
                            onClick={()=>{setShowAttachMenu(false); setShelf('All'); setSearchPack('');}}
                            className="w-full px-3 py-2 text-left text-xs text-white hover:bg-[#2b5278] rounded-xl">
                            Stickers and GIFs
                        </button>}
                        {!editingMessage && <button type="button" disabled={locating} onClick={addLocation}
                            className="w-full px-3 py-2 text-left text-xs text-white hover:bg-[#2b5278] rounded-xl">
                            Add current location to draft
                        </button>}
                        {typeof MediaRecorder !== 'undefined' && !editingMessage && <button
                            disabled={!!retryNote || isUploading || isVoiceRecording}
                            onClick={() => {setShowAttachMenu(false); setVideoNote(true);}}
                            className="w-full px-3 py-2 text-left text-xs text-white hover:bg-[#2b5278] rounded-xl">
                            Record video note
                        </button>}
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                        >
                            <FileText className="w-4 h-4 text-amber-400" />
                            <span>Document / File · up to 2 GiB</span>
                        </button>
                        <button
                            onClick={() => {
                                // The trigger **replaces** the composer rather than
                                // being appended to it: the trigger is recognised
                                // at the start of a message, so a marker in the
                                // middle of a sentence was never a trigger at all
                                // — the button inserted a question nothing
                                // answered. The phone does the same.
                                setText('🤖 @ai summarize this thread');
                                setShowAttachMenu(false);
                            }}
                            className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                        >
                            <Sparkles className="w-4 h-4 text-[#3fc5f0]" />
                            <span>Ask Aether AI</span>
                        </button>
                    </div>
                )}

                {/* Main Floating Input Bar */}
                {isVoiceRecording ? (
                    <VoiceRecorder
                        onCancel={() => setIsVoiceRecording(false)}
                        onRecordingComplete={handleSendVoiceNote}
                    />
                ) : (
                    <div className="flex items-center gap-0.5 sm:gap-2 bg-[#17212b] border border-[rgba(255,255,255,0.08)] rounded-2xl p-1.5 shadow-lg">
                        <button
                            onClick={() => {
                                setShowEmojiPicker(!showEmojiPicker);
                                setShowAttachMenu(false);
                            }}
                            className={`p-2.5 rounded-xl transition-all ${
                                showEmojiPicker
                                    ? 'text-[#3fc5f0] bg-[#242f3d]'
                                    : 'text-[#7f91a4] hover:text-white hover:bg-[#242f3d]'
                            }`}
                            title="Emojis"
                        >
                            <Smile className="w-5 h-5" />
                        </button>

                        <button
                            onClick={() => {
                                setShowAttachMenu(!showAttachMenu);
                                setShowEmojiPicker(false);
                            }}
                            className={`p-2.5 rounded-xl transition-all ${
                                showAttachMenu
                                    ? 'text-[#3fc5f0] bg-[#242f3d]'
                                    : 'text-[#7f91a4] hover:text-white hover:bg-[#242f3d]'
                            }`}
                            title="Attach file, image, or AI copilot"
                        >
                            <Paperclip className="w-5 h-5" />
                        </button>

                        {/* Input box */}
                        <textarea
                            readOnly={savingEdit}
                            ref={inputRef}
                            rows={1}
                            value={text}
                            onChange={handleInputChange}
                            onKeyDown={handleKeyDown}
                            placeholder={
                                editingMessage
                                    ? 'Edit your message...'
                                    : isUploading
                                      ? 'Uploading media...'
                                      : 'Write a message...'
                            }
                            aria-label={editingMessage ? "Edit message" : "Write a message"}
                            className="min-w-0 flex-1 px-1 sm:px-3 py-2 bg-transparent text-white text-sm placeholder-[#aabed1] focus:outline-none resize-none max-h-40 overflow-y-auto"
                        />

                        {/* Action button */}
                        {text.trim() && onScheduleMessage && !editingMessage && (
                            <button
                                onClick={() => {
                                    setShowSchedulePicker(!showSchedulePicker);
                                    setShowEmojiPicker(false);
                                    setShowAttachMenu(false);
                                }}
                                className={`p-2.5 rounded-xl transition-all flex-shrink-0 ${
                                    showSchedulePicker
                                        ? 'text-[#3fc5f0] bg-[#242f3d]'
                                        : 'text-[#7f91a4] hover:text-white hover:bg-[#242f3d]'
                                }`}
                                title="Schedule Message"
                            >
                                <Clock className="w-5 h-5" />
                            </button>
                        )}
                        {text.trim() ? (
                            <button
                                onClick={() => void handleSend()}
                                className="p-2.5 bg-[#2f88ff] hover:bg-[#2575dc] text-white rounded-xl shadow-md shadow-[#2f88ff]/30 transition-transform active:scale-95 flex-shrink-0"
                                title={editingMessage ? 'Save Edit' : 'Send Message (Enter)'}
                            >
                                {editingMessage ? (
                                    <Check className="w-5 h-5" />
                                ) : (
                                    <Send className="w-5 h-5" />
                                )}
                            </button>
                        ) : (
                            <button
                                onClick={() => setIsVoiceRecording(true)}
                                className="p-2.5 text-[#7f91a4] hover:text-[#3fc5f0] hover:bg-[#242f3d] rounded-xl transition-colors flex-shrink-0"
                                title="Record Voice Note"
                            >
                                <Mic className="w-5 h-5" />
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};
