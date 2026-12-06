import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import api from '../src/services/api';
import { HistoryTransferService } from '../src/services/historyTransfer.service';
import HistoryTransferSheet from '../src/components/HistoryTransferSheet';
import SettingsScreen from '../src/screens/SettingsScreen';
import { useApp } from '../src/context/AppContext';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/**
 * The phone's history-transfer **sheet**.
 *
 * The cryptography and the wire contract live in
 * `__tests__/historyTransfer.test.ts` — this suite is about the half a person
 * actually touches:
 *
 *  - both halves of the transfer are offered, and the sheet asks for what it
 *    needs before it starts anything;
 *  - the **pairing code** is shown on the sending half and copied to the
 *    clipboard, and pasted from the clipboard on the receiving half — there
 *    is no camera on this screen, so the code is text;
 *  - the **fingerprint** the two devices compare out of band is on screen;
 *  - a refusal is shown with the server's own words, not a paraphrase;
 *  - what the source **could not open** is reported rather than silently
 *    dropped;
 *  - the sheet is reachable from the settings.
 *
 * The checks drive the sheet through its test ids, the way
 * `__tests__/channelAnalytics.test.tsx` does.
 */

/** The clipboard is a native module — the sheet only needs it to copy text. */
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
  getStringAsync: jest.fn(async () => ''),
}));

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;
const Clipboard = jest.requireMock('expo-clipboard') as {
  setStringAsync: jest.Mock<(text: string) => Promise<boolean>>;
  getStringAsync: jest.Mock<() => Promise<string>>;
};

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';
const ALICE_DEVICE = 7;
const BOB_DEVICE = 9;

const PAIRING_CODE = '{"type":"history_transfer_auth","version":1}';

describe('the history-transfer sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    Clipboard.setStringAsync.mockClear();
    Clipboard.getStringAsync.mockClear();
    Clipboard.getStringAsync.mockResolvedValue('');
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('offers both halves of the transfer', async () => {
    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    expect(screen.getByTestId('history-transfer-mode-source')).toBeTruthy();
    expect(screen.getByTestId('history-transfer-mode-dest')).toBeTruthy();
  });

  it('asks for the destination when the user sends', async () => {
    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-source'));

    expect(screen.getByTestId('history-transfer-dest-user-id')).toBeTruthy();
    expect(screen.getByTestId('history-transfer-dest-device-id')).toBeTruthy();
    expect(screen.getByTestId('history-transfer-include-groups')).toBeTruthy();
    expect(screen.getByTestId('history-transfer-include-direct')).toBeTruthy();
    expect(screen.getByTestId('history-transfer-start-source')).toBeTruthy();
  });

  it('refuses to start without a destination', async () => {
    const runAsSource = jest
      .spyOn(HistoryTransferService, 'runAsSource')
      .mockResolvedValue({
        transferId: 'tr_1',
        totalBatches: 1,
        messageCount: 1,
        skipped: 0,
        completed: true,
      });

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-source'));
    await fireEvent.press(screen.getByTestId('history-transfer-start-source'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-error')).toHaveTextContent(
        /destination account is required/i,
      );
    });
    expect(runAsSource).not.toHaveBeenCalled();
  });

  it('refuses to start without a destination device id', async () => {
    const runAsSource = jest
      .spyOn(HistoryTransferService, 'runAsSource')
      .mockResolvedValue({
        transferId: 'tr_1',
        totalBatches: 1,
        messageCount: 1,
        skipped: 0,
        completed: true,
      });

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-source'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-user-id'),
      BOB,
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-source'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-error')).toHaveTextContent(
        /destination device id is required/i,
      );
    });
    expect(runAsSource).not.toHaveBeenCalled();
  });

  it('sends the policy the user picked', async () => {
    const runAsSource = jest
      .spyOn(HistoryTransferService, 'runAsSource')
      .mockResolvedValue({
        transferId: 'tr_1',
        totalBatches: 1,
        messageCount: 1,
        skipped: 0,
        completed: true,
      });

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-source'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-user-id'),
      BOB,
    );
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-device-id'),
      String(BOB_DEVICE),
    );
    await fireEvent(
      screen.getByTestId('history-transfer-include-direct'),
      'valueChange',
      false,
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-source'));

    await waitFor(() => {
      expect(runAsSource).toHaveBeenCalled();
    });
    expect(runAsSource.mock.calls[0][0]).toMatchObject({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      policy: { include_groups: true, include_direct: false, date_range: null },
    });
  });

  it('shows the pairing code and copies it', async () => {
    const runAsSource = jest
      .spyOn(HistoryTransferService, 'runAsSource')
      .mockImplementation(async (options: any) => {
        options.onCode?.(PAIRING_CODE, '12345 67890');
        options.onProgress?.({
          phase: 'waiting-for-approval',
          current: 0,
          total: 1,
          messageCount: 0,
          skipped: 0,
        });
        return {
          transferId: 'tr_1',
          totalBatches: 1,
          messageCount: 1,
          skipped: 0,
          completed: true,
        };
      });

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-source'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-user-id'),
      BOB,
    );
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-device-id'),
      String(BOB_DEVICE),
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-source'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-code')).toHaveTextContent(
        /history_transfer_auth/,
      );
    });
    expect(screen.getByTestId('history-transfer-fingerprint')).toHaveTextContent(
      /12345 67890/,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-copy-code'));
    await waitFor(() => {
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith(PAIRING_CODE);
    });

    expect(runAsSource).toHaveBeenCalled();
  });

  it('shows the progress of the transfer', async () => {
    jest.spyOn(HistoryTransferService, 'runAsSource').mockImplementation(
      async (options: any) => {
        options.onProgress?.({
          phase: 'exporting',
          current: 1,
          total: 2,
          messageCount: 100,
          skipped: 0,
        });
        return {
          transferId: 'tr_1',
          totalBatches: 2,
          messageCount: 100,
          skipped: 0,
          completed: true,
        };
      },
    );

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-source'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-user-id'),
      BOB,
    );
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-device-id'),
      String(BOB_DEVICE),
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-source'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-progress-line')).toHaveTextContent(
        /exporting/i,
      );
    });
    expect(screen.getByTestId('history-transfer-complete')).toHaveTextContent(
      /100 messages in 2 batches/i,
    );
  });

  it('refuses to receive without a code', async () => {
    const runAsDestination = jest
      .spyOn(HistoryTransferService, 'runAsDestination')
      .mockResolvedValue({
        transferId: 'tr_1',
        totalBatches: 1,
        messageCount: 1,
        skipped: 0,
        completed: true,
      });

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-dest'));
    await fireEvent.press(screen.getByTestId('history-transfer-start-dest'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-error')).toHaveTextContent(
        /paste the transfer code/i,
      );
    });
    expect(runAsDestination).not.toHaveBeenCalled();
  });

  it('pastes the code on the receiving half', async () => {
    Clipboard.getStringAsync.mockResolvedValue(PAIRING_CODE);
    const runAsDestination = jest
      .spyOn(HistoryTransferService, 'runAsDestination')
      .mockResolvedValue({
        transferId: 'tr_1',
        totalBatches: 1,
        messageCount: 1,
        skipped: 0,
        completed: true,
      });

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-dest'));
    await fireEvent.press(screen.getByTestId('history-transfer-paste-code'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-code-input').props.value).toBe(
        PAIRING_CODE,
      );
    });

    await fireEvent.press(screen.getByTestId('history-transfer-start-dest'));

    await waitFor(() => {
      expect(runAsDestination).toHaveBeenCalled();
    });
    expect(runAsDestination.mock.calls[0][0].code).toBe(PAIRING_CODE);
  });

  it('shows the server\'s refusal verbatim', async () => {
    jest
      .spyOn(HistoryTransferService, 'runAsDestination')
      .mockRejectedValue(new Error('Transfer is not active or has expired'));

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-dest'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-code-input'),
      PAIRING_CODE,
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-dest'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-error')).toHaveTextContent(
        'Transfer is not active or has expired',
      );
    });
  });

  it('reports what could not be opened', async () => {
    jest.spyOn(HistoryTransferService, 'runAsSource').mockImplementation(
      async (options: any) => {
        options.onProgress?.({
          phase: 'exporting',
          current: 10,
          total: 10,
          messageCount: 10,
          skipped: 3,
        });
        return {
          transferId: 'tr_1',
          totalBatches: 1,
          messageCount: 10,
          skipped: 3,
          completed: true,
        };
      },
    );

    const screen = await render(
      <HistoryTransferSheet visible onClose={() => {}} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-source'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-user-id'),
      BOB,
    );
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-dest-device-id'),
      String(BOB_DEVICE),
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-source'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-skipped')).toHaveTextContent(
        /3 messages could not be opened/,
      );
    });
    expect(screen.getByTestId('history-transfer-complete-skipped')).toHaveTextContent(
      /3 messages could not be opened/,
    );
  });

  it('tells the app which conversations the import changed', async () => {
    const onImported = jest.fn();
    jest.spyOn(HistoryTransferService, 'runAsDestination').mockResolvedValue({
      transferId: 'tr_1',
      totalBatches: 1,
      messageCount: 2,
      skipped: 0,
      completed: true,
      importedChatIds: ['chat_direct_1', 'chat_group_2'],
    });

    const screen = await render(
      <HistoryTransferSheet
        visible
        onClose={() => {}}
        userId={ALICE}
        deviceId={ALICE_DEVICE}
        onImported={onImported}
      />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-dest'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-code-input'),
      PAIRING_CODE,
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-dest'));

    await waitFor(() => {
      expect(onImported).toHaveBeenCalledWith(['chat_direct_1', 'chat_group_2']);
    });
  });

  it('reports no import when the transfer brought nothing', async () => {
    const onImported = jest.fn();
    jest.spyOn(HistoryTransferService, 'runAsDestination').mockResolvedValue({
      transferId: 'tr_1',
      totalBatches: 0,
      messageCount: 0,
      skipped: 0,
      completed: true,
      importedChatIds: [],
    });

    const screen = await render(
      <HistoryTransferSheet
        visible
        onClose={() => {}}
        userId={ALICE}
        deviceId={ALICE_DEVICE}
        onImported={onImported}
      />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-mode-dest'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-code-input'),
      PAIRING_CODE,
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-dest'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-complete')).toBeTruthy();
    });
    expect(onImported).not.toHaveBeenCalled();
  });

  it('closes the sheet', async () => {
    const onClose = jest.fn();
    const screen = await render(
      <HistoryTransferSheet visible onClose={onClose} userId={ALICE} deviceId={ALICE_DEVICE} />,
    );

    await fireEvent.press(screen.getByTestId('history-transfer-done'));

    expect(onClose).toHaveBeenCalled();
  });
});

// ── The entry point ──────────────────────────────────────────────────────────

describe('the history-transfer entry point in the settings', () => {
  const context = {
    state: {
      user: { id: ALICE, username: 'alice', display_name: 'Alice' },
      chats: [],
      messages: {},
      typingUsers: {},
      onlineUsers: new Set<string>(),
      isConnected: true,
      e2eeDeviceId: ALICE_DEVICE,
      e2eeError: null,
      sendError: null,
      wsError: null,
      authError: null,
      blockedUserIds: [],
    },
    dispatch: jest.fn(),
    logout: jest.fn(),
    updateProfile: jest.fn(async () => {}),
    unblockUser: jest.fn(async () => {}),
    loadChats: jest.fn(async () => {}),
    loadMessages: jest.fn(async () => {}),
  };

  beforeEach(() => {
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('opens the history transfer from the settings', async () => {
    const screen = await render(<SettingsScreen />);

    expect(screen.getByTestId('open-history-transfer')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('open-history-transfer'));

    await waitFor(() => {
      expect(screen.getByTestId('history-transfer-mode-source')).toBeTruthy();
      expect(screen.getByTestId('history-transfer-mode-dest')).toBeTruthy();
    });
  });

  it('reloads the conversations after an import', async () => {
    const loadChats = jest.fn(async () => {});
    const loadMessages = jest.fn(async () => {});
    mockedUseApp.mockReturnValue({
      ...context,
      loadChats,
      loadMessages,
    } as unknown as ReturnType<typeof useApp>);

    jest.spyOn(HistoryTransferService, 'runAsDestination').mockResolvedValue({
      transferId: 'tr_1',
      totalBatches: 1,
      messageCount: 1,
      skipped: 0,
      completed: true,
      importedChatIds: ['chat_direct_1'],
    });

    const screen = await render(<SettingsScreen />);

    await fireEvent.press(screen.getByTestId('open-history-transfer'));
    await fireEvent.press(screen.getByTestId('history-transfer-mode-dest'));
    await fireEvent.changeText(
      screen.getByTestId('history-transfer-code-input'),
      PAIRING_CODE,
    );
    await fireEvent.press(screen.getByTestId('history-transfer-start-dest'));

    // The recovered bodies are in the local cache, but the chat list and an
    // open conversation are read from the server: they have to be reloaded,
    // or the conversation keeps showing the placeholder.
    await waitFor(() => {
      expect(loadChats).toHaveBeenCalled();
    });
  });
});
