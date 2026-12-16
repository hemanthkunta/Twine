import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { isPollClosedError, PollService } from '../services/poll.service';
import type { Poll } from '../types';

interface Props {
  poll: Poll;
  currentUserId: string;
  /** Told about the poll the server returned, so the shell can keep it. */
  onPollUpdated?: (poll: Poll) => void;
}

/**
 * The number of votes the results are a share of.
 *
 * The server sends `total_votes`, but the per-option counts are the real
 * data: a poll that arrived without a total still knows how many votes each
 * option got. The larger of the two is used, so a share is never computed
 * against a total that is too small — and a poll without a single vote has no
 * share to show at all.
 */
function totalVotes(poll: Poll): number {
  const counted = poll.options.reduce(
    (sum, option) => sum + (option.vote_count ?? 0),
    0,
  );
  const serverTotal =
    typeof poll.total_votes === 'number' && isFinite(poll.total_votes)
      ? poll.total_votes
      : 0;
  return Math.max(serverTotal, counted);
}

/** The share of the votes an option got, or null when nobody voted yet. */
function shareOf(optionVotes: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((optionVotes / total) * 100);
}

/**
 * PollCard — a poll with its options, the real tallies and a way to vote.
 *
 * The card owns the poll it renders: a vote is sent through `PollService`,
 * and the poll the server answers with replaces the one on screen (and is
 * handed to `onPollUpdated`, so the shell can keep its own copy).
 *
 * The states the user has to be able to tell apart:
 *
 *  - *not voted yet* — the footer invites a tap, the options are tappable.
 *  - *already voted* — the chosen option is marked, the footer says so. The
 *    options stay tappable: the server keeps one vote per user per poll, so
 *    voting again moves the vote rather than adding a second one.
 *  - *closed* — the server marks the poll closed (`poll.closed`) or refuses
 *    the vote with `404`; the options are no longer tappable.
 *  - *vote failed* — the server refused the vote for any other reason; the
 *    reason is shown and the poll stays as it was.
 */
export default function PollCard({
  poll: initialPoll,
  currentUserId,
  onPollUpdated,
}: Props) {
  const [poll, setPoll] = useState<Poll>(initialPoll);
  const [voting, setVoting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<boolean>(Boolean(initialPoll.closed));

  // A different poll in the same slot is a different card. A re-render with
  // the same poll must not throw away the result of a vote that just came
  // back from the server.
  useEffect(() => {
    setPoll(initialPoll);
    setClosed(Boolean(initialPoll.closed));
    setError(null);
  }, [initialPoll]);

  const total = totalVotes(poll);
  const votedOptionId = poll.options.find((option) =>
    Array.isArray(option.voter_ids)
      ? option.voter_ids.includes(currentUserId)
      : false,
  )?.id;
  const hasVoted = Boolean(votedOptionId);

  const handleVote = async (optionId: string) => {
    if (voting || closed) return;
    setVoting(true);
    setError(null);
    try {
      const updated = await PollService.votePoll(poll.id, optionId);
      setPoll(updated);
      setClosed(Boolean(updated.closed));
      onPollUpdated?.(updated);
    } catch (err: any) {
      if (isPollClosedError(err)) {
        // The server will not take a vote for this poll any more.
        setClosed(true);
        setError(null);
      } else {
        setError(
          err?.message ? `Vote failed: ${err.message}` : 'Vote failed',
        );
      }
    } finally {
      setVoting(false);
    }
  };

  const prefix = '[Task signup] ';
  if (!poll.is_quiz && !poll.is_anonymous && poll.question.startsWith(prefix)) {
    const open = poll.options.filter(o=>!o.vote_count).length;
    return <View style={styles.card}>
      <Text style={styles.badge}>Task sign-up · {closed ? 'Closed' : open+' unclaimed'}</Text>
      <Text style={styles.question}>{poll.question.slice(prefix.length)}</Text>
      {!closed && <Text style={styles.badgeMuted}>Choose one task. Selecting another moves your sign-up. Others can join you.</Text>}
      {poll.options.map(o=><TouchableOpacity key={o.id} accessibilityRole="button"
        accessibilityState={{selected:o.id===votedOptionId}} disabled={voting || closed || o.id===votedOptionId}
        onPress={()=>handleVote(o.id)} style={[styles.option,o.id===votedOptionId && styles.optionSelected]}>
        <Text style={styles.optionText}>{o.text}</Text>
        <Text style={styles.badge}>{o.id===votedOptionId && 'Your task · '}Volunteers: {o.vote_count}</Text>
      </TouchableOpacity>)}
      {!!error && <Text style={styles.badge}>{error}</Text>}
    </View>;
  }
  return (
    <View style={styles.card} testID="poll-card">
      <View style={styles.header}>
        <Text style={styles.badge}>
          {poll.is_quiz ? '🧠 Community Quiz' : '📊 Poll'}
        </Text>
        {poll.is_anonymous ? <Text style={styles.badgeMuted}>Anonymous</Text> : null}
      </View>

      <Text style={styles.question} testID="poll-question">
        {poll.question}
      </Text>

      <View style={styles.options}>
        {poll.options.map((option) => {
          const isSelected = option.id === votedOptionId;
          const votes = option.vote_count ?? 0;
          const share = shareOf(votes, total);
          const isCorrect = Boolean(
            poll.is_quiz && option.id === poll.correct_option_id,
          );

          return (
            <TouchableOpacity
              key={option.id}
              testID={`poll-option-${option.id}`}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected, disabled: closed || voting }}
              disabled={closed || voting}
              onPress={() => handleVote(option.id)}
              style={[styles.option, isSelected && styles.optionSelected]}
            >
              <View style={styles.optionRow}>
                <Text
                  style={[styles.marker, isSelected && styles.markerSelected]}
                  testID={`poll-option-${option.id}-marker`}
                >
                  {isSelected ? '●' : '○'}
                </Text>
                <Text style={styles.optionText}>{option.text}</Text>
                {isCorrect && hasVoted ? (
                  <Text style={styles.correctBadge}>Correct</Text>
                ) : null}
              </View>

              <View style={styles.optionStats}>
                <Text
                  style={styles.optionCount}
                  testID={`poll-option-${option.id}-count`}
                >
                  {`${votes} ${votes === 1 ? 'vote' : 'votes'}`}
                </Text>
                {share !== null ? (
                  <Text
                    style={styles.optionShare}
                    testID={`poll-option-${option.id}-share`}
                  >
                    {`${share}%`}
                  </Text>
                ) : null}
              </View>
            </TouchableOpacity>
          );
        })}
      </View>

      {hasVoted && poll.is_quiz && poll.explanation ? (
        <Text style={styles.explanation} testID="poll-explanation">
          {poll.explanation}
        </Text>
      ) : null}

      <View style={styles.footer}>
        <Text style={styles.total} testID="poll-total">
          {`${total} ${total === 1 ? 'vote' : 'votes'}`}
        </Text>

        {closed ? (
          <Text style={styles.closed} testID="poll-closed">
            This poll is closed
          </Text>
        ) : error ? (
          <Text style={styles.error} testID="poll-error">
            {error}
          </Text>
        ) : (
          <Text style={styles.status} testID="poll-status">
            {voting
              ? 'Sending your vote…'
              : hasVoted
                ? 'Vote recorded ✓'
                : 'Tap an option to vote'}
          </Text>
        )}

        {voting ? <ActivityIndicator color="#4FC3F7" size="small" /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#0F1822',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#242F3D',
    padding: 12,
    gap: 8,
    minWidth: 240,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  badge: {
    color: '#4FC3F7',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  badgeMuted: {
    color: '#7E93A0',
    fontSize: 11,
  },
  question: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 21,
  },
  options: {
    gap: 8,
  },
  option: {
    backgroundColor: '#17212B',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  optionSelected: {
    borderColor: '#2F88FF',
    backgroundColor: '#16283D',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  marker: {
    color: '#7E93A0',
    fontSize: 12,
  },
  markerSelected: {
    color: '#2F88FF',
  },
  optionText: {
    flex: 1,
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  correctBadge: {
    color: '#31C48D',
    fontSize: 11,
    fontWeight: '700',
  },
  optionStats: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  optionCount: {
    color: '#7E93A0',
    fontSize: 12,
  },
  optionShare: {
    color: '#7E93A0',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  explanation: {
    color: '#31C48D',
    fontSize: 12,
    lineHeight: 18,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  total: {
    color: '#7E93A0',
    fontSize: 12,
  },
  status: {
    color: '#7E93A0',
    fontSize: 12,
  },
  closed: {
    color: '#7E93A0',
    fontSize: 12,
    fontWeight: '700',
  },
  error: {
    color: '#F87171',
    fontSize: 12,
    flexShrink: 1,
  },
});
