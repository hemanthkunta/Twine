import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiService } from '../src/services/api';
import { AIAssistantBar } from '../src/components/AIAssistantBar';

/**
 * The quick replies and **the reason** the list is what it is.
 *
 * An empty list of suggestions has more than one cause, and only one of them
 * is "the server cannot read this conversation". The bar used to guess from
 * the chat's own encryption flag — a fact about the client's send path, not
 * about what the server can read — and told the user that the server could
 * not read a conversation it reads perfectly well. On the phone that showed
 * up as a conversation whose summary listed a dozen readable messages and
 * whose reply bar claimed the server could not read it.
 *
 * The server says why now, and these checks pin the two halves of that:
 *
 *  - the client reads the reason the server sent, and refuses an answer that
 *    is not the promised shape rather than inventing a reason,
 *  - the bar's caption is true in every case, and an unknown reason claims
 *    nothing at all.
 */

function jsonResponse(body: unknown, status = 200): Response {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => body,
        text: async () => JSON.stringify(body),
    } as unknown as Response;
}

describe('browser smart replies', () => {
    let root: Root;
    let container: HTMLElement;
    const fetchMock = vi.fn();

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        document.body.innerHTML = '';
        vi.unstubAllGlobals();
    });

    it('shows local excerpts without making a network request', async () => {
        const local = {summary:'Latest · Offline',keyPoints:['Offline'],actionItems:[],replies:['Thanks']};
        await act(async () => {
            root.render(<AIAssistantBar chatId="private" smartReplies={[]} local={local} onSelectReply={vi.fn()} />);
        });
        await act(async () => {
            Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Summarize')!.click();
        });
        expect(container.textContent).toContain('Latest · Offline');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reads the suggestions and the reason the server sent', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse({ replies: ['Sounds good', 'On it'], reason: 'available' })
        );

        const answer = await ApiService.getSmartReplies('chat_1');

        expect(answer.replies).toEqual(['Sounds good', 'On it']);
        expect(answer.reason).toBe('available');
    });

    it('refuses an answer that is not the promised shape', async () => {
        // A bare array (the shape the route used to answer) carries no
        // reason, so the client must not make one up.
        fetchMock.mockResolvedValue(jsonResponse(['Sounds good']));

        await expect(ApiService.getSmartReplies('chat_1')).rejects.toThrow();

        fetchMock.mockResolvedValue(jsonResponse({ replies: 'not a list', reason: 'available' }));

        await expect(ApiService.getSmartReplies('chat_1')).rejects.toThrow();

        fetchMock.mockResolvedValue(jsonResponse({ replies: ['ok'] }));

        await expect(ApiService.getSmartReplies('chat_1')).rejects.toThrow();
    });

    it('shows the suggestions the server sent', async () => {
        await act(async () => {
            root.render(
                <AIAssistantBar
                    chatId="chat_1"
                    smartReplies={['Sounds good', 'On it']}
                    onSelectReply={() => {}}
                    reason="available"
                />
            );
        });

        expect(container.textContent).toContain('Sounds good');
        expect(container.textContent).toContain('On it');
        expect(container.textContent).not.toContain('No suggestions');
    });

    it('explains an empty list with the reason the server gave', async () => {
        const captions: Record<string, string> = {
            unreadable: 'the server cannot read this conversation',
            own_message: 'the last message is yours',
            no_human_message: 'nobody has said anything yet',
            no_messages: 'there is nothing here yet',
            unknown: 'No suggestions for now.',
        };

        for (const [reason, caption] of Object.entries(captions)) {
            const host = document.createElement('div');
            document.body.appendChild(host);
            const barRoot = createRoot(host);

            await act(async () => {
                barRoot.render(
                    <AIAssistantBar
                        chatId="chat_1"
                        smartReplies={[]}
                        onSelectReply={() => {}}
                        reason={reason as never}
                    />
                );
            });

            expect(host.textContent).toContain(caption);

            // Only the `unreadable` case may claim the server cannot read the
            // conversation. Every other case is a different truth, and the
            // old blanket claim was the falsehood this suite is about.
            if (reason !== 'unreadable') {
                expect(host.textContent).not.toContain('cannot read this conversation');
            }

            await act(async () => {
                barRoot.unmount();
            });
            host.remove();
        }
    });
});
