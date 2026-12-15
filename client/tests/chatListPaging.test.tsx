import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

/**
 * The chat list is paged — and every part of that has to hold.
 *
 * The browser used to download **every** conversation of the account and open
 * the sealed preview of each one before it could show the sidebar. It now
 * holds one page and asks for the next one when the reader wants more, which
 * moves three things onto the server:
 *
 * - the **filter** (Direct / Groups / Channels / Unread), because a paged list
 *   can only be filtered over the rows the client happens to hold;
 * - the **search**, for the same reason;
 * - the **unread badge**, because it counts the unread messages of every
 *   conversation of the account and cannot be computed from one page.
 *
 * These checks drive the real API service, the real sidebar and the real
 * realtime hook — not a copy of them.
 */

import React, { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiService } from '../src/services/api';
import { ChatList } from '../src/components/ChatList';
import { useRealtimeSubscriptions } from '../src/hooks/useRealtimeSubscriptions';
import { wsClient } from '../src/services/ws';
import type { Chat, Message, SmartRepliesAnswer, User } from '../src/types/index';

// The realtime hook caches every inbound message in the offline store. The
// test setup keeps IndexedDB out of the way (it throws when a code path that
// is supposed to be database-free reaches it), so the cache write is stubbed
// out — the checks below are about the badge and the list, not about the
// local cache.
vi.mock('../src/services/storage', () => ({
    offlineStorage: {
        saveMessageLocally: vi.fn(async () => {}),
    },
}));

const USER = {
    id: 'usr_alice_001',
    username: 'alice',
    display_name: 'Alice',
    created_at: '2026-01-01 00:00:00',
} as unknown as User;

function chat(id: string, extra: Partial<Chat> = {}): Chat {
    return {
        id,
        type: 'DIRECT',
        title: id,
        is_e2ee: false,
        created_at: '2026-01-01 00:00:00',
        updated_at: '2026-01-01 00:00:00',
        unread_count: 0,
        ...extra,
    } as Chat;
}

/** Capture the URLs the API service asks for. */
async function withFetchStub(
    responder: (url: string) => unknown,
    body: (urls: string[]) => Promise<void> | void
): Promise<string[]> {
    const urls: string[] = [];
    const original = globalThis.fetch;
    (globalThis as unknown as { fetch: unknown }).fetch = (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        return Promise.resolve({
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => responder(url),
        } as unknown as Response);
    };
    try {
        await body(urls);
    } finally {
        (globalThis as unknown as { fetch: unknown }).fetch = original;
    }
    return urls;
}

describe('the paged chat list — the API service', () => {
    it('asks the server for one page and hands back the cursor', async () => {
        const urls = await withFetchStub(
            () => ({
                chats: [chat('chat_1')],
                total: 120,
                has_more: true,
                next_cursor: 'cursor-abc',
                unread_total: 7,
            }),
            async () => {
                const page = await ApiService.getChatsPage({ limit: 4, filter: 'groups' });
                expect(page.total).toBe(120);
                expect(page.has_more).toBe(true);
                expect(page.next_cursor).toBe('cursor-abc');
                expect(page.unread_total).toBe(7);
                expect(page.chats).toHaveLength(1);
            }
        );

        expect(urls).toHaveLength(1);
        expect(urls[0]).toContain('/chats?');
        expect(urls[0]).toContain('limit=4');
        expect(urls[0]).toContain('filter=groups');
    });

    it('sends the cursor back to the server untouched', async () => {
        const urls = await withFetchStub(
            () => ({ chats: [], total: 0, has_more: false, next_cursor: null, unread_total: 0 }),
            async () => {
                await ApiService.getChatsPage({ limit: 4, cursor: 'a b/c+' });
            }
        );

        expect(urls[0]).toContain('cursor=a+b%2Fc%2B');
        // The client must not build a cursor: the token encodes the server's
        // real ordering key, `updated_at` *and* the id tie-break.
        expect(urls[0]).not.toContain('offset=');
    });

    it('leaves the filter out when it is "all"', async () => {
        const urls = await withFetchStub(
            () => ({ chats: [], total: 0, has_more: false, next_cursor: null, unread_total: 0 }),
            async () => {
                await ApiService.getChatsPage({ limit: 4, filter: 'all' });
            }
        );

        expect(urls[0]).not.toContain('filter=');
    });

    it('searches on the server', async () => {
        const urls = await withFetchStub(
            () => ({ chats: [chat('chat_2')] }),
            async () => {
                const result = await ApiService.searchChats('hello world');
                expect(result.chats).toHaveLength(1);
            }
        );

        expect(urls[0]).toContain('/chats/search?q=hello%20world');
    });

    it('does not search for an empty query', async () => {
        const urls = await withFetchStub(
            () => ({ chats: [] }),
            async () => {
                const result = await ApiService.searchChats('   ');
                expect(result.chats).toHaveLength(0);
            }
        );

        expect(urls).toHaveLength(0);
    });

    it('reads one conversation on its own', async () => {
        const urls = await withFetchStub(
            () => ({ chat: chat('chat_3') }),
            async () => {
                const result = await ApiService.getChat('chat_3');
                expect(result.chat?.id).toBe('chat_3');
            }
        );

        expect(urls[0]).toContain('/chats/chat_3');
    });
});

describe('the paged chat list — the sidebar', () => {
    let root: Root;
    let container: HTMLElement;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        document.body.innerHTML = '';
    });

    async function render(props: {
        chats?: Chat[];
        hasMore?: boolean;
        loadingMore?: boolean;
        filter?: 'all' | 'direct' | 'groups' | 'channels' | 'unread';
        search?: string;
        onFilterChange?: (filter: 'all' | 'direct' | 'groups' | 'channels' | 'unread') => void;
        onSearchChange?: (query: string) => void;
        onLoadMore?: () => void;
    }) {
        await act(async () => {
            root.render(
                <ChatList
                    currentUser={USER}
                    chats={props.chats ?? [chat('chat_1')]}
                    activeChatId={null}
                    onSelectChat={() => {}}
                    onNewChat={() => {}}
                    onNewGroup={() => {}}
                    onOpenSettings={() => {}}
                    onOpenSearch={() => {}}
                    onSwitchAccount={() => {}}
                    onLogout={() => {}}
                    onlineUserIds={new Set()}
                    typingUsers={new Map()}
                    filter={props.filter ?? 'all'}
                    onFilterChange={props.onFilterChange ?? (() => {})}
                    search={props.search ?? ''}
                    onSearchChange={props.onSearchChange ?? (() => {})}
                    hasMore={props.hasMore ?? false}
                    loadingMore={props.loadingMore ?? false}
                    onLoadMore={props.onLoadMore ?? (() => {})}
                />
            );
        });
    }

    it('offers the next page only when the server has one', async () => {
        await render({ hasMore: true });
        expect(container.querySelector('[data-testid="load-more-chats"]')).not.toBeNull();

        await render({ hasMore: false });
        expect(container.querySelector('[data-testid="load-more-chats"]')).toBeNull();
    });

    it('asks for the next page when the reader taps', async () => {
        const calls: string[] = [];
        await render({ hasMore: true, onLoadMore: () => calls.push('more') });

        await act(async () => {
            (container.querySelector('[data-testid="load-more-chats"]') as HTMLButtonElement).click();
        });

        expect(calls).toEqual(['more']);
    });

    it('does not ask twice while a page is on its way', async () => {
        const calls: string[] = [];
        await render({
            hasMore: true,
            loadingMore: true,
            onLoadMore: () => calls.push('more'),
        });

        const button = container.querySelector(
            '[data-testid="load-more-chats"]'
        ) as HTMLButtonElement;
        expect(button.disabled).toBe(true);

        await act(async () => {
            button.click();
        });

        expect(calls).toEqual([]);
    });

    it('hides the next page while a search is running', async () => {
        await render({ hasMore: true, search: 'alice' });
        expect(container.querySelector('[data-testid="load-more-chats"]')).toBeNull();
    });

    it('leaves the filter to the server', async () => {
        const calls: string[] = [];
        await render({
            filter: 'all',
            onFilterChange: (filter) => calls.push(filter),
        });

        const direct = Array.from(container.querySelectorAll('button')).find(
            (b) => b.textContent?.trim() === 'Direct'
        ) as HTMLButtonElement;
        expect(direct).toBeTruthy();

        await act(async () => {
            direct.click();
        });

        expect(calls).toEqual(['direct']);
    });

    it('leaves the search to the server', async () => {
        const calls: string[] = [];
        await render({
            search: '',
            onSearchChange: (query) => calls.push(query),
        });

        const input = container.querySelector('input[type="text"]') as HTMLInputElement;
        expect(input).toBeTruthy();

        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(
                window.HTMLInputElement.prototype,
                'value'
            )?.set;
            setter?.call(input, 'ali');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });

        expect(calls).toEqual(['ali']);
    });

    it('shows the rows it is given — the parent owns the list', async () => {
        await render({ chats: [chat('chat_1'), chat('chat_2')] });
        expect(container.textContent).toContain('chat_1');
        expect(container.textContent).toContain('chat_2');
    });

    it('says so when a search matches nothing', async () => {
        await render({ chats: [], search: 'nothing' });
        expect(container.textContent).toContain('No conversations match that search');
    });
});

describe('the paged chat list — the unread badge', () => {
    let root: Root;
    let host: HTMLElement;

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        document.body.innerHTML = '';
    });

    /**
     * Mount the production realtime hook and report what it did.
     *
     * The badge counts the unread messages of **every** conversation of the
     * account, so it cannot be computed from the rows in hand. The server
     * answers with the real number on every list read; the hook reports what
     * happened in between.
     */
    function mountHook(options: {
        activeChatId?: string | null;
        knownChatIds?: string[];
        onUnreadDelta?: (delta: number) => void;
        refreshChats?: () => void;
    }) {
        const deltas: number[] = [];
        let refreshes = 0;

        function Harness() {
            const [chats, setChats] = useState([chat('chat_loaded')] as Chat[]);
            const [, setSmartReplies] = useState<SmartRepliesAnswer>({
                replies: [],
                reason: 'unknown',
            });
            const [, setTypingUsers] = useState(new Map<string, string>());
            const [, setOnlineUserIds] = useState(new Set<string>());
            const [, setMessages] = useState<Message[]>([]);
            const [, setActiveCall] = useState<any>(null);
            const [, setCallSummaryData] = useState<any>(null);
            const [, setTransportMode] = useState<any>('CLOUD');

            useRealtimeSubscriptions({
                enabled: true,
                activeChatRef: useRef(options.activeChatId ?? null),
                chatsRef: useRef(chats),
                activeCallRef: useRef(null),
                currentUserIdRef: useRef('usr_alice_001'),
                setMessages,
                setChats,
                setSmartReplies,
                setTypingUsers,
                setOnlineUserIds,
                setActiveCall,
                setCallSummaryData,
                setTransportMode,
                refreshChats: () => {
                    refreshes++;
                    options.refreshChats?.();
                },
                onUnreadDelta: (delta) => {
                    deltas.push(delta);
                    options.onUnreadDelta?.(delta);
                },
                isKnownChat: (chatId) => (options.knownChatIds ?? []).includes(chatId),
            });

            return null;
        }

        act(() => {
            root.render(<Harness />);
        });

        // The handler is asynchronous (it opens the body before it counts the
        // message), so the emitted frame is awaited — otherwise the badge has
        // not moved yet when the check looks at it.
        const emit = async (type: string, payload: any) => {
            const pending: Promise<unknown>[] = [];
            await act(async () => {
                for (const callback of (wsClient as any).listeners.get(type) ?? []) {
                    pending.push(Promise.resolve(callback(payload, { type, payload })));
                }
                await Promise.all(pending);
            });
        };

        return { emit, deltas, refreshCount: () => refreshes };
    }

    function incoming(chatId: string, senderId = 'usr_bob_002'): any {
        return {
            message: {
                id: `msg_${chatId}_${Math.random().toString(36).slice(2)}`,
                chat_id: chatId,
                sender_id: senderId,
                type: 'TEXT',
                content_text: 'hello',
                created_at: '2026-01-01 00:00:01',
                status: 'SENT',
            } as unknown as Message,
            chat_id: chatId,
        };
    }

    it('does not move the badge for a message in the open conversation', async () => {
        const harness = mountHook({ activeChatId: 'chat_loaded' });
        await harness.emit('chat:new_message', incoming('chat_loaded'));
        expect(harness.deltas).toEqual([]);
    });

    it('moves the badge for a message in another conversation', async () => {
        const harness = mountHook({ activeChatId: null });
        await harness.emit('chat:new_message', incoming('chat_loaded'));
        expect(harness.deltas).toEqual([1]);
    });

    it('counts a replay once and still counts the next message in the same chat', async () => {
        const harness = mountHook({ activeChatId: null });
        const frame = incoming('chat_loaded');
        await harness.emit('chat:new_message', frame);
        await harness.emit('chat:new_message', { ...frame, message: { ...frame.message } });
        expect(harness.deltas).toEqual([1]);
        await harness.emit('chat:new_message', incoming('chat_loaded'));
        expect(harness.deltas).toEqual([1, 1]);
    });

    it('does not move the badge for the account’s own message', async () => {
        const harness = mountHook({ activeChatId: null });
        await harness.emit('chat:new_message', incoming('chat_loaded', 'usr_alice_001'));
        expect(harness.deltas).toEqual([]);
    });

    it('moves the badge for a conversation beyond the loaded window', async () => {
        const harness = mountHook({ activeChatId: null, knownChatIds: ['chat_loaded'] });
        await harness.emit('chat:new_message', incoming('chat_beyond'));
        expect(harness.deltas).toEqual([1]);
    });

    it('does not refresh the list for a conversation beyond the loaded window', async () => {
        // The list is paged: a refresh re-reads the same pages, so it cannot
        // bring a conversation that sits beyond them into the list. Refreshing
        // anyway would be a request per message for nothing.
        //
        // The conversation is one the account has **seen** before (it was on
        // an earlier page), so the client knows it exists — it just does not
        // hold the row any more.
        const harness = mountHook({
            activeChatId: null,
            knownChatIds: ['chat_loaded', 'chat_beyond'],
        });
        await harness.emit('chat:new_message', incoming('chat_beyond'));
        expect(harness.refreshCount()).toBe(0);
    });

    it('refreshes the list for a conversation the account has never seen', async () => {
        const harness = mountHook({ activeChatId: null, knownChatIds: ['chat_loaded'] });
        await harness.emit('chat:new_message', incoming('chat_brand_new'));
        expect(harness.refreshCount()).toBe(1);
    });
});
