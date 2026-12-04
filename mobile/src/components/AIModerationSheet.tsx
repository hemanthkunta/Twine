import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import AIService, {
  type AIModerationResult,
  type AISensitivity,
} from '../services/ai.service';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The conversation the check belongs to — shown in the header. */
  chatTitle?: string;
  /** The sheet was closed. */
  onClose: () => void;
}

/**
 * The three sensitivities the classifier understands.
 *
 * The descriptions are the server's own behaviour, not an aspiration:
 *
 *  - **LOW** — the phishing lures only. A match is a delete.
 *  - **MEDIUM** — LOW plus the toxic language. A toxic line is a warning.
 *  - **STRICT** — MEDIUM, but a toxic line becomes a delete and every
 *    external link is flagged.
 */
const SENSITIVITIES: Array<{
  id: AISensitivity;
  label: string;
  description: string;
}> = [
  { id: 'LOW', label: 'Low', description: 'Phishing only' },
  { id: 'MEDIUM', label: 'Medium', description: 'Phishing + toxic language' },
  { id: 'STRICT', label: 'Strict', description: 'Every link, strict tone' },
];

/**
 * The content-moderation check.
 *
 * The backend exposes one thing here: `POST /ai/moderate`, a keyword matcher
 * that classifies a text the caller submits. There is no bot in the chat, no
 * automatic deletion, no automatic warning and no audit log — so this sheet
 * asks for a text, sends it, and shows what the classifier answered. Nothing
 * else is claimed, and the sheet says so at the top.
 */
export default function AIModerationSheet({ visible, chatTitle, onClose }: Props) {
  const [sensitivity, setSensitivity] = useState<AISensitivity>('MEDIUM');
  const [text, setText] = useState('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<AIModerationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Every new check starts from a clean slate.
  useEffect(() => {
    if (!visible) {
      setText('');
      setResult(null);
      setError(null);
      setChecking(false);
    }
  }, [visible]);

  const runCheck = async () => {
    const trimmed = text.trim();
    if (!trimmed || checking) return;

    setChecking(true);
    setError(null);
    setResult(null);
    try {
      const answer = await AIService.moderateContent(trimmed, sensitivity);
      setResult(answer);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'The classifier could not be reached.',
      );
    } finally {
      setChecking(false);
    }
  };

  const actionColour =
    result?.action === 'DELETE'
      ? '#F87171'
      : result?.action === 'WARN'
        ? '#F5B942'
        : '#31C48D';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="ai-moderation-modal">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>🛡 Content moderation check</Text>
              {chatTitle ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  {chatTitle}
                </Text>
              ) : null}
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close"
              testID="ai-moderation-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {/* What this is, and what it is not. */}
            <View style={styles.disclosure}>
              <Text style={styles.disclosureTitle}>On-demand check only</Text>
              <Text style={styles.disclosureText} testID="ai-moderation-disclosure">
                Nothing here runs automatically. The server does not delete
                messages, does not post warnings in the chat and keeps no log of
                what was checked — this sheet sends the text you type to the
                classifier and shows its answer.
              </Text>
            </View>

            <Text style={styles.sectionLabel}>Sensitivity</Text>
            <View style={styles.sensitivityRow}>
              {SENSITIVITIES.map((option) => {
                const selected = sensitivity === option.id;
                return (
                  <TouchableOpacity
                    key={option.id}
                    onPress={() => setSensitivity(option.id)}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    style={[
                      styles.sensitivityButton,
                      selected && styles.sensitivityButtonSelected,
                    ]}
                    testID={`ai-moderation-sensitivity-${option.id}`}>
                    <Text
                      style={[
                        styles.sensitivityLabel,
                        selected && styles.sensitivityLabelSelected,
                      ]}>
                      {option.label}
                    </Text>
                    <Text style={styles.sensitivityDescription}>
                      {option.description}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={styles.sectionLabel}>Message to check</Text>
            <TextInput
              style={styles.input}
              value={text}
              onChangeText={setText}
              placeholder="Type the message you want the classifier to look at"
              placeholderTextColor="#5E7A8E"
              multiline
              testID="ai-moderation-text"
            />

            <TouchableOpacity
              style={[styles.runButton, (checking || !text.trim()) && styles.runButtonDisabled]}
              onPress={() => {
                void runCheck();
              }}
              disabled={checking || !text.trim()}
              accessibilityRole="button"
              testID="ai-moderation-run">
              {checking ? (
                <ActivityIndicator color="#E8ECEF" size="small" />
              ) : (
                <Text style={styles.runText}>Run the check</Text>
              )}
            </TouchableOpacity>

            {result ? (
              <View style={styles.resultBox} testID="ai-moderation-result">
                <View style={styles.resultHeader}>
                  <Text style={styles.resultTitle}>Classifier result</Text>
                  <Text
                    style={[styles.resultAction, { color: actionColour }]}
                    testID="ai-moderation-action">
                    {result.action}
                    {result.category ? ` · ${result.category}` : ''}
                  </Text>
                </View>
                <Text style={styles.resultReason}>
                  {result.reason ??
                    'The classifier found no pattern to flag.'}
                </Text>
                <Text style={styles.resultNote}>
                  This is what the server would answer. It does not act on the
                  message.
                </Text>
              </View>
            ) : null}

            {error ? (
              <View style={styles.errorBox} testID="ai-moderation-error">
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}
          </ScrollView>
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
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#2A3A4A',
    maxHeight: '88%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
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
    marginTop: 2,
  },
  closeButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  closeIcon: {
    color: '#7E93A0',
    fontSize: 16,
  },
  body: {
    paddingHorizontal: 16,
  },
  bodyContent: {
    paddingVertical: 14,
  },
  disclosure: {
    backgroundColor: '#2A2410',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#5A4A16',
    padding: 12,
    marginBottom: 10,
  },
  disclosureTitle: {
    color: '#F5B942',
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 3,
  },
  disclosureText: {
    color: '#E4D9AE',
    fontSize: 12,
    lineHeight: 17,
  },
  sectionLabel: {
    color: '#7E93A0',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 10,
    marginBottom: 6,
  },
  sensitivityRow: {
    flexDirection: 'row',
    gap: 8,
  },
  sensitivityButton: {
    flex: 1,
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  sensitivityButtonSelected: {
    borderColor: '#8B5CF6',
    backgroundColor: '#241C3A',
  },
  sensitivityLabel: {
    color: '#E8ECEF',
    fontSize: 12,
    fontWeight: '700',
  },
  sensitivityLabelSelected: {
    color: '#C4B5FD',
  },
  sensitivityDescription: {
    color: '#7E93A0',
    fontSize: 10,
    marginTop: 2,
    textAlign: 'center',
  },
  input: {
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 13,
    minHeight: 90,
    textAlignVertical: 'top',
  },
  runButton: {
    marginTop: 12,
    backgroundColor: '#4C1D95',
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  runButtonDisabled: {
    opacity: 0.5,
  },
  runText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '700',
  },
  resultBox: {
    marginTop: 12,
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 12,
  },
  resultHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 5,
  },
  resultTitle: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '700',
  },
  resultAction: {
    fontSize: 11,
    fontWeight: '700',
  },
  resultReason: {
    color: '#A9B6C2',
    fontSize: 12,
    lineHeight: 17,
  },
  resultNote: {
    color: '#5E7A8E',
    fontSize: 11,
    marginTop: 6,
  },
  errorBox: {
    marginTop: 12,
    backgroundColor: '#2A1416',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#5A1F22',
    padding: 12,
  },
  errorText: {
    color: '#F87171',
    fontSize: 12,
    lineHeight: 17,
  },
});
