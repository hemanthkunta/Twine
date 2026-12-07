import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  E2EE_SCHEDULING_REFUSAL,
  ScheduledMessageService,
  type ScheduledMessage,
} from '../services/scheduled.service';

interface Props {
  chatId: string;
  chatTitle?: string;
  /** Whether the chat is end-to-end encrypted. */
  isE2ee?: boolean;
  onClose: () => void;
  /** Told about the message the server queued. */
  onScheduled?: (m: ScheduledMessage) => void;
}

/** `YYYY-MM-DDTHH:mm` — the local form the time field shows. */
function formatLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * Read the time the user typed.
 *
 * Two forms are accepted:
 *
 *  - `YYYY-MM-DDTHH:mm` (or `YYYY-MM-DD HH:mm`) — a *local* time, the way a
 *    person thinks about "tomorrow at nine". It is the phone's own timezone.
 *  - A full ISO timestamp with a zone (`2026-12-01T09:00:00.000Z` or
 *    `…+02:00`) — unambiguous, and used as it is.
 *
 * Anything else is not a date. `new Date('tomorrow')` happens to be invalid in
 * V8 but `new Date('12/01/2026')` is *valid* and means something the user did
 * not ask for, so the form is checked against the pattern first.
 *
 * Returns `null` for a value that is not a date.
 */
export function parseWhen(value: string): Date | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return null;

  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (local) {
    const [, y, mo, d, h, mi, s] = local;
    const date = new Date(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(h),
      Number(mi),
      s ? Number(s) : 0,
    );
    // A rolled-over date (the 31st of February) is not the date the user
    // typed — `new Date(2026, 1, 31)` is the 3rd of March.
    if (
      date.getFullYear() !== Number(y) ||
      date.getMonth() !== Number(mo) - 1 ||
      date.getDate() !== Number(d)
    ) {
      return null;
    }
    return date;
  }

  const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(
    trimmed,
  );
  if (!zoned) return null;

  const parsed = new Date(trimmed);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * The example the time field shows.
 *
 * It is **tomorrow at nine**, computed from the phone's own clock — never a
 * fixed date written into the source. A fixed example expires: the sheet
 * would then tell a person to type a time in the past, and the sheet would
 * refuse it ("Pick a time in the future") with the very example it had just
 * given. The example has to stay in the future for as long as the build
 * exists.
 */
export function exampleWhenText(now: Date = new Date()): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return formatLocalInput(tomorrow);
}

/** The quick presets the time field offers. */
const PRESETS: Array<{ key: string; label: string; at: () => Date }> = [
  {
    key: '15m',
    label: 'In 15 min',
    at: () => new Date(Date.now() + 15 * 60 * 1000),
  },
  {
    key: '1h',
    label: 'In 1 hour',
    at: () => new Date(Date.now() + 60 * 60 * 1000),
  },
  {
    key: 'tomorrow',
    label: 'Tomorrow 9:00',
    at: () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(9, 0, 0, 0);
      return tomorrow;
    },
  },
];

/**
 * ScheduleMessageSheet — queue a message for later.
 *
 * The sheet renders an always-visible modal: the parent renders it only when
 * it wants it on screen.
 *
 * What the user is told, and why:
 *
 *  - **The body is stored on the server in plaintext.** The backend keeps the
 *    scheduled text in the `scheduled_messages` table, in the clear. That is
 *    true for every chat, encrypted or not, and the sheet says so instead of
 *    implying the message is still private.
 *  - **The message goes out on the next sweep, about every 15 seconds.** The
 *    server dispatches due messages every 15 s, so "9:00" means "the sweep
 *    after 9:00", not "9:00 sharp".
 *  - **An encrypted chat cannot be scheduled.** The server would store the
 *    plaintext and send the message unencrypted, which is exactly what the
 *    E2EE promise rules out. The submit button is disabled, the reason is on
 *    screen, and the service refuses the request as well — so the refusal
 *    does not depend on the button being disabled.
 */
export default function ScheduleMessageSheet({
  chatId,
  chatTitle,
  isE2ee,
  onClose,
  onScheduled,
}: Props) {
  const [content, setContent] = useState('');
  const [whenText, setWhenText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const when = useMemo(() => parseWhen(whenText), [whenText]);
  const hasContent = content.trim().length > 0;
  const isPast = when !== null && when.getTime() <= Date.now();
  const canSubmit = hasContent && when !== null && !isPast && !isE2ee && !submitting;

  /** Why the button is greyed out — the honest reason, never a bare "no". */
  const disabledReason = isE2ee
    ? 'Scheduling is disabled for an encrypted chat — the server would store the message in plaintext.'
    : !hasContent
      ? 'Write the message first.'
      : when === null
        ? `Enter a valid date and time, for example ${exampleWhenText()}.`
        : isPast
          ? 'Pick a time in the future.'
          : null;

  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    setWhenText(formatLocalInput(preset.at()));
    setError(null);
  };

  const submit = async () => {
    if (!canSubmit || !when) return;
    setSubmitting(true);
    setError(null);
    try {
      const scheduled = await ScheduledMessageService.schedule({
        chatId,
        content: content.trim(),
        scheduledAt: when.toISOString(),
        isE2ee,
      });
      onScheduled?.(scheduled);
      onClose();
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not schedule the message: ${err.message}`
          : 'Could not schedule the message',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="schedule-sheet-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>Schedule Message</Text>
              {chatTitle ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  {chatTitle}
                </Text>
              ) : null}
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="schedule-sheet-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.label}>Message</Text>
          <TextInput
            style={[styles.input, styles.contentInput]}
            value={content}
            onChangeText={setContent}
            placeholder="What should be sent later?"
            placeholderTextColor="#5C7183"
            multiline
            testID="schedule-sheet-content"
          />

          <Text style={styles.label}>Send at</Text>
          <TextInput
            style={styles.input}
            value={whenText}
            onChangeText={setWhenText}
            placeholder={exampleWhenText()}
            placeholderTextColor="#5C7183"
            autoCapitalize="none"
            autoCorrect={false}
            testID="schedule-sheet-when"
          />

          <View style={styles.presetRow}>
            {PRESETS.map((preset) => (
              <TouchableOpacity
                key={preset.key}
                onPress={() => applyPreset(preset)}
                style={styles.presetButton}
                testID={`schedule-sheet-preset-${preset.key}`}
                accessibilityRole="button"
              >
                <Text style={styles.presetText}>{preset.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {isE2ee ? (
            <Text style={styles.e2eeWarning} testID="schedule-sheet-e2ee-warning">
              {E2EE_SCHEDULING_REFUSAL}
            </Text>
          ) : null}

          <Text style={styles.caveat} testID="schedule-sheet-plaintext-warning">
            The server stores the scheduled text in plaintext — only schedule a message you are
            willing to have readable on the server.
          </Text>
          <Text style={styles.caveat} testID="schedule-sheet-sweep-warning">
            The message is sent when the server&apos;s sweep runs — about every 15 seconds after
            its time, not exactly at it.
          </Text>

          {error ? (
            <Text style={styles.error} testID="schedule-sheet-error">
              {error}
            </Text>
          ) : null}

          {disabledReason ? (
            <Text style={styles.disabledReason} testID="schedule-sheet-disabled-reason">
              {disabledReason}
            </Text>
          ) : null}

          <TouchableOpacity
            onPress={submit}
            disabled={!canSubmit}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSubmit }}
            style={[styles.submitButton, !canSubmit && styles.submitButtonDisabled]}
            testID="schedule-sheet-submit"
          >
            {submitting ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <Text style={styles.submitText}>Schedule</Text>
            )}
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
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: '#17212B',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#242F3D',
    padding: 16,
    gap: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerText: {
    flex: 1,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    color: '#7E93A0',
    fontSize: 12,
  },
  closeButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeIcon: {
    color: '#7E93A0',
    fontSize: 16,
  },
  label: {
    color: '#7E93A0',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  input: {
    backgroundColor: '#0F1822',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    color: '#E8ECEF',
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  contentInput: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetButton: {
    backgroundColor: '#1E2A38',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  presetText: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '700',
  },
  caveat: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
  },
  e2eeWarning: {
    color: '#F87171',
    fontSize: 12,
    lineHeight: 17,
  },
  error: {
    color: '#F87171',
    fontSize: 12,
    lineHeight: 17,
  },
  disabledReason: {
    color: '#E8ECEF',
    fontSize: 12,
    lineHeight: 17,
  },
  submitButton: {
    backgroundColor: '#2F88FF',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  submitButtonDisabled: {
    backgroundColor: '#2B3A4C',
  },
  submitText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
