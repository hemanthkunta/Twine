import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import MessageActionMenu from '../src/components/MessageActionMenu';
import ReactionBar from '../src/components/ReactionBar';
import { MESSAGE_ACTION_EMOJIS } from '../src/services/messageActions.service';
import type { Message, Reaction } from '../src/types';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

const CHAT_ID = 'chat_alice_bob_101';
const MESSAGE_ID = 'msg_1';

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: MESSAGE_ID,
    chat_id: CHAT_ID,
    sender_id: BOB,
    type: 'TEXT',
    content_text: 'Deploy at noon?',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
    ...overrides,
  };
}

/**
 * The reaction bar and the action menu.
 *
 * Both are the phone's view of what the backend lets a user do with a
 * message, so the checks below are about *who* may do what and about the
 * confirmations that keep a destructive tap from being a single tap:
 *
 *  - Only the sender is offered an edit or a delete.
 *  - Anybody may pin a message.
 *  - A delete and a pin have to be confirmed inside the menu.
 *  - An empty edit is refused instead of being sent to the server, which
 *    would refuse it anyway.
 */
describe('mobile reaction bar', () => {
  it('renders nothing when nobody reacted', async () => {
    const screen = await render(
      <ReactionBar reactions={[]} currentUserId={ALICE} onToggle={() => {}} />,
    );

    expect(screen.queryByTestId('reaction-bar')).toBeNull();
  });

  it('renders nothing without a reaction list at all', async () => {
    const screen = await render(
      <ReactionBar currentUserId={ALICE} onToggle={() => {}} />,
    );

    expect(screen.queryByTestId('reaction-bar')).toBeNull();
  });

  it('shows a chip per reaction with the number of users', async () => {
    const reactions: Reaction[] = [
      { emoji: '👍', count: 2, users: [ALICE, BOB] },
      { emoji: '🎉', count: 1, users: [BOB] },
    ];

    const screen = await render(
      <ReactionBar reactions={reactions} currentUserId={ALICE} onToggle={() => {}} />,
    );

    expect(screen.getByTestId('reaction-bar')).toBeTruthy();
    expect(screen.getByTestId('reaction-chip-👍')).toBeTruthy();
    expect(screen.getByTestId('reaction-count-👍')).toHaveTextContent('2');
    expect(screen.getByTestId('reaction-count-🎉')).toHaveTextContent('1');
  });

  it('does not show a reaction nobody used', async () => {
    const screen = await render(
      <ReactionBar
        reactions={[{ emoji: '👍', count: 0, users: [] }]}
        currentUserId={ALICE}
        onToggle={() => {}}
      />,
    );

    expect(screen.queryByTestId('reaction-bar')).toBeNull();
  });

  it('marks the reaction of the account that is looking', async () => {
    const reactions: Reaction[] = [{ emoji: '👍', count: 2, users: [ALICE, BOB] }];

    const screen = await render(
      <ReactionBar reactions={reactions} currentUserId={ALICE} onToggle={() => {}} />,
    );

    expect(screen.getByTestId('reaction-mine-👍')).toBeTruthy();
  });

  it('does not mark the reaction of somebody else', async () => {
    const reactions: Reaction[] = [{ emoji: '👍', count: 2, users: [ALICE, BOB] }];

    const screen = await render(
      <ReactionBar reactions={reactions} currentUserId="usr_carol_003" onToggle={() => {}} />,
    );

    expect(screen.queryByTestId('reaction-mine-👍')).toBeNull();
  });

  it('reports the emoji that was tapped', async () => {
    const onToggle = jest.fn((_emoji: string) => {});
    const reactions: Reaction[] = [{ emoji: '👍', count: 1, users: [BOB] }];

    const screen = await render(
      <ReactionBar reactions={reactions} currentUserId={ALICE} onToggle={onToggle} />,
    );

    await fireEvent.press(screen.getByTestId('reaction-chip-👍'));

    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith('👍');
  });

  it('does not report a tap while it is disabled', async () => {
    const onToggle = jest.fn((_emoji: string) => {});
    const reactions: Reaction[] = [{ emoji: '👍', count: 1, users: [BOB] }];

    const screen = await render(
      <ReactionBar reactions={reactions} currentUserId={ALICE} onToggle={onToggle} disabled />,
    );

    await fireEvent.press(screen.getByTestId('reaction-chip-👍'));

    expect(onToggle).not.toHaveBeenCalled();
  });
});

describe('mobile message action menu', () => {
  it('renders nothing while it is closed', async () => {
    const screen = await render(
      <MessageActionMenu
        message={makeMessage()}
        currentUserId={BOB}
        visible={false}
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId('message-action-menu')).toBeNull();
  });

  it('offers the documented emoji set', async () => {
    const screen = await render(
      <MessageActionMenu
        message={makeMessage()}
        currentUserId={BOB}
        visible
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('message-action-react')).toBeTruthy();
    for (const emoji of MESSAGE_ACTION_EMOJIS) {
      expect(screen.getByTestId(`reaction-emoji-${emoji}`)).toBeTruthy();
    }
  });

  it('reports the emoji the user picked', async () => {
    const onReact = jest.fn((_emoji: string) => {});
    const onClose = jest.fn(() => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage()}
        currentUserId={BOB}
        visible
        onClose={onClose}
        onReact={onReact}
      />,
    );

    await fireEvent.press(screen.getByTestId('reaction-emoji-👍'));

    expect(onReact).toHaveBeenCalledTimes(1);
    expect(onReact).toHaveBeenCalledWith('👍');
    expect(onClose).toHaveBeenCalled();
  });

  it('offers an edit and a delete to the sender', async () => {
    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={BOB}
        visible
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('message-action-edit')).toBeTruthy();
    expect(screen.getByTestId('message-action-delete')).toBeTruthy();
  });

  it('offers neither an edit nor a delete to anybody else', async () => {
    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={ALICE}
        visible
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId('message-action-edit')).toBeNull();
    expect(screen.queryByTestId('message-action-delete')).toBeNull();
  });

  it('offers the pin to any member of the chat', async () => {
    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={ALICE}
        visible
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('message-action-pin')).toBeTruthy();
  });

  it('edits the message with the text that was typed', async () => {
    const onEdit = jest.fn((_content: string) => {});
    const onClose = jest.fn(() => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={BOB}
        visible
        onClose={onClose}
        onEdit={onEdit}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-edit'));
    expect(screen.getByTestId('message-edit-input')).toBeTruthy();

    await fireEvent.changeText(
      screen.getByTestId('message-edit-input'),
      '  Deploy at eleven?  ',
    );
    await fireEvent.press(screen.getByTestId('message-edit-save'));

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith('Deploy at eleven?');
    expect(onClose).toHaveBeenCalled();
  });

  it('preserves the draft when a new envelope arrives during editing', async () => {
    const onEdit = jest.fn((_content: string) => {});
    const onClose = jest.fn();
    const original = makeMessage({ sender_id: BOB, ciphertext_payload: 'old' });
    const menu = (ciphertext_payload: string) => (
      <MessageActionMenu message={{...original,ciphertext_payload}} currentUserId={BOB}
        visible onClose={onClose} onEdit={onEdit} />
    );
    const screen = await render(menu('old'));
    await fireEvent.press(screen.getByTestId('message-action-edit'));
    await fireEvent.changeText(screen.getByTestId('message-edit-input'), 'unfinished revision');
    await screen.rerender(menu('new'));
    await fireEvent.press(screen.getByTestId('message-edit-save'));
    expect(screen.getByTestId('message-edit-input').props.value).toBe('unfinished revision');
    expect(screen.getByText(/changed while you were editing/)).toBeTruthy();
    expect(onEdit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps an unconfirmed edit open for recovery', async () => {
    const onClose = jest.fn();
    const screen = await render(
      <MessageActionMenu message={makeMessage({sender_id:BOB})} currentUserId={BOB}
        visible onClose={onClose} onEdit={async () => false} />
    );
    await fireEvent.press(screen.getByTestId('message-action-edit'));
    await fireEvent.changeText(screen.getByTestId('message-edit-input'), 'retry me');
    await fireEvent.press(screen.getByTestId('message-edit-save'));
    expect(screen.getByTestId('message-edit-input').props.value).toBe('retry me');
    expect(screen.getByText(/Edit unconfirmed/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('refuses an edit without a body', async () => {
    const onEdit = jest.fn((_content: string) => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={BOB}
        visible
        onClose={() => {}}
        onEdit={onEdit}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-edit'));
    await fireEvent.changeText(screen.getByTestId('message-edit-input'), '   ');
    await fireEvent.press(screen.getByTestId('message-edit-save'));

    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId('message-edit-error')).toHaveTextContent(/empty/i);
  });

  it('throws the edit away when it is cancelled', async () => {
    const onEdit = jest.fn((_content: string) => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={BOB}
        visible
        onClose={() => {}}
        onEdit={onEdit}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-edit'));
    await fireEvent.changeText(screen.getByTestId('message-edit-input'), 'something else');
    await fireEvent.press(screen.getByTestId('message-edit-cancel'));

    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.queryByTestId('message-edit-input')).toBeNull();
  });

  it('opens straight in the edit mode when it is asked to', async () => {
    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={BOB}
        visible
        editing
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('message-edit-input')).toBeTruthy();
  });

  it('does not delete the message before the deletion is confirmed', async () => {
    const onDelete = jest.fn(() => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={BOB}
        visible
        onClose={() => {}}
        onDelete={onDelete}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-delete'));

    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByTestId('message-delete-confirm')).toBeTruthy();
  });

  it('deletes the message when the deletion is confirmed', async () => {
    const onDelete = jest.fn(() => {});
    const onClose = jest.fn(() => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={BOB}
        visible
        onClose={onClose}
        onDelete={onDelete}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-delete'));
    await fireEvent.press(screen.getByTestId('message-delete-confirm'));

    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('does not pin the message before the pin is confirmed', async () => {
    const onPin = jest.fn((_isPinned: boolean) => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={ALICE}
        visible
        onClose={() => {}}
        onPin={onPin}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-pin'));

    expect(onPin).not.toHaveBeenCalled();
    expect(screen.getByTestId('message-pin-confirm')).toBeTruthy();
  });

  it('pins the message when the pin is confirmed', async () => {
    const onPin = jest.fn((_isPinned: boolean) => {});
    const onClose = jest.fn(() => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB })}
        currentUserId={ALICE}
        visible
        onClose={onClose}
        onPin={onPin}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-pin'));
    await fireEvent.press(screen.getByTestId('message-pin-confirm'));

    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onPin).toHaveBeenCalledWith(true);
    expect(onClose).toHaveBeenCalled();
  });

  it('unpins a message that is pinned already', async () => {
    const onPin = jest.fn((_isPinned: boolean) => {});

    const screen = await render(
      <MessageActionMenu
        message={makeMessage({ sender_id: BOB, is_pinned: true })}
        currentUserId={ALICE}
        visible
        onClose={() => {}}
        onPin={onPin}
      />,
    );

    await fireEvent.press(screen.getByTestId('message-action-pin'));
    await fireEvent.press(screen.getByTestId('message-pin-confirm'));

    expect(onPin).toHaveBeenCalledWith(false);
  });
});
