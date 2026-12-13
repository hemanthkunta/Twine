import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

/**
 * The browser's moderation half: bans and the moderator's message removal.
 *
 * The backend already served the ban routes and already let an owner or an
 * admin remove somebody else's message over the existing `chat:delete_message`
 * frame — but the browser offered neither, so the moderation feature was
 * "known-incomplete" on the desktop client.
 *
 * These checks drive the real components against a mocked API service and pin
 * down the rules the components claim to enforce. They are the *client's* half
 * of the contract: the backend has the last word (see
 * `backend/src/test/chat_moderation.test.ts`), and the client refuses the
 * actions the backend would refuse anyway, so the user gets an answer without
 * a round trip.
 */

vi.mock('../src/services/api', () => ({
    ApiService: {
        groupSlowMode: vi.fn(async () => ({ seconds: 0 })),
        getChatMembers: vi.fn(),
        addChatMembers: vi.fn(),
        removeChatMember: vi.fn(),
        setChatMemberRole: vi.fn(),
        leaveChat: vi.fn(),
        getChatBans: vi.fn(),
        banChatMember: vi.fn(),
        unbanChatMember: vi.fn(),
        searchUsers: vi.fn(),
        getToken: vi.fn(() => 'test-token'),
        getMediaUrl: vi.fn((path: string) => path),
    },
}));

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiService } from '../src/services/api';
import { GroupMembersModal } from '../src/components/GroupMembersModal';
import { MessageArea } from '../src/components/MessageArea';
import type { Chat, ChatBan, ChatMember, Message, User } from '../src/types/index';

const CHAT: Chat = {
    id: 'chat_group_001',
    type: 'GROUP',
    title: 'Core Dev Team',
    is_e2ee: true,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
};

function member(userId: string, displayName: string, role: ChatMember['role']): ChatMember {
    return {
        id: `m_${userId}`,
        chat_id: CHAT.id,
        user_id: userId,
        role,
        user: { id: userId, username: displayName.toLowerCase(), display_name: displayName },
    };
}

const OWNER = member('usr_owner', 'Olivia', 'OWNER');
const ADMIN = member('usr_admin', 'Adam', 'ADMIN');
const MEMBER = member('usr_member', 'Mia', 'MEMBER');

function ban(userId: string, displayName: string, reason?: string): ChatBan {
    return {
        id: `ban_${userId}`,
        chat_id: CHAT.id,
        user_id: userId,
        banned_by: 'usr_owner',
        reason: reason ?? null,
        created_at: '2026-01-02 00:00:00',
        user: { id: userId, username: displayName.toLowerCase(), display_name: displayName },
    };
}

const mocked = () => ({
    getChatMembers: vi.mocked(ApiService.getChatMembers),
    getChatBans: vi.mocked(ApiService.getChatBans),
    banChatMember: vi.mocked(ApiService.banChatMember),
    unbanChatMember: vi.mocked(ApiService.unbanChatMember),
    searchUsers: vi.mocked(ApiService.searchUsers),
});

/** A button by its `data-testid`. */
function byTestId(container: HTMLElement, testId: string): HTMLButtonElement | null {
    return container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement | null;
}

describe('browser moderation — bans', () => {
    let root: Root;
    let container: HTMLElement;
    let confirmSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        confirmSpy = vi.fn(() => true);
        (window as unknown as { confirm: unknown }).confirm = confirmSpy;
        vi.clearAllMocks();
        mocked().searchUsers.mockResolvedValue({ users: [] });
        mocked().getChatBans.mockResolvedValue({ bans: [] });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        document.body.innerHTML = '';
    });

    async function render(currentUserId: string, members: ChatMember[]) {
        mocked().getChatMembers.mockResolvedValue({ members });
        await act(async () => {
            root.render(
                <GroupMembersModal
                    chat={CHAT}
                    currentUserId={currentUserId}
                    onClose={() => {}}
                />
            );
        });
    }

    it('offers the ban to an owner and to an admin, but not to a plain member', async () => {
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);
        // Mia is a plain member: the owner may ban her.
        expect(byTestId(container, 'ban-member-usr_member')).not.toBeNull();
        // The owner may not be banned, and nobody bans themselves.
        expect(byTestId(container, 'ban-member-usr_owner')).toBeNull();

        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        await render('usr_admin', [OWNER, ADMIN, MEMBER]);
        // An admin may ban a plain member...
        expect(byTestId(container, 'ban-member-usr_member')).not.toBeNull();
        // ...but not another admin, and not the owner.
        expect(byTestId(container, 'ban-member-usr_admin')).toBeNull();
        expect(byTestId(container, 'ban-member-usr_owner')).toBeNull();

        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        await render('usr_member', [OWNER, ADMIN, MEMBER]);
        // A plain member gets no ban button at all.
        expect(byTestId(container, 'ban-member-usr_member')).toBeNull();
        expect(container.textContent).not.toContain('Banned');
    });

    it('bans a member through the ban route', async () => {
        mocked().banChatMember.mockResolvedValue({ ban: ban('usr_member', 'Mia'), bans: [] });
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            byTestId(container, 'ban-member-usr_member')!.click();
        });

        expect(confirmSpy).toHaveBeenCalled();
        expect(mocked().banChatMember).toHaveBeenCalledWith(CHAT.id, 'usr_member');
    });

    it('does not ban anybody when the confirmation is refused', async () => {
        confirmSpy.mockReturnValue(false);
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            byTestId(container, 'ban-member-usr_member')!.click();
        });

        expect(mocked().banChatMember).not.toHaveBeenCalled();
    });

    it("shows the server's reason when a ban is refused", async () => {
        mocked().banChatMember.mockRejectedValue(
            Object.assign(new Error('That person is already banned from this chat'), {
                code: 'ALREADY_BANNED',
            })
        );
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            byTestId(container, 'ban-member-usr_member')!.click();
        });

        expect(container.textContent).toContain('That person is already banned from this chat');
    });

    it('lists the banned people and lifts a ban', async () => {
        const banned = ban('usr_gone', 'Gina', 'spam');
        mocked().getChatBans.mockResolvedValue({ bans: [banned] });
        mocked().unbanChatMember.mockResolvedValue({ bans: [] });
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            byTestId(container, 'show-banned-people')!.click();
        });

        expect(container.textContent).toContain('Gina');
        expect(container.textContent).toContain('spam');

        await act(async () => {
            byTestId(container, 'unban-member-usr_gone')!.click();
        });

        expect(confirmSpy).toHaveBeenCalled();
        expect(mocked().unbanChatMember).toHaveBeenCalledWith(CHAT.id, 'usr_gone');
    });
});

describe('browser moderation — the moderator message removal', () => {
    let root: Root;
    let container: HTMLElement;

    const ALICE: User = {
        id: 'usr_alice_001',
        username: 'alice',
        display_name: 'Alice',
        created_at: '2026-01-01 00:00:00',
    } as unknown as User;

    /** A message somebody else sent. */
    function incomingMessage(id: string): Message {
        return {
            id,
            chat_id: CHAT.id,
            sender_id: 'usr_bob_002',
            type: 'TEXT',
            content_text: id,
            created_at: '2026-01-01 00:00:00',
            status: 'SENT',
            sender: { id: 'usr_bob_002', username: 'bob', display_name: 'Bob' },
        } as unknown as Message;
    }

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

    async function render(canModerate: boolean) {
        await act(async () => {
            root.render(
                <MessageArea
                    messages={[incomingMessage('msg_bob')]}
                    currentUser={ALICE}
                    onReply={() => {}}
                    onEdit={() => {}}
                    onDelete={() => {}}
                    onReact={() => {}}
                    onPin={() => {}}
                    canModerate={canModerate}
                />
            );
        });
    }

    it('offers a moderator the removal of somebody else’s message', async () => {
        await render(true);
        expect(byTestId(container, 'moderate-delete-message')).not.toBeNull();
    });

    it('withholds the removal from a plain member', async () => {
        await render(false);
        expect(byTestId(container, 'moderate-delete-message')).toBeNull();
    });
});
