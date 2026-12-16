import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AIService, { type AISummary } from '../services/ai.service';
import type { DeviceDigest } from '../services/deviceDigest';
import { translatedHighlights } from '../services/phrasebook';

interface Props {
  local?: DeviceDigest;
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The conversation to summarise. */
  chatId: string;
  /** The conversation's title — shown in the header. */
  chatTitle?: string;
  /** The sheet was closed. */
  onClose: () => void;
}

/**
 * The conversation summary.
 *
 * The sheet asks the server for the summary of the open conversation and
 * shows **the server's own answer** — the overview, the key points, the
 * action items and the tone it read.
 *
 * The note at the top matters. The summary is built from the messages the
 * server can read, and in an end-to-end encrypted chat that is none of them:
 * the server answers that it has no readable text, and the sheet shows that
 * answer instead of pretending to have understood the thread.
 */
export default function AISummarySheet({ visible, chatId, chatTitle, onClose, local }: Props) {
  const [serverSummary, setSummary] = useState<AISummary | null>(null);
  const summary = local ?? serverSummary;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || local) {
      setSummary(null);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setSummary(null);

    AIService.summarizeChat(chatId)
      .then((result) => {
        if (!cancelled) setSummary(result);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'The summary could not be fetched.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [visible, chatId, local]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="ai-summary-modal">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>{local ? 'On-device highlights' : '✨ Conversation summary'}</Text>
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
              testID="ai-summary-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            <Text style={styles.note} testID="ai-summary-note">
              {local ? 'Excerpts from up to 100 loaded messages. Disappearing messages are excluded. Requests may already be resolved.'
                : 'The summary is built from the messages the server can read. In an end-to-end encrypted chat the server never sees the text — it says so instead of guessing.'}
            </Text>

            {loading ? (
              <View style={styles.stateBox} testID="ai-summary-loading">
                <ActivityIndicator color="#4FC3F7" />
                <Text style={styles.stateText}>Summarising…</Text>
              </View>
            ) : error ? (
              <View style={styles.stateBox} testID="ai-summary-error">
                <Text style={styles.errorTitle}>The summary failed</Text>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : summary ? (
              <>
                <View style={styles.summaryBox}>
                  <Text style={styles.summaryText} testID="ai-summary-text">
                    {summary.summary}
                  </Text>
                </View>

                {local && <PhraseTranslations digest={local} />}
                <Text style={styles.sectionLabel}>Key takeaways</Text>
                {summary.keyPoints.length === 0 ? (
                  <Text style={styles.emptyText} testID="ai-summary-no-key-points">
                    {local ? 'No other highlights.' : 'None — the server had no readable text to draw them from.'}
                  </Text>
                ) : (
                  summary.keyPoints.map((point, index) => (
                    <View key={index} style={styles.bulletRow}>
                      <Text style={styles.bullet}>✓</Text>
                      <Text style={styles.bulletText}>{point}</Text>
                    </View>
                  ))
                )}

                <Text style={styles.sectionLabel}>Action items</Text>
                {summary.actionItems.length === 0 ? (
                  <Text style={styles.emptyText} testID="ai-summary-no-action-items">
                    None.
                  </Text>
                ) : (
                  summary.actionItems.map((item, index) => (
                    <View key={index} style={styles.bulletRow}>
                      <Text style={styles.dot}>•</Text>
                      <Text style={styles.bulletText}>{item}</Text>
                    </View>
                  ))
                )}

                {!local && serverSummary && <><Text style={styles.sectionLabel}>Tone</Text>
                <Text style={styles.sentiment} testID="ai-summary-sentiment">
                  {serverSummary.sentiment}
                </Text>
                </>}
              </>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function PhraseTranslations({digest}:{digest:DeviceDigest}) {
  const [open,setOpen] = useState(false);
  return <View>
    <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded:open}} onPress={()=>setOpen(!open)}>
      <Text style={{color:'#80dfff',paddingVertical:12}}>Offline phrase translations {open ? '−' : '+'}</Text>
    </TouchableOpacity>
    {open && <>
      <Text style={styles.note}>Common phrases only · English, Hindi and Telugu</Text>
      <Text style={styles.summaryText}>{translatedHighlights(digest)}</Text>
    </>}
  </View>;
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
    gap: 6,
  },
  note: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 8,
  },
  stateBox: {
    alignItems: 'center',
    paddingVertical: 28,
    gap: 8,
  },
  stateText: {
    color: '#7E93A0',
    fontSize: 13,
  },
  errorTitle: {
    color: '#F87171',
    fontSize: 15,
    fontWeight: '700',
  },
  errorText: {
    color: '#EF5350',
    fontSize: 13,
    textAlign: 'center',
  },
  summaryBox: {
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 12,
    marginBottom: 8,
  },
  summaryText: {
    color: '#E8ECEF',
    fontSize: 13,
    lineHeight: 19,
  },
  sectionLabel: {
    color: '#4FC3F7',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 10,
    marginBottom: 4,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 3,
  },
  bullet: {
    color: '#31C48D',
    fontSize: 13,
    marginRight: 6,
  },
  dot: {
    color: '#F5B942',
    fontSize: 13,
    marginRight: 6,
  },
  bulletText: {
    flex: 1,
    color: '#D7DEE4',
    fontSize: 13,
    lineHeight: 18,
  },
  emptyText: {
    color: '#7E93A0',
    fontSize: 12,
    fontStyle: 'italic',
  },
  sentiment: {
    color: '#E8ECEF',
    fontSize: 13,
  },
});
