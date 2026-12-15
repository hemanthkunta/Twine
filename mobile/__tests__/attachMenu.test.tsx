import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Alert, ActionSheetIOS, Platform } from 'react-native';
import MessageInput from '../src/components/MessageInput';

/** The composer's own props. */
type MessageInputProps = React.ComponentProps<typeof MessageInput>;

/**
 * The phone's attach menu.
 *
 * The menu used to be an `Alert.alert` with one button per entry. That works
 * on iOS and **silently loses everything after the third button on Android**:
 * React Native's Android implementation keeps only three buttons
 * (`Alert.js`: *"At most three buttons (neutral, negative, positive). Ignore
 * rest."*).
 *
 * The phone's menu has more than three entries, so on the phone's own
 * platform the **poll composer, the scheduled-message composer, the list of
 * pending scheduled messages and the AI copilot trigger were all
 * unreachable** — the dialog showed "Cancel / Photo / Video" and the rest
 * simply did not exist. The defect was found by driving the real app on the
 * connected phone, not by reading the code.
 *
 * These checks drive the real composer on both platforms.
 */
describe('mobile attach menu', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The props every entry needs. */
  function props(
    overrides: Partial<MessageInputProps> = {},
  ): MessageInputProps {
    return {
      onSend: jest.fn(async () => true),
      onSendMedia: jest.fn(async (_kind: string) => {}),
      onCreatePoll: jest.fn(),
      onScheduleMessage: jest.fn(),
      onShowScheduled: jest.fn(),
      onAskAI: jest.fn(),
      ...overrides,
    };
  }

  it('passes a recording request separately from a gallery video', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const options = props();
    const screen = await render(<MessageInput {...options} />);
    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-video-note'));
    expect(options.onSendMedia).toHaveBeenCalledWith('video-note');
  });

  it('filters offline GIFs and sends only after approval', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const prompt = jest.spyOn(Alert,'alert').mockImplementation(()=>{});
    const options = props();
    const screen = await render(<MessageInput {...options} />);
    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-pack'));
    await fireEvent.changeText(screen.getByLabelText('Search stickers and GIFs'),'heart GIF');
    expect(screen.queryByLabelText('Love sticker')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Love GIF'));
    expect(options.onSendMedia).not.toHaveBeenCalled();
    await act(async()=>{prompt.mock.calls[0][2]?.[1].onPress?.();});
    expect(options.onSendMedia).toHaveBeenCalledWith('reaction:love.gif');
  });

  it('shows every entry on Android, not only the first three', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const screen = await render(<MessageInput {...props()} />);

    await fireEvent.press(screen.getByTestId('open-attach-menu'));

    // Every entry is reachable. The old dialog kept three and dropped the
    // rest without a word.
    expect(screen.getByTestId('attach-menu-option-image')).toBeTruthy();
    expect(screen.getByTestId('attach-menu-option-video')).toBeTruthy();
    expect(screen.getByTestId('attach-menu-option-poll')).toBeTruthy();
    expect(screen.getByTestId('attach-menu-option-schedule')).toBeTruthy();
    expect(screen.getByTestId('attach-menu-option-scheduled')).toBeTruthy();
    expect(screen.getByTestId('attach-menu-option-ai')).toBeTruthy();
  });

  it('runs the entry the user chose', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onCreatePoll = jest.fn();
    const onScheduleMessage = jest.fn();
    const onShowScheduled = jest.fn();
    const onAskAI = jest.fn();
    const onSendMedia = jest.fn(async (_kind: string) => {});

    const screen = await render(
      <MessageInput
        {...props({
          onCreatePoll,
          onScheduleMessage,
          onShowScheduled,
          onAskAI,
          onSendMedia,
        })}
      />,
    );

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-poll'));
    expect(onCreatePoll).toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-schedule'));
    expect(onScheduleMessage).toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-scheduled'));
    expect(onShowScheduled).toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-ai'));
    expect(onAskAI).toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-image'));
    expect(onSendMedia).toHaveBeenCalledWith('image');
  });

  it('closes the menu without doing anything when it is cancelled', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onCreatePoll = jest.fn();

    const screen = await render(
      <MessageInput {...props({ onCreatePoll })} />,
    );

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-cancel'));

    expect(onCreatePoll).not.toHaveBeenCalled();
    expect(screen.queryByTestId('attach-menu-option-poll')).toBeNull();
  });

  it('does not offer a file the phone cannot pick', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const screen = await render(<MessageInput {...props()} />);

    await fireEvent.press(screen.getByTestId('open-attach-menu'));

    // The phone can pick a file now, but only through a handler: without
    // one there is no picker behind the entry, and an entry that could only
    // fail is not shown.
    expect(screen.queryByTestId('attach-menu-option-file')).toBeNull();
  });

  it('offers the file entry when a picker is wired up', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onSendFile = jest.fn(async () => {});

    const screen = await render(
      <MessageInput {...props({ onSendFile })} />,
    );

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    await fireEvent.press(screen.getByTestId('attach-menu-option-file'));

    expect(onSendFile).toHaveBeenCalled();
  });

  it('keeps the native action sheet on iOS, with every entry in it', async () => {
    const sheetSpy = jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation(() => {});

    const screen = await render(<MessageInput {...props()} />);

    await fireEvent.press(screen.getByTestId('open-attach-menu'));

    const options = sheetSpy.mock.calls[0][0].options as string[];
    expect(options).toContain('Poll');
    expect(options).toContain('Schedule');
    expect(options).toContain('Scheduled');
    expect(options).toContain('Ask Aether AI');
    // The Android sheet is not used on iOS.
    expect(screen.queryByTestId('attach-menu-modal')).toBeNull();
  });
});
