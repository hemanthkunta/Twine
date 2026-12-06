import React, { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useRealtimeSubscriptions } from '../src/hooks/useRealtimeSubscriptions';
import { wsClient } from '../src/services/ws';
import type { Chat, Message, SmartRepliesAnswer } from '../src/types';

/**
 * The browser's half of the roster and removal frames.
 *
 * `chat:updated` carries the new member list after every administration
 * action. The browser applied it to the chat list's `member_count`; the
 * phone did not, so the two clients disagreed about what the frame meant.
 *
 * `chat:removed` tells the account that it is no longer in a chat. It is the
 * other half of the protocol: the roster frame only reaches the members who
 * are **still** in the chat, so without this frame a removed member kept a
 * conversation in their chat list that they could no longer open.
 *
 * The harness mounts the production hook with synthetic transport events, so
 * the checks are about the real handler and not about a copy of it.
 */
export async function runChatFrameChecks() {
    const passed: string[] = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    let state: { chats: Chat[]; messages: Message[] };

    const group = { id: 'chat_group_1', member_count: 2 } as Chat;
    const other = { id: 'chat_group_2', member_count: 5 } as Chat;
    const openMessage = {
        id: 'm1',
        chat_id: 'chat_group_1',
        status: 'SENT',
    } as Message;

    function Harness() {
        const [chats, setChats] = useState([group, other] as Chat[]);
        const [typing, setTypingUsers] = useState(new Map<string, string>());
        const [messages, setMessages] = useState<Message[]>([openMessage]);
        const [, setSmartReplies] = useState<SmartRepliesAnswer>({ replies: [], reason: 'unknown' });
        const [, setOnlineUserIds] = useState(new Set<string>());
        const [, setActiveCall] = useState<any>(null);
        const [, setCallSummaryData] = useState<any>(null);
        const [, setTransportMode] = useState<any>('CLOUD');

        useRealtimeSubscriptions({
            enabled: true,
            activeChatRef: useRef('chat_group_1'),
            chatsRef: useRef(chats),
            activeCallRef: useRef(null),
            currentUserIdRef: useRef('self'),
            setMessages,
            setChats,
            setSmartReplies,
            setTypingUsers,
            setOnlineUserIds,
            setActiveCall,
            setCallSummaryData,
            setTransportMode,
            refreshChats: () => {},
        });

        state = { chats, messages };
        return null;
    }

    const check = (name: string, value: boolean) => {
        if (!value) throw new Error(name);
        passed.push(name);
    };

    const emit = (type: string, payload: any) =>
        act(() => {
            for (const callback of (wsClient as any).listeners.get(type) ?? []) {
                callback(payload, { type, payload });
            }
        });

    try {
        act(() => {
            root.render(<Harness />);
        });

        // --- the roster frame ------------------------------------------------
        emit('chat:updated', {
            chat_id: 'chat_group_1',
            members: [
                { user_id: 'a' },
                { user_id: 'b' },
                { user_id: 'c' },
            ],
        });
        check(
            'roster frame updates the member count',
            state!.chats.find((c) => c.id === 'chat_group_1')?.member_count === 3
        );
        check(
            'roster frame leaves the other chats alone',
            state!.chats.find((c) => c.id === 'chat_group_2')?.member_count === 5
        );

        emit('chat:updated', {
            chat_id: 'chat_group_1',
            disappearing_ttl_seconds: 3600,
        });
        check(
            'roster frame carries the disappearing timer',
            state!.chats.find((c) => c.id === 'chat_group_1')?.disappearing_ttl_seconds === 3600
        );

        emit('chat:updated', { chat_id: 'chat_group_1' });
        check(
            'an empty roster frame changes nothing',
            state!.chats.find((c) => c.id === 'chat_group_1')?.member_count === 3
        );

        // --- the removal frame ----------------------------------------------
        emit('chat:removed', {
            chat_id: 'chat_group_2',
            reason: 'removed',
        });
        check(
            'the removed conversation leaves the chat list',
            state!.chats.map((c) => c.id).join(',') === 'chat_group_1'
        );

        // The open conversation is the one that was removed.
        emit('chat:removed', {
            chat_id: 'chat_group_1',
            reason: 'removed',
        });
        check('the removed conversation is gone', state!.chats.length === 0);
        check('the open conversation is cleared', state!.messages.length === 0);

        return passed;
    } finally {
        act(() => {
            root.unmount();
        });
        document.body.removeChild(host);
    }
}
