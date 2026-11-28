import { describe, expect, it } from '@jest/globals';
import { render } from '@testing-library/react-native';
import MessageBubble from '../src/components/MessageBubble';
import type { Message } from '../src/types';

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-1',
    chat_id: 'chat-1',
    sender_id: 'usr_bob_002',
    type: 'TEXT',
    content_text: 'hello from the phone',
    is_edited: false,
    is_deleted: false,
    status: 'read',
    created_at: '2026-11-28T10:00:00.000Z',
    updated_at: '2026-11-28T10:00:00.000Z',
    ...overrides,
  } as Message;
}

/**
 * A rendering smoke test: the mobile app has to come up under the Expo test
 * preset before any of the service-level checks mean anything.
 */
describe('mobile message bubble', () => {
  it('renders the body of a text message', async () => {
    const screen = await render(<MessageBubble message={makeMessage()} isOwn={false} />);

    expect(screen.getByText('hello from the phone')).toBeTruthy();
  });

  it('marks a deleted message', async () => {
    const screen = await render(
      <MessageBubble message={makeMessage({ is_deleted: true })} isOwn={false} />,
    );

    expect(screen.getByText('This message was deleted')).toBeTruthy();
  });
});
