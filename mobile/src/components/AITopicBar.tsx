import React, { useEffect, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AIService, { type AITopicSuggestions } from '../services/ai.service';

interface Props {
  /** Whether the bar is on screen — only a group or a channel has topics. */
  visible: boolean;
  /** The conversation the topics belong to. */
  chatId: string;
  /** The conversation's title — the server suggests a rename from it. */
  chatTitle?: string;
  /** The user tapped a topic — the composer takes it. */
  onSelectTopic?: (topic: string) => void;
}

/**
 * The topics the server derived from a group's messages.
 *
 * The topics come from the text the server can actually read, so an
 * encrypted group answers with an empty list. The bar then says so instead
 * of showing a fixed set of hashtags that would claim the group talks about
 * something it does not.
 */
export default function AITopicBar({
  visible,
  chatId,
  chatTitle,
  onSelectTopic,
}: Props) {
  const [suggestions, setSuggestions] = useState<AITopicSuggestions | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible) {
      setSuggestions(null);
      setFailed(false);
      return;
    }

    let cancelled = false;
    setFailed(false);

    AIService.suggestGroupTopics(chatId, chatTitle)
      .then((result) => {
        if (!cancelled) setSuggestions(result);
      })
      .catch(() => {
        // The topics are a suggestion, not a feature the chat depends on: a
        // failure hides the bar and leaves the conversation alone.
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [visible, chatId, chatTitle]);

  if (!visible || failed) return null;

  const topics = suggestions?.suggestedTopics ?? [];
  if (topics.length === 0) return null;

  return (
    <View style={styles.wrapper} testID="ai-topic-bar">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        keyboardShouldPersistTaps="handled">
        {topics.map((topic) => (
          <TouchableOpacity
            key={topic}
            style={styles.topic}
            onPress={() => onSelectTopic?.(topic)}
            accessibilityRole="button"
            testID={`ai-topic-${topic}`}>
            <Text style={styles.topicText}>{topic}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
      {suggestions?.activitySummary ? (
        <Text style={styles.activity} numberOfLines={1} testID="ai-topic-activity">
          {suggestions.activitySummary}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#141F2A',
    borderBottomWidth: 1,
    borderBottomColor: '#22303F',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  row: {
    alignItems: 'center',
  },
  topic: {
    backgroundColor: '#16324D',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2F88FF',
    paddingHorizontal: 9,
    paddingVertical: 3,
    marginRight: 6,
  },
  topicText: {
    color: '#4FC3F7',
    fontSize: 11,
    fontWeight: '600',
  },
  activity: {
    color: '#7E93A0',
    fontSize: 10,
    marginTop: 4,
  },
});
