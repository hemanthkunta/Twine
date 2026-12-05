import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  HistoryTransferService,
  type HistoryTransferProgress,
  type HistoryTransferRunControl,
} from '../services/historyTransfer.service';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The sheet was closed. */
  onClose: () => void;
  /** The signed-in account's id. */
  userId: string;
  /** This installation's Signal device id. */
  deviceId: number;
  /**
   * The destination half imported messages into these conversations.
   *
   * The recovered bodies are in the local cache, but the chat list and an
   * open conversation are **server-driven**: the app has to reload them, or
   * the recovered bodies stay invisible behind the placeholder they replaced.
   */
  onImported?: (chatIds: string[]) => void;
}

/** Which half of the transfer the user picked. */
type Mode = 'choose' | 'source' | 'dest';

/**
 * The phone's device-to-device history transfer.
 *
 * A history transfer moves **decrypted** history from one installation to
 * another. The sheet is the whole of the user-facing half:
 *
 *  - **Send** — the source device asks for a destination account and a
 *    destination device, opens a transfer and shows a pairing code. The code
 *    is the only thing the two devices exchange by hand; it is copied here
 *    and pasted on the other device.
 *  - **Receive** — the destination device reads the pasted code, checks the
 *    source's signature **locally** against the identity key the directory
 *    publishes for the source device, and then receives the batches.
 *
 * Two rules the sheet keeps:
 *
 *  - **No camera.** The browser build has no QR scanner either, and a
 *    scanner that could only half-work would hide a step the user cannot
 *    actually perform. The code is text.
 *  - **The server's refusal is shown verbatim.** A transfer the server
 *    refuses says why, in the server's own words.
 */
export default function HistoryTransferSheet({
  visible,
  onClose,
  userId,
  deviceId,
  onImported,
}: Props) {
  const [mode, setMode] = useState<Mode>('choose');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Source state.
  const [destUserId, setDestUserId] = useState('');
  const [destDeviceId, setDestDeviceId] = useState('');
  const [includeGroups, setIncludeGroups] = useState(true);
  const [includeDirect, setIncludeDirect] = useState(true);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [fingerprint, setFingerprint] = useState('');

  // Destination state.
  const [pastedCode, setPastedCode] = useState('');

  // Progress.
  const [progress, setProgress] = useState<HistoryTransferProgress | null>(null);
  const [done, setDone] = useState<{
    messageCount: number;
    totalBatches: number;
    skipped: number;
  } | null>(null);

  const control = useRef<HistoryTransferRunControl>({ cancelled: false });

  // A run that is still going when the sheet closes must not keep polling
  // the server from the background: the flag is checked at every safe point.
  useEffect(() => {
    if (!visible) {
      control.current.cancelled = true;
    }
  }, [visible]);

  const reset = useCallback(() => {
    control.current = { cancelled: false };
    setMode('choose');
    setBusy(false);
    setError(null);
    setProgress(null);
    setDone(null);
    setCode('');
    setCopied(false);
    setFingerprint('');
    setPastedCode('');
  }, []);

  const handleClose = useCallback(() => {
    control.current.cancelled = true;
    onClose();
  }, [onClose]);

  const copyCode = useCallback(async () => {
    if (!code) return;
    try {
      await Clipboard.setStringAsync(code);
      setCopied(true);
    } catch (err: any) {
      setError(err?.message || 'The transfer code could not be copied');
    }
  }, [code]);

  const pasteCode = useCallback(async () => {
    try {
      const text = await Clipboard.getStringAsync();
      if (text) setPastedCode(text);
    } catch (err: any) {
      setError(err?.message || 'The clipboard could not be read');
    }
  }, []);

  const startSource = useCallback(async () => {
    setError(null);
    setBusy(true);
    control.current = { cancelled: false };

    const targetUser = destUserId.trim();
    const targetDevice = Number(destDeviceId.trim());

    if (!targetUser) {
      setError('The destination account is required');
      setBusy(false);
      return;
    }
    if (!Number.isInteger(targetDevice) || targetDevice <= 0) {
      setError('The destination device id is required');
      setBusy(false);
      return;
    }

    try {
      const summary = await HistoryTransferService.runAsSource({
        userId,
        deviceId,
        destUserId: targetUser,
        destDeviceId: targetDevice,
        policy: {
          include_groups: includeGroups,
          include_direct: includeDirect,
          date_range: null,
        },
        onCode: (nextCode, nextFingerprint) => {
          setCode(nextCode);
          setFingerprint(nextFingerprint);
        },
        onProgress: setProgress,
        control: control.current,
      });
      setDone({
        messageCount: summary.messageCount,
        totalBatches: summary.totalBatches,
        skipped: summary.skipped,
      });
    } catch (err: any) {
      setError(err?.message || 'The transfer failed');
    } finally {
      setBusy(false);
    }
  }, [
    userId,
    deviceId,
    destUserId,
    destDeviceId,
    includeGroups,
    includeDirect,
  ]);

  const startDestination = useCallback(async () => {
    setError(null);
    setBusy(true);
    control.current = { cancelled: false };

    const blob = pastedCode.trim();
    if (!blob) {
      setError('Paste the transfer code from the source device first');
      setBusy(false);
      return;
    }

    try {
      const summary = await HistoryTransferService.runAsDestination({
        userId,
        deviceId,
        code: blob,
        onVerified: setFingerprint,
        onProgress: setProgress,
        control: control.current,
      });
      setDone({
        messageCount: summary.messageCount,
        totalBatches: summary.totalBatches,
        skipped: summary.skipped,
      });
      // The recovered bodies are in the local cache. The chat list and an
      // open conversation are server-driven, so they have to be reloaded —
      // otherwise the conversation keeps showing the placeholder the
      // transfer just replaced.
      if (summary.importedChatIds?.length) {
        onImported?.(summary.importedChatIds);
      }
    } catch (err: any) {
      setError(err?.message || 'The transfer failed');
    } finally {
      setBusy(false);
    }
  }, [userId, deviceId, pastedCode, onImported]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleClose}
      testID="history-transfer-modal">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>Transfer history</Text>
            <TouchableOpacity onPress={handleClose} testID="history-transfer-close">
              <Text style={styles.close}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">
            {mode === 'choose' ? (
              <View>
                <Text style={styles.explainer}>
                  Move your decrypted message history to another device. The two devices
                  exchange a one-time transfer code; the server never holds a key that can
                  open the history.
                </Text>

                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={() => {
                    reset();
                    setMode('source');
                  }}
                  testID="history-transfer-mode-source">
                  <Text style={styles.primaryBtnText}>Send history from this phone</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => {
                    reset();
                    setMode('dest');
                  }}
                  testID="history-transfer-mode-dest">
                  <Text style={styles.secondaryBtnText}>Receive history on this phone</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {mode === 'source' ? (
              <View testID="history-transfer-source-setup">
                <Text style={styles.sectionLabel}>Destination</Text>
                <Text style={styles.fieldLabel}>Account id</Text>
                <TextInput
                  style={styles.input}
                  value={destUserId}
                  onChangeText={setDestUserId}
                  placeholder="usr_…"
                  autoCapitalize="none"
                  editable={!busy}
                  testID="history-transfer-dest-user-id"
                />
                <Text style={styles.fieldLabel}>Device id</Text>
                <TextInput
                  style={styles.input}
                  value={destDeviceId}
                  onChangeText={setDestDeviceId}
                  placeholder="1"
                  keyboardType="number-pad"
                  editable={!busy}
                  testID="history-transfer-dest-device-id"
                />

                <Text style={styles.sectionLabel}>What to include</Text>
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Groups and channels</Text>
                  <Switch
                    value={includeGroups}
                    onValueChange={setIncludeGroups}
                    disabled={busy}
                    testID="history-transfer-include-groups"
                  />
                </View>
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Direct chats</Text>
                  <Switch
                    value={includeDirect}
                    onValueChange={setIncludeDirect}
                    disabled={busy}
                    testID="history-transfer-include-direct"
                  />
                </View>

                <TouchableOpacity
                  style={[styles.primaryBtn, busy && styles.btnDisabled]}
                  onPress={startSource}
                  disabled={busy}
                  testID="history-transfer-start-source">
                  {busy ? (
                    <ActivityIndicator color="#E8ECEF" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Start the transfer</Text>
                  )}
                </TouchableOpacity>
              </View>
            ) : null}

            {mode === 'dest' ? (
              <View testID="history-transfer-dest-setup">
                <Text style={styles.explainer}>
                  Paste the transfer code the other device showed. The code is text — there
                  is no camera on this screen.
                </Text>
                <TextInput
                  style={[styles.input, styles.codeInput]}
                  value={pastedCode}
                  onChangeText={setPastedCode}
                  placeholder="Paste the transfer code"
                  multiline
                  autoCapitalize="none"
                  editable={!busy}
                  testID="history-transfer-code-input"
                />
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={pasteCode}
                  disabled={busy}
                  testID="history-transfer-paste-code">
                  <Text style={styles.secondaryBtnText}>Paste from the clipboard</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.primaryBtn, busy && styles.btnDisabled]}
                  onPress={startDestination}
                  disabled={busy}
                  testID="history-transfer-start-dest">
                  {busy ? (
                    <ActivityIndicator color="#E8ECEF" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Receive the history</Text>
                  )}
                </TouchableOpacity>
              </View>
            ) : null}

            {code ? (
              <View style={styles.block} testID="history-transfer-code-block">
                <Text style={styles.sectionLabel}>Transfer code</Text>
                <Text selectable style={styles.code} testID="history-transfer-code">
                  {code}
                </Text>
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={copyCode}
                  testID="history-transfer-copy-code">
                  <Text style={styles.secondaryBtnText}>
                    {copied ? 'Copied' : 'Copy the code'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {fingerprint ? (
              <View style={styles.block} testID="history-transfer-fingerprint">
                <Text style={styles.sectionLabel}>Transfer fingerprint</Text>
                <Text style={styles.fingerprint}>{fingerprint}</Text>
                <Text style={styles.hint}>
                  Compare this number with the other device before approving the transfer.
                </Text>
              </View>
            ) : null}

            {progress ? (
              <View style={styles.block} testID="history-transfer-progress">
                <Text style={styles.sectionLabel}>Progress</Text>
                <Text style={styles.progressLine} testID="history-transfer-progress-line">
                  {progress.phase}
                  {progress.total > 0
                    ? ` — batch ${progress.current} of ${progress.total}`
                    : ''}
                </Text>
                {progress.messageCount > 0 ? (
                  <Text style={styles.hint}>
                    {progress.messageCount} message
                    {progress.messageCount === 1 ? '' : 's'} transferred
                  </Text>
                ) : null}
                {progress.skipped > 0 ? (
                  <Text style={styles.hint} testID="history-transfer-skipped">
                    {progress.skipped} message
                    {progress.skipped === 1 ? '' : 's'} could not be opened on this
                    device and {progress.skipped === 1 ? 'was' : 'were'} left out
                  </Text>
                ) : null}
              </View>
            ) : null}

            {done ? (
              <View style={styles.block} testID="history-transfer-complete">
                <Text style={styles.sectionLabel}>Done</Text>
                <Text style={styles.hint}>
                  {done.messageCount} message{done.messageCount === 1 ? '' : 's'} in{' '}
                  {done.totalBatches} batch{done.totalBatches === 1 ? '' : 'es'}.
                </Text>
                {done.skipped > 0 ? (
                  <Text style={styles.hint} testID="history-transfer-complete-skipped">
                    {done.skipped} message{done.skipped === 1 ? '' : 's'} could not be
                    opened on the source device and {done.skipped === 1 ? 'was' : 'were'}{' '}
                    left out.
                  </Text>
                ) : null}
              </View>
            ) : null}

            {error ? (
              <View style={styles.errorBox} testID="history-transfer-error">
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}
          </ScrollView>

          <TouchableOpacity
            style={styles.footerButton}
            onPress={() => {
              reset();
              onClose();
            }}
            testID="history-transfer-done">
            <Text style={styles.footerText}>Close</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    justifyContent: 'center',
    padding: 16,
  },
  card: {
    backgroundColor: '#17212B',
    borderRadius: 16,
    maxHeight: '90%',
    borderWidth: 1,
    borderColor: '#242F3D',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  title: {
    color: '#E8ECEF',
    fontSize: 18,
    fontWeight: '700',
  },
  close: {
    color: '#7E93A0',
    fontSize: 20,
    paddingHorizontal: 6,
  },
  body: {
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  explainer: {
    color: '#A9BAC6',
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 14,
  },
  sectionLabel: {
    color: '#7E93A0',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 12,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  fieldLabel: {
    color: '#A9BAC6',
    fontSize: 12,
    marginBottom: 4,
  },
  input: {
    backgroundColor: '#1E2C3A',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 14,
    marginBottom: 10,
  },
  codeInput: {
    minHeight: 90,
    textAlignVertical: 'top',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  switchLabel: {
    color: '#E8ECEF',
    fontSize: 14,
  },
  primaryBtn: {
    marginTop: 14,
    backgroundColor: '#2B5278',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryBtn: {
    marginTop: 10,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#2B5278',
  },
  secondaryBtnText: {
    color: '#4FC3F7',
    fontSize: 14,
    fontWeight: '600',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  block: {
    marginTop: 14,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#1E2C3A',
  },
  code: {
    color: '#E8ECEF',
    fontSize: 11,
    lineHeight: 16,
  },
  fingerprint: {
    color: '#4FC3F7',
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: 1,
  },
  progressLine: {
    color: '#E8ECEF',
    fontSize: 14,
  },
  hint: {
    color: '#7E93A0',
    fontSize: 12,
    marginTop: 6,
    lineHeight: 17,
  },
  errorBox: {
    marginTop: 14,
    backgroundColor: '#3D1E1E',
    borderWidth: 1,
    borderColor: '#EF5350',
    borderRadius: 12,
    padding: 12,
  },
  errorText: {
    color: '#EF5350',
    fontSize: 13,
  },
  footerButton: {
    margin: 16,
    marginTop: 0,
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: '#2B5278',
    alignItems: 'center',
  },
  footerText: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '600',
  },
});
