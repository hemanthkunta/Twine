import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AIService, {
  AI_TARGET_LANGUAGES,
  type AITranslation,
} from '../services/ai.service';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The text to translate — the body of the message the user chose. */
  text: string;
  /** The sheet was closed. */
  onClose: () => void;
}

/**
 * The translate action.
 *
 * The sheet sends the text to `POST /ai/translate` and shows the server's
 * answer.
 *
 * It also says what that answer **is**. The server's translator labels the
 * language — it prefixes the text with a flag and the language code instead
 * of translating it — so a label that read "Translation" would over-claim.
 * The sheet calls it what it is: the server's language label for the text.
 */
export default function AITranslateSheet({ visible, text, onClose }: Props) {
  const [targetLang, setTargetLang] = useState('es');
  const [translation, setTranslation] = useState<AITranslation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Numbers every request, so only the newest answer is applied. */
  const requestId = useRef(0);

  useEffect(() => {
    if (!visible) {
      setTranslation(null);
      setError(null);
      setLoading(false);
    }
  }, [visible]);

  /**
   * Ask the server to label the text.
   *
   * The request runs when the sheet opens, for the language that is already
   * selected, so the sheet has an answer to show. Opening it to an empty
   * card and a "tap a language first" hint made the sheet's own promise —
   * "the line above is the server's own answer" — untrue until the user
   * happened to guess which button to press.
   *
   * Every request takes a number, and only the newest answer is applied: a
   * slow answer for the old language must not overwrite the answer for the
   * language the user actually picked.
   */
  useEffect(() => {
    if (!visible) return;
    if (!text.trim()) return;

    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    setTranslation(null);

    const load = async () => {
      try {
        const answer = await AIService.translateMessage(text, targetLang);
        if (id !== requestId.current) return;
        setTranslation(answer);
      } catch (err) {
        if (id !== requestId.current) return;
        setError(
          err instanceof Error
            ? err.message
            : 'The server could not label this text.',
        );
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    };

    void load();
    // The sheet opens once per message; a new `text` is a new request.
    // `targetLang` is deliberately not a dependency: picking a language is
    // handled by `run`, which would otherwise fetch twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, text]);

  const run = async (lang: string) => {
    if (!text.trim() || loading) return;
    const id = ++requestId.current;
    setTargetLang(lang);
    setLoading(true);
    setError(null);
    setTranslation(null);
    try {
      const answer = await AIService.translateMessage(text, lang);
      if (id !== requestId.current) return;
      setTranslation(answer);
    } catch (err) {
      if (id !== requestId.current) return;
      setError(
        err instanceof Error
          ? err.message
          : 'The server could not label this text.',
      );
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  };

  const languageName =
    AI_TARGET_LANGUAGES.find((language) => language.code === targetLang)?.label ??
    targetLang;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="ai-translate-modal">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>🌐 Translate</Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close"
              testID="ai-translate-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            <Text style={styles.original} testID="ai-translate-original" numberOfLines={4}>
              {text}
            </Text>

            <Text style={styles.sectionLabel}>Target language</Text>
            <View style={styles.languageRow}>
              {AI_TARGET_LANGUAGES.map((language) => {
                const selected = targetLang === language.code;
                return (
                  <TouchableOpacity
                    key={language.code}
                    onPress={() => {
                      void run(language.code);
                    }}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: loading }}
                    style={[
                      styles.languageButton,
                      selected && styles.languageButtonSelected,
                    ]}
                    testID={`ai-translate-lang-${language.code}`}>
                    <Text
                      style={[
                        styles.languageText,
                        selected && styles.languageTextSelected,
                      ]}>
                      {language.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {loading ? (
              <View style={styles.stateBox} testID="ai-translate-loading">
                <ActivityIndicator color="#4FC3F7" />
                <Text style={styles.stateText}>Asking the server…</Text>
              </View>
            ) : error ? (
              <View style={styles.errorBox} testID="ai-translate-error">
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : translation ? (
              <View style={styles.resultBox} testID="ai-translate-result">
                <Text style={styles.resultLabel}>
                  Server label for {languageName}
                </Text>
                <Text style={styles.resultText}>{translation.translated}</Text>
              </View>
            ) : null}

            <View style={styles.disclosure}>
              <Text style={styles.disclosureTitle}>What this is</Text>
              <Text style={styles.disclosureText} testID="ai-translate-disclosure">
                The server's translator labels the language of the text — it
                does not translate it. The line above is the server's own
                answer, shown as it came.
              </Text>
            </View>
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
    maxHeight: '85%',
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
  title: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '700',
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
  original: {
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 12,
    color: '#D7DEE4',
    fontSize: 13,
    lineHeight: 18,
  },
  sectionLabel: {
    color: '#7E93A0',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 12,
    marginBottom: 6,
  },
  languageRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  languageButton: {
    backgroundColor: '#0F1822',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#243444',
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  languageButtonSelected: {
    borderColor: '#4FC3F7',
    backgroundColor: '#16324D',
  },
  languageText: {
    color: '#D7DEE4',
    fontSize: 12,
    fontWeight: '600',
  },
  languageTextSelected: {
    color: '#4FC3F7',
  },
  stateBox: {
    alignItems: 'center',
    paddingVertical: 22,
    gap: 8,
  },
  stateText: {
    color: '#7E93A0',
    fontSize: 13,
  },
  resultBox: {
    marginTop: 12,
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 12,
  },
  resultLabel: {
    color: '#4FC3F7',
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 4,
  },
  resultText: {
    color: '#E8ECEF',
    fontSize: 14,
    lineHeight: 20,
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
  disclosure: {
    marginTop: 12,
    backgroundColor: '#16232E',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#2A3A4A',
    padding: 12,
  },
  disclosureTitle: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 3,
  },
  disclosureText: {
    color: '#A9B6C2',
    fontSize: 12,
    lineHeight: 17,
  },
});
