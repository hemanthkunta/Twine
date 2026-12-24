import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Share,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SearchService, SEARCH_MAX_RESULTS } from '../services/search.service';
import AIService from '../services/ai.service';
import { searchableHistory } from '../services/deviceSearch';
import { maskedHistory } from '../services/maskedHistory';
import { datedMatches } from '../services/topicMatches';
import { messageHasExpired, parseServerTimestamp } from '../services/messageExpiry';
import type { Message } from '../types';

/** How long the user has to stop typing before the search is sent. */
const SEARCH_DEBOUNCE_MS = 250;

/**
 * One row of the result list.
 *
 * The keyword search returns plain messages; the semantic search returns a
 * message with the score it earned and the reason it matched.
 */
interface SearchHit {
  message: Message;
  score?: number;
  matchReason?: string;
}

interface Props {
  deviceSearch?: { userId: string; opened?: Message[] };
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
 * An encrypted conversation uses device search exclusively. Other screens
 * offer two server modes:
 *
 *  - **Exact keyword** — the backend's FTS5 search.
 *  - **AI semantic** — the backend's ranking over the same messages.
 *
 * That note matters. The backend's search is plaintext-only by design —
 * `MessageService.searchMessages` skips every row that carries a ciphertext
 * payload, because an E2EE message's text only exists on the participants'
 * devices. A search that quietly skipped those conversations would look like
 * a complete answer, so the limit is stated on the screen instead of being
 * left for the user to discover. The semantic mode has the same limit: the
 * server ranks the messages it can read.
 */
export default function SearchScreen({ scopeChatId, onSelectResult, deviceSearch }: Props) {
  const deviceUser = deviceSearch?.userId;
  const local = deviceSearch !== undefined;
  const [extended, setExtended] = useState(false);
  const [related, setRelated] = useState(false);
  const [context, setContext] = useState(false);
  const opened = useRef(deviceSearch?.opened);
  opened.current = deviceSearch?.opened;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'keyword' | 'semantic'>('keyword');
  const [results, setResults] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The query the results on screen belong to. */
  const [searchedQuery, setSearchedQuery] = useState('');
  /** Bumped for every search, so a stale answer cannot overwrite a newer one. */
  const requestId = useRef(0);
  /** Bumped by "Try again" to re-run the current query. */
  const [retryToken, setRetryToken] = useState(0);

  const trimmed = query.trim();
  const [exporting,setExporting] = useState(false);
  const exportVersion = useRef(0);
  useEffect(()=>{
    setExporting(false);
    return ()=>{ exportVersion.current++; };
  }, [deviceUser,scopeChatId,extended]);

  function confirmMaskedExport() {
    if (!deviceUser || !scopeChatId || exporting) return;
    const version = exportVersion.current;
    const current = ()=>version===exportVersion.current;
    Alert.alert('Share masked history?',
      'Share available chat text from up to '+(extended?1500:300)+' recent messages, regardless of search terms. Sender IDs, timestamps and disappearing messages are excluded. Common emails and numbers are masked. Names and other details may remain. Other apps can keep this unencrypted text.',
      [{text:'Cancel',style:'cancel'}, {text:'Continue',onPress:async ()=>{
        if (!current()) return;
        setExporting(true);
        try {
          const rows = await searchableHistory(deviceUser,scopeChatId,current,opened.current,extended);
          if (!current()) return;
          const message = maskedHistory(rows,scopeChatId);
          if (!message) return Alert.alert('No available text to share');
          if (message.length>200000) return Alert.alert('Too much text to share','Try recent messages only or export on the web.');
          await Share.share({message});
        } catch {
          if (current()) Alert.alert('Export unavailable','Check your connection and try again.');
        } finally {
          if (current()) setExporting(false);
        }
      }}]);
  }

  useEffect(() => {
    if (!local) return;
    const expiries = results.map(hit => parseServerTimestamp(hit.message.expires_at))
      .filter((time): time is number => time !== null);
    if (!expiries.length) return;
    const timer = setTimeout(() => {
      setResults(previous => previous.filter(hit => !messageHasExpired(hit.message)));
    }, Math.min(2_147_483_647, Math.max(0, Math.min(...expiries) - Date.now())));
    return () => clearTimeout(timer);
  }, [results, local]);

  useEffect(() => {
    if (!trimmed) {
      setResults([]);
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
        if (local) {
          if (!deviceUser || !scopeChatId) throw Error('Open the conversation again to search.');
          const messages = await searchableHistory(deviceUser, scopeChatId, () => id === requestId.current, opened.current, extended);
          if (id !== requestId.current) return;
          const term = trimmed.normalize().toLowerCase();
          const readable = messages.filter(message => !messageHasExpired(message));
          const matches = related ? datedMatches(readable,term,context) :
            readable.filter(message => message.content_text?.normalize().toLowerCase().includes(term));
          setResults(matches.map(message => ({message})));
        } else if (mode === 'semantic') {
          const hits = await AIService.semanticSearch(
            trimmed,
            scopeChatId ?? undefined,
          );
          if (id !== requestId.current) return;
          setResults(hits.map((hit) => ({ ...hit })));
        } else {
          const result = await SearchService.searchMessages({
            query: trimmed,
            chatId: scopeChatId ?? undefined,
          });
          if (id !== requestId.current) return;
          setResults(result.messages.map((message) => ({ message })));
        }
        setSearchedQuery(trimmed);
      } catch (err) {
        if (id !== requestId.current) return;
        // A failed search shows no rows at all: the previous results do not
        // belong to this query, and a failure is not "nothing matched".
        setResults([]);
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
  }, [trimmed, scopeChatId, mode, retryToken, local, deviceUser, extended, related, context]);

  const renderResult = ({ item }: { item: SearchHit }) => (
    <TouchableOpacity
      style={styles.resultRow}
      onPress={() => local ? setExpanded(id => id === item.message.id ? null : item.message.id)
        : onSelectResult?.(item.message)}
      activeOpacity={0.7}
      testID={`search-result-${item.message.id}`}>
      <View style={styles.resultHeader}>
        <Text style={styles.resultSender} numberOfLines={1}>
          {item.message.sender?.display_name ||
            item.message.sender?.username ||
            'Unknown'}
        </Text>
        <Text style={styles.resultDate}>{formatDate(item.message.created_at)}</Text>
      </View>
      <Text style={styles.resultBody} numberOfLines={local && expanded === item.message.id ? undefined : 3}>
        {item.message.content_text ||
          TYPE_LABELS[item.message.type] ||
          'Message'}
      </Text>
      {item.matchReason ? (
        <Text style={styles.matchReason} numberOfLines={2} testID={`search-match-reason-${item.message.id}`}>
          {typeof item.score === 'number'
            ? `Match ${Math.round(item.score * 100)}% — ${item.matchReason}`
            : item.matchReason}
        </Text>
      ) : null}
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

      {!local && <View style={styles.modeRow}>
        <TouchableOpacity
          style={[styles.modeButton, mode === 'keyword' && styles.modeButtonSelected]}
          onPress={() => setMode('keyword')}
          accessibilityRole="button"
          accessibilityState={{ selected: mode === 'keyword' }}
          testID="search-mode-keyword">
          <Text
            style={[
              styles.modeText,
              mode === 'keyword' && styles.modeTextSelected,
            ]}>
            Exact keyword
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.modeButton, mode === 'semantic' && styles.modeButtonSelected]}
          onPress={() => setMode('semantic')}
          accessibilityRole="button"
          accessibilityState={{ selected: mode === 'semantic' }}
          testID="search-mode-semantic">
          <Text
            style={[
              styles.modeText,
              mode === 'semantic' && styles.modeTextSelected,
            ]}>
            ✨ AI semantic
          </Text>
        </TouchableOpacity>
      </View>}

      <View style={styles.searchBar}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder={
            scopeChatId
              ? 'Search in this conversation…'
              : mode === 'semantic'
                ? 'Ask conceptually (e.g. “where we discussed the deploy issue”)…'
                : 'Search messages…'
          }
          placeholderTextColor="#5E7A8E"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          testID="search-input"
        />
      </View>

      <Text style={styles.note} testID="search-plaintext-note">
        {local
          ? `Your search stays on this device. Checks up to ${extended ? '1,500' : '300'} recent messages against copies available here. A connection is required.`
          : mode === 'semantic'
          ? 'The AI ranks the messages the server can read. Encrypted (E2EE) message contents stay on your devices and are not searched here.'
          : 'Search covers unencrypted messages only. Encrypted (E2EE) message contents stay on your devices and are not searched here.'}
      </Text>

      {local && <View style={{flexDirection:'row',flexWrap:'wrap'}}>
        <TouchableOpacity accessibilityRole="checkbox" accessibilityState={{checked:related}} onPress={() => setRelated(value => !value)}>
          <Text style={{color:'#79d4ff',padding:12}}>{related ? '✓ ' : ''}Include related words and common phrases</Text>
          {related && <Text style={{color:'#a8bed2',paddingHorizontal:12}}>Try “invoice from last month” or “meeting this week”. Weeks start Monday in your local time.</Text>}
        </TouchableOpacity>
        {related && <TouchableOpacity accessibilityRole="checkbox" accessibilityState={{checked:context}} onPress={() => setContext(value => !value)}>
          <Text style={{color:'#79d4ff',padding:12}}>{context ? '✓ ' : ''}Suggest similar messages from repeated context</Text>
        </TouchableOpacity>}
        <TouchableOpacity accessibilityRole="button" onPress={() => setExtended(previous => !previous)}>
        <Text style={{color:'#79d4ff',padding:12}}>{extended ? 'Search recent messages only' : 'Include older messages'}</Text>
        </TouchableOpacity>
        {deviceUser && scopeChatId && <TouchableOpacity accessibilityRole="button" disabled={exporting} onPress={confirmMaskedExport}>
          <Text style={{color:'#79d4ff',padding:12}}>{exporting?'Preparing…':'Share masked history'}</Text>
        </TouchableOpacity>}
      </View>}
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
      ) : results.length === 0 ? (
        <View style={styles.stateBox} testID="search-empty">
          <Text style={styles.stateTitle}>No messages found</Text>
          <Text style={styles.stateText}>Nothing matches “{searchedQuery}”.</Text>
        </View>
      ) : (
        <>
          <View style={styles.resultMeta}>
            <Text style={styles.resultCount} testID="search-result-count">
              {results.length} {results.length === 1 ? 'result' : 'results'}
            </Text>
            {!local && mode === 'keyword' ? (
              <Text style={styles.limitNote} testID="search-limit-note">
                The server returns at most {SEARCH_MAX_RESULTS} matches, newest
                first.
              </Text>
            ) : null}
          </View>
          <FlatList
            data={results}
            keyExtractor={(item) => item.message.id}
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
  modeRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  modeButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: '#15232E',
    borderWidth: 1,
    borderColor: '#243444',
  },
  modeButtonSelected: {
    backgroundColor: '#16324D',
    borderColor: '#2F88FF',
  },
  modeText: {
    color: '#A9B6C2',
    fontSize: 12,
    fontWeight: '600',
  },
  modeTextSelected: {
    color: '#4FC3F7',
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
  matchReason: {
    color: '#4FC3F7',
    fontSize: 11,
    marginTop: 3,
  },
});
