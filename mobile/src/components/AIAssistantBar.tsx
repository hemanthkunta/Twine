import React from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { SmartReplyReason } from '../types';

interface Props {
  local?: boolean;
  /** The quick replies the server suggested for this conversation. */
  smartReplies: string[];
  /** The user tapped a quick reply — the composer takes the text. */
  onSelectReply: (replyText: string) => void;
  /** The user asked for a summary of the conversation. */
  onOpenSummary: () => void;
  /** The quick replies are on their way. */
  loadingReplies?: boolean;
  /**
   * Why the server sent no suggestions.
   *
   * The reason comes from the **server**, because the phone cannot work it
   * out: a chat the phone seals *now* can still hold an older plaintext
   * history, and a chat the phone does not seal can still hold sealed
   * messages. The bar used to guess from the chat's own encryption flag and
   * told the user that the server could not read a conversation it reads
   * perfectly well — on the phone that was a conversation whose summary
   * listed a dozen readable messages and whose reply bar claimed the server
   * could not read it.
   *
   * An unknown reason claims nothing.
   */
  reason?: SmartReplyReason;
}

/**
 * The caption for an empty suggestion list.
 *
 * Each sentence is true only in the case it names.
 */
export function smartReplyEmptyReason(reason?: SmartReplyReason): string {
  switch (reason) {
    case 'unreadable':
      return 'No suggestions — the server cannot read this conversation.';
    case 'own_message':
      return 'No suggestions — the last message is yours.';
    case 'no_human_message':
      return 'No suggestions — nobody has said anything yet.';
    case 'no_messages':
      return 'No suggestions — there is nothing here yet.';
    default:
      return 'No suggestions for now.';
  }
}

/**
 * The AI bar above the composer.
 *
 * This is the phone's answer to the browser's `AIAssistantBar`: the quick
 * replies the server suggests for this conversation, and the button that
 * summarises it.
 *
 * Two things it deliberately does not do:
 *
 *  - It never invents a suggestion. The pills are exactly what
 *    `GET /ai/smart-replies/:chatId` returned; an empty list means the bar
 *    shows the summary button and nothing else. The server answers with an
 *    empty list when it has nothing to offer **and says why**, and the bar
 *    repeats that reason rather than guessing one.
 *  - It never claims the summary knows more than it does. The summary sheet
 *    shows the server's own words.
 */
export default function AIAssistantBar({
  local,
  smartReplies,
  onSelectReply,
  onOpenSummary,
  loadingReplies = false,
  reason = 'unknown',
}: Props) {
  const hasReplies = smartReplies.length > 0;
  const emptyReason = local ? 'No local suggestions yet.' : smartReplyEmptyReason(reason);

  return (
    <View style={styles.wrapper} testID="ai-assistant-bar">
      <View style={styles.row}>
        <View style={styles.repliesBox}>
          <Text style={styles.label}>{local ? 'On device' : '✨ AI Replies:'}</Text>
          {hasReplies ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.pillRow}
              keyboardShouldPersistTaps="handled">
              {smartReplies.map((reply, index) => (
                <TouchableOpacity
                  key={`${reply}-${index}`}
                  style={styles.pill}
                  onPress={() => onSelectReply(reply)}
                  accessibilityRole="button"
                  testID={`ai-smart-reply-${index}`}>
                  <Text style={styles.pillText} numberOfLines={1}>
                    {reply}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          ) : (
            <Text style={styles.emptyText} testID="ai-no-replies" numberOfLines={1}>
              {loadingReplies ? 'Thinking…' : emptyReason}
            </Text>
          )}
        </View>

        <TouchableOpacity
          style={styles.summarizeButton}
          onPress={onOpenSummary}
          accessibilityRole="button"
          accessibilityLabel="Summarize this conversation"
          testID="ai-open-summary">
          <Text style={styles.summarizeText}>Summarize</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#0E1621',
    borderTopWidth: 1,
    borderTopColor: '#1C2836',
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  repliesBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    marginRight: 8,
  },
  label: {
    color: '#4FC3F7',
    fontSize: 11,
    fontWeight: '700',
    marginRight: 6,
  },
  pillRow: {
    alignItems: 'center',
  },
  pill: {
    backgroundColor: '#182533',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#243444',
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginRight: 6,
  },
  pillText: {
    color: '#E8ECEF',
    fontSize: 12,
  },
  emptyText: {
    color: '#7E93A0',
    fontSize: 11,
    flexShrink: 1,
  },
  summarizeButton: {
    backgroundColor: '#16324D',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2F88FF',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  summarizeText: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '700',
  },
});
