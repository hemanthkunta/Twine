import React from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

/**
 * AttachMenuSheet — the menu of "everything a message can be besides text".
 *
 * ## Why this is a sheet and not an `Alert`
 *
 * The menu used to be an `Alert.alert` with one button per entry. That works
 * on iOS and **silently loses everything after the third button on Android**:
 * React Native's Android implementation keeps only three buttons
 * (`Alert.js`: *"At most three buttons (neutral, negative, positive). Ignore
 * rest."*). The phone's menu has eight entries — Cancel, Photo, Video, File,
 * Poll, Schedule, Scheduled and Ask Aether AI — so on the phone's own
 * platform the **poll composer, the scheduled-message composer, the list of
 * pending scheduled messages and the AI copilot trigger were all
 * unreachable**. The dialog showed "Cancel / Photo / Video" and the rest
 * simply did not exist.
 *
 * A sheet has no such limit: every entry the caller offers is rendered and
 * reachable.
 *
 * ## The menu never offers what the app cannot do
 *
 * An entry appears only when the caller can actually carry it out. The
 * "File" entry needs `onSendFile`; the phone has no document picker
 * (`expo-document-picker` is not installed) and its media handler refuses a
 * file outright, so the entry is not offered at all rather than offered and
 * then failed.
 */
export interface AttachMenuOption {
  /** What the entry does — also the test id suffix. */
  key: string;
  /** The label the user reads. */
  label: string;
  /** The glyph beside the label. */
  icon?: string;
  /** Why the entry cannot be used right now. */
  disabledReason?: string;
}

interface Props {
  visible: boolean;
  title?: string;
  subtitle?: string;
  options: AttachMenuOption[];
  onSelect: (key: string) => void;
  onClose: () => void;
}

export default function AttachMenuSheet({
  visible,
  title = 'Attach',
  subtitle = 'Choose what to send',
  options,
  onSelect,
  onClose,
}: Props) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="attach-menu-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.subtitle}>{subtitle}</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="attach-menu-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {options.map((option) => {
              const disabled = Boolean(option.disabledReason);
              return (
                <TouchableOpacity
                  key={option.key}
                  onPress={() => {
                    if (disabled) return;
                    onSelect(option.key);
                  }}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityState={{ disabled }}
                  style={[styles.option, disabled && styles.optionDisabled]}
                  testID={`attach-menu-option-${option.key}`}
                >
                  {option.icon ? (
                    <Text style={styles.optionIcon}>{option.icon}</Text>
                  ) : null}
                  <View style={styles.optionText}>
                    <Text style={styles.optionLabel}>{option.label}</Text>
                    {option.disabledReason ? (
                      <Text style={styles.optionReason}>{option.disabledReason}</Text>
                    ) : null}
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          <TouchableOpacity
            onPress={onClose}
            style={styles.cancelButton}
            accessibilityRole="button"
            testID="attach-menu-cancel"
          >
            <Text style={styles.cancelText}>Cancel</Text>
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
  list: {
    maxHeight: 340,
  },
  listContent: {
    gap: 8,
    paddingVertical: 4,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E2A38',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  optionDisabled: {
    opacity: 0.55,
  },
  optionIcon: {
    color: '#4FC3F7',
    fontSize: 16,
    width: 22,
    textAlign: 'center',
  },
  optionText: {
    flex: 1,
  },
  optionLabel: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  optionReason: {
    color: '#7E93A0',
    fontSize: 11,
    lineHeight: 16,
  },
  cancelButton: {
    backgroundColor: '#0F1822',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    paddingVertical: 10,
    alignItems: 'center',
  },
  cancelText: {
    color: '#7E93A0',
    fontSize: 14,
    fontWeight: '700',
  },
});
