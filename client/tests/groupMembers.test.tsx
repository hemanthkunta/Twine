import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

/**
 * The browser's group member management.
 *
 * The backend already served the four administration routes and the phone
 * already had a sheet for them, but the browser could only *read* the member
 * list — so "add somebody to my group", "remove somebody" and "make somebody
 * an admin" were impossible in the desktop client.
 *
 * These checks drive the real component against a mocked API service and pin
 * down the rules the component claims to enforce. They are the *client's* half
 * of the contract: the backend has the last word (see
 * `backend/src/test/chat_admin.test.ts`), and the component refuses the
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
        searchUsers: vi.fn(),
        getToken: vi.fn(() => 'test-token'),
        getMediaUrl: vi.fn((path: string) => path),
    },
}));

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiService } from '../src/services/api';
import { GroupMembersModal } from '../src/components/GroupMembersModal';
import type { Chat, ChatMember } from '../src/types/index';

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
const OTHER = member('usr_other', 'Omar', 'MEMBER');

const mocked = () => ({
    getChatMembers: vi.mocked(ApiService.getChatMembers),
    addChatMembers: vi.mocked(ApiService.addChatMembers),
    removeChatMember: vi.mocked(ApiService.removeChatMember),
    setChatMemberRole: vi.mocked(ApiService.setChatMemberRole),
    leaveChat: vi.mocked(ApiService.leaveChat),
    searchUsers: vi.mocked(ApiService.searchUsers),
});

/** Every button whose `title` matches, in document order. */
function buttonsByTitle(container: HTMLElement, title: string): HTMLButtonElement[] {
    return Array.from(container.querySelectorAll('button')).filter(
        (b) => b.getAttribute('title') === title
    ) as HTMLButtonElement[];
}

/** A button inside one member's row, found by the member's user id. */
function memberButton(
    container: HTMLElement,
    userId: string,
    title: string
): HTMLButtonElement {
    const row = container.querySelector(`[data-member-id="${userId}"]`);
    if (!row) throw new Error(`no row for ${userId}`);
    const match = Array.from(row.querySelectorAll('button')).find(
        (b) => b.getAttribute('title') === title
    );
    if (!match) throw new Error(`no "${title}" button for ${userId}`);
    return match as HTMLButtonElement;
}

function buttonByText(container: HTMLElement, label: string): HTMLButtonElement {
    const match = Array.from(container.querySelectorAll('button')).find((b) =>
        (b.textContent ?? '').includes(label)
    );
    if (!match) throw new Error(`button "${label}" not found`);
    return match as HTMLButtonElement;
}

describe('browser group member management', () => {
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

    it('lists the members with their roles', async () => {
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        expect(container.textContent).toContain('Olivia');
        expect(container.textContent).toContain('Adam');
        expect(container.textContent).toContain('Mia');
        expect(container.textContent).toContain('Owner');
        expect(container.textContent).toContain('Admin');
        expect(container.textContent).toContain('Member');
        expect(container.textContent).toContain('3 people');
    });

    it('gives an ordinary member no administration buttons, but a way to leave', async () => {
        await render('usr_member', [OWNER, ADMIN, MEMBER]);

        // No adding, no re-roling, no removing.
        expect(container.textContent).not.toContain('Add people');
        expect(buttonsByTitle(container, 'Make an admin')).toHaveLength(0);
        expect(buttonsByTitle(container, 'Remove the admin role')).toHaveLength(0);
        expect(buttonsByTitle(container, 'Remove from the chat')).toHaveLength(0);
        expect(buttonsByTitle(container, 'Hand over the ownership')).toHaveLength(0);

        // But leaving is theirs.
        expect(buttonByText(container, 'Leave chat')).toBeTruthy();
    });

    it('gives an owner the administration buttons and withholds the leave action', async () => {
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        expect(buttonByText(container, 'Add people')).toBeTruthy();
        // Mia is a plain member: she can be promoted and removed.
        expect(buttonsByTitle(container, 'Make an admin')).toHaveLength(1);
        expect(buttonsByTitle(container, 'Remove from the chat')).toHaveLength(2); // Mia + Adam
        // The ownership can be handed to somebody else — but not to the owner.
        expect(buttonsByTitle(container, 'Hand over the ownership')).toHaveLength(2);
        // The owner may not leave: the chat would be left without an owner.
        expect(container.textContent).not.toContain('Leave chat');
        expect(container.textContent).toContain('Hand over the ownership before you can leave.');
    });

    it('stops an admin from touching another admin', async () => {
        await render('usr_admin', [OWNER, ADMIN, MEMBER]);

        // Mia is a plain member: an admin may promote and remove her.
        expect(buttonsByTitle(container, 'Make an admin')).toHaveLength(1);
        // Adam is another admin and Olivia is the owner: neither is touchable.
        expect(buttonsByTitle(container, 'Remove the admin role')).toHaveLength(0);
        expect(buttonsByTitle(container, 'Remove from the chat')).toHaveLength(1);
        // Only the owner hands over the ownership.
        expect(buttonsByTitle(container, 'Hand over the ownership')).toHaveLength(0);
        // An admin may leave.
        expect(buttonByText(container, 'Leave chat')).toBeTruthy();
    });

    it('promotes a member through the role route', async () => {
        mocked().setChatMemberRole.mockResolvedValue({ members: [OWNER, ADMIN, { ...MEMBER, role: 'ADMIN' }] });
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            memberButton(container, 'usr_member', 'Make an admin').click();
        });

        expect(mocked().setChatMemberRole).toHaveBeenCalledTimes(1);
        expect(mocked().setChatMemberRole).toHaveBeenCalledWith(CHAT.id, 'usr_member', 'ADMIN');
    });

    it('hands the ownership over only after a confirmation', async () => {
        mocked().setChatMemberRole.mockResolvedValue({ members: [OWNER, ADMIN, MEMBER] });
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            memberButton(container, 'usr_member', 'Hand over the ownership').click();
        });

        expect(confirmSpy).toHaveBeenCalled();
        expect(mocked().setChatMemberRole).toHaveBeenCalledWith(CHAT.id, 'usr_member', 'OWNER');
    });

    it('removes a member through the removal route', async () => {
        mocked().removeChatMember.mockResolvedValue({ success: true });
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            memberButton(container, 'usr_admin', 'Remove from the chat').click();
        });

        expect(confirmSpy).toHaveBeenCalled();
        expect(mocked().removeChatMember).toHaveBeenCalledWith(CHAT.id, 'usr_admin');
    });

    it('adds the selected people through the add route', async () => {
        mocked().searchUsers.mockResolvedValue({
            users: [
                { id: 'usr_new', username: 'nina', display_name: 'Nina' },
                { id: 'usr_admin', username: 'adam', display_name: 'Adam' },
            ],
        });
        mocked().addChatMembers.mockResolvedValue({ members: [OWNER, ADMIN, MEMBER, OTHER] });
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            buttonByText(container, 'Add people').click();
        });

        await act(async () => {
            buttonByText(container, 'Search').click();
        });

        // Adam is already a member, so only Nina is offered.
        expect(container.textContent).toContain('Nina');
        expect(container.textContent).not.toContain('Omar');

        await act(async () => {
            const row = container.querySelector('[data-user-id="usr_new"]') as HTMLElement | null;
            if (!row) throw new Error('Nina was not offered');
            row.click();
        });

        await act(async () => {
            buttonByText(container, 'Add 1 person').click();
        });

        expect(mocked().addChatMembers).toHaveBeenCalledWith(CHAT.id, ['usr_new']);
    });

    it('leaves the chat through the leave route and tells the caller', async () => {
        mocked().leaveChat.mockResolvedValue({ success: true });
        let left = false;
        mocked().getChatMembers.mockResolvedValue({ members: [OWNER, ADMIN, MEMBER] });

        await act(async () => {
            root.render(
                <GroupMembersModal
                    chat={CHAT}
                    currentUserId="usr_member"
                    onClose={() => {}}
                    onLeft={() => {
                        left = true;
                    }}
                />
            );
        });

        await act(async () => {
            buttonByText(container, 'Leave chat').click();
        });

        expect(confirmSpy).toHaveBeenCalled();
        expect(mocked().leaveChat).toHaveBeenCalledWith(CHAT.id);
        expect(left).toBe(true);
    });

    it("shows the server's reason when an action is refused", async () => {
        mocked().removeChatMember.mockRejectedValue(
            Object.assign(new Error('Only the owner can remove an admin'), {
                code: 'ONLY_OWNER_CAN_CHANGE_ADMIN',
            })
        );
        await render('usr_owner', [OWNER, ADMIN, MEMBER]);

        await act(async () => {
            memberButton(container, 'usr_admin', 'Remove from the chat').click();
        });

        expect(container.textContent).toContain('Only the owner can remove an admin');
    });
});
