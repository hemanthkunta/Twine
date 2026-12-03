import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

/**
 * The browser could only ever show the newest 50 messages of a conversation.
 *
 * The backend hands out an opaque cursor for the page *before* the one the
 * client holds; the browser never asked for it, so a chat with more than 50
 * messages simply ended there. These checks pin down the contract:
 *
 *  - the cursor is passed back **verbatim** (the browser must not build one:
 *    the token encodes the server's real ordering key, `created_at` *and* the
 *    rowid tie-break, and a browser-built cursor skips messages that share a
 *    second),
 *  - the reader can ask for the older page,
 *  - the "load older" affordance is only there when there is something older,
 *    and it does not fire twice while a page is on its way.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiService } from '../src/services/api';
import { MessageArea } from '../src/components/MessageArea';
import type { Message, User } from '../src/types/index';

const USER: User = {
    id: 'usr_alice_001',
    username: 'alice',
    display_name: 'Alice',
    created_at: '2026-01-01 00:00:00',
} as unknown as User;

function message(id: string, createdAt: string): Message {
    return {
        id,
        chat_id: 'chat_group_001',
        sender_id: 'usr_alice_001',
        type: 'TEXT',
        content_text: id,
        created_at: createdAt,
        status: 'SENT',
        sender: { id: 'usr_alice_001', username: 'alice', display_name: 'Alice' },
    } as unknown as Message;
}

describe('browser history paging', () => {
    let root: Root;
    let container: HTMLElement;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        vi.clearAllMocks();
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        document.body.innerHTML = '';
    });

    async function render(props: {
        messages: Message[];
        hasOlder: boolean;
        onLoadOlder?: () => Promise<void> | void;
    }) {
        await act(async () => {
            root.render(
                <MessageArea
                    messages={props.messages}
                    currentUser={USER}
                    onReply={() => {}}
                    onEdit={() => {}}
                    onDelete={() => {}}
                    onReact={() => {}}
                    onPin={() => {}}
                    hasOlder={props.hasOlder}
                    onLoadOlder={props.onLoadOlder}
                />
            );
        });
    }

    it('asks the server for the page before the one on screen, cursor and all', async () => {
        const calls: string[] = [];
        const original = globalThis.fetch;
        // The API service builds the URL itself; the check is that the cursor
        // travels encoded and untouched.
        (globalThis as unknown as { fetch: unknown }).fetch = (
            input: RequestInfo | URL
        ) => {
            calls.push(String(input));
            return Promise.resolve({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({ messages: [], has_more: false, next_cursor: null }),
            } as unknown as Response);
        };
        try {
            await ApiService.getMessagePage('chat_group_001', 50, 'c ursor/+');
        } finally {
            (globalThis as unknown as { fetch: unknown }).fetch = original;
        }
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain(
            '/chats/chat_group_001/messages?limit=50&cursor=c%20ursor%2F%2B'
        );
    });

    it('offers the older history and asks for it when the reader taps', async () => {
        const calls: string[] = [];
        await render({
            messages: [message('msg_3', '2026-01-01 00:00:03')],
            hasOlder: true,
            onLoadOlder: () => {
                calls.push('load');
            },
        });

        const button = container.querySelector('[data-testid="load-older-messages"]');
        expect(button).not.toBeNull();

        await act(async () => {
            (button as HTMLButtonElement).click();
        });

        expect(calls).toEqual(['load']);
    });

    it('does not offer the older history when there is none', async () => {
        await render({
            messages: [message('msg_3', '2026-01-01 00:00:03')],
            hasOlder: false,
        });

        expect(container.querySelector('[data-testid="load-older-messages"]')).toBeNull();
    });

    it('does not ask for an older page while one is on its way', async () => {
        let calls = 0;
        let release: (() => void) | null = null;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });

        await render({
            messages: [message('msg_3', '2026-01-01 00:00:03')],
            hasOlder: true,
            onLoadOlder: async () => {
                calls++;
                await pending;
            },
        });

        const button = container.querySelector(
            '[data-testid="load-older-messages"]'
        ) as HTMLButtonElement;

        await act(async () => {
            button.click();
        });
        await act(async () => {
            button.click();
        });

        expect(calls).toBe(1);

        await act(async () => {
            release?.();
            await pending;
        });
    });
});
