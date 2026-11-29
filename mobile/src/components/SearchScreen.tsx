import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SearchService, SEARCH_MAX_RESULTS } from '../services/search.service';
import type { Message } from '../types';

/** How long the user has to stop typing before the search is sent. */
const SEARCH_DEBOUNCE_MS = 250;

interface Props {
  /** Scope the search to one chat — the phone's "search in conversation". */
  scopeChatId?: string | null;
  /** Called with the message the user tapped. */
  onSelectResult?: (message: Message) => void;
}

/** What a message without a text body is shown as. */
const TYPE_LABELS: Partial<Record<Message['type'], string>> = {
  IMAGE: '📷 Photo',
  VIDEO: '🎬 Video',
  AUDIO: '🎵 Audio',
  VOICE: '🎤 Voice message',
  FILE: '📎 File',
  LOCATION: '📍 Location',
  POLL: '📊 Poll',
};

function formatDate(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/**
 * SearchScreen — the phone's message search.
 *
 * The screen owns the whole search: the query, the request, the states the
 * user can be in (loading, empty, failed, results) and the note that says
 * out loud what the backend can and cannot search.
 *
 * That note matters. The backend's search is plaintext-only by design —
 * `MessageService.searchMessages` skips every row that carries a ciphertext
 * payload, because an E2EE message's text only exists on the participants'
 * devices. A search that quietly skipped those conversations would look like
 * a complete answer, so the limit is stated on the screen instead of being
 * left for the user to discover.
 */
export default function SearchScreen({ scopeChatId, onSelectResult }: Props) {
  const [query, setQuery] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The query the results on screen belong to. */
  const [searchedQuery, setSearchedQuery] = useState('');
  /** Bumped for every search, so a stale answer cannot overwrite a newer one. */
  const requestId = useRef(0);
  /** Bumped by "Try again" to re-run the current query. */
  const [retryToken, setRetryToken] = useState(0);

  const trimmed = query.trim();

  useEffect(() => {
    if (!trimmed) {
      setMessages([]);
      setError(null);
      setLoading(false);
      setSearchedQuery('');
      return;
    }

    const id = ++requestId.current;
    setLoading(true);
    setError(null);

    const timer = setTimeout(async () => {
      try {
        const result = await SearchService.searchMessages({
          query: trimmed,
          chatId: scopeChatId ?? undefined,
        });
        if (id !== requestId.current) return;
        setMessages(result.messages);
        setSearchedQuery(result.query);
      } catch (err) {
        if (id !== requestId.current) return;
        // A failed search shows no rows at all: the previous results do not
        // belong to this query, and a failure is not "nothing matched".
        setMessages([]);
        setSearchedQuery(trimmed);
        setError(err instanceof Error ? err.message : 'Search failed');
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      // A search that is still in flight belongs to a query the user has
      // already replaced (or to a screen that has been closed): its answer
      // must not land on top of the newer one.
      requestId.current++;
    };
  }, [trimmed, scopeChatId, retryToken]);

  const renderResult = ({ item }: { item: Message }) => (
    <TouchableOpacity
      style={styles.resultRow}
      onPress={() => onSelectResult?.(item)}
      activeOpacity={0.7}
      testID={`search-result-${item.id}`}>
      <View style={styles.resultHeader}>
        <Text style={styles.resultSender} numberOfLines={1}>
          {item.sender?.display_name || item.sender?.username || 'Unknown'}
        </Text>
        <Text style={styles.resultDate}>{formatDate(item.created_at)}</Text>
      </View>
      <Text style={styles.resultBody} numberOfLines={3}>
        {item.content_text || TYPE_LABELS[item.type] || 'Message'}
      </Text>
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Search</Text>
        {scopeChatId ? (
          <Text style={styles.scopeBadge} testID="search-scope-badge">
            THIS CHAT
          </Text>
        ) : null}
      </View>

      <View style={styles.searchBar}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder={
            scopeChatId ? 'Search in this conversation…' : 'Search messages…'
          }
          placeholderTextColor="#5E7A8E"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          testID="search-input"
        />
      </View>

      <Text style={styles.note} testID="search-plaintext-note">
        Search covers unencrypted messages only. Encrypted (E2EE) message
        contents stay on your devices and are not searched here.
      </Text>

      {loading ? (
        <View style={styles.stateBox} testID="search-loading">
          <ActivityIndicator color="#4FC3F7" />
          <Text style={styles.stateText}>Searching…</Text>
        </View>
      ) : error ? (
        <View style={styles.stateBox} testID="search-error">
          <Text style={styles.errorTitle}>Search failed</Text>
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity
            style={styles.retryButton}
            onPress={() => setRetryToken((token) => token + 1)}
            testID="search-retry">
            <Text style={styles.retryText}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : !trimmed ? (
        <View style={styles.stateBox} testID="search-hint">
          <Text style={styles.stateTitle}>Find a message</Text>
          <Text style={styles.stateText}>
            {scopeChatId
              ? 'Results are limited to this conversation.'
              : 'Type a word to search your chats.'}
          </Text>
        </View>
      ) : messages.length === 0 ? (
        <View style={styles.stateBox} testID="search-empty">
          <Text style={styles.stateTitle}>No messages found</Text>
          <Text style={styles.stateText}>Nothing matches “{searchedQuery}”.</Text>
        </View>
      ) : (
        <>
          <View style={styles.resultMeta}>
            <Text style={styles.resultCount} testID="search-result-count">
              {messages.length} {messages.length === 1 ? 'result' : 'results'}
            </Text>
            <Text style={styles.limitNote} testID="search-limit-note">
              The server returns at most {SEARCH_MAX_RESULTS} matches, newest
              first.
            </Text>
          </View>
          <FlatList
            data={messages}
            keyExtractor={(item) => item.id}
            renderItem={renderResult}
            keyboardShouldPersistTaps="handled"
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0E1621',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 50,
    paddingBottom: 12,
    backgroundColor: '#17212B',
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: '#E8ECEF',
  },
  scopeBadge: {
    fontSize: 10,
    fontWeight: '700',
    color: '#4FC3F7',
    backgroundColor: '#1E2A38',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  searchBar: {
    paddingHorizontal: 12,
    paddingTop: 12,
  },
  input: {
    backgroundColor: '#15232E',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 15,
  },
  note: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  stateBox: {
    alignItems: 'center',
    paddingTop: 60,
    paddingHorizontal: 32,
    gap: 6,
  },
  stateTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#E8ECEF',
  },
  stateText: {
    fontSize: 13,
    color: '#7E93A0',
    textAlign: 'center',
  },
  errorTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#F87171',
  },
  errorText: {
    fontSize: 13,
    color: '#EF5350',
    textAlign: 'center',
  },
  retryButton: {
    marginTop: 10,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  retryText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
  resultMeta: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
    gap: 2,
  },
  resultCount: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
  limitNote: {
    color: '#5E7A8E',
    fontSize: 11,
  },
  resultRow: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 0.5,
    borderBottomColor: '#242F3D',
  },
  resultHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  resultSender: {
    flex: 1,
    marginRight: 8,
    color: '#4FC3F7',
    fontSize: 13,
    fontWeight: '600',
  },
  resultDate: {
    color: '#7E93A0',
    fontSize: 11,
  },
  resultBody: {
    color: '#E8ECEF',
    fontSize: 14,
    lineHeight: 19,
  },
});
