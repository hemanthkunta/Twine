import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { normalizeReactions, summarizeReactions } from '../services/messageActions.service';
import type { Reaction } from '../types';

export interface ReactionBarProps {
  /** The reactions of the message. */
  reactions?: Reaction[];
  /** The account that is looking at the message. */
  currentUserId: string;
  /**
   * Called with the emoji whose reaction was tapped.
   *
   * The caller decides what that means — normally it is
   * `MessageActionsService.react`, and the server answers with the whole
   * reaction set of the message.
   */
  onToggle: (emoji: string) => void;
  /** The bar is shown, but cannot be pressed. */
  disabled?: boolean;
}

/**
 * How many people used a reaction.
 *
 * The count and the list of users are two views of the same thing, and they
 * can disagree for a moment (the server sends both). The larger one wins, so
 * a bubble never claims fewer people than it lists.
 */
function reactionCount(reaction: Reaction): number {
  const users = Array.isArray(reaction.users) ? reaction.users.length : 0;
  return Math.max(reaction.count ?? 0, users);
}

/**
 * The reactions under a message.
 *
 * A bubble that nobody reacted to is not shown at all — the bar is only
 * there when there is something to say. A reaction the user made is marked,
 * so the tap that removes it is obvious.
 *
 * The bar is read-only apart from the tap: it never changes the reactions
 * itself. The reaction set belongs to the server, and the answer to a tap is
 * a `chat:reaction_updated` broadcast — not a guess made on the phone.
 */
export default function ReactionBar({
  reactions,
  currentUserId,
  onToggle,
  disabled = false,
}: ReactionBarProps) {
  const entries = normalizeReactions(reactions).filter(
    (reaction) => reaction.emoji && reactionCount(reaction) > 0,
  );

  // Nothing was reacted to — the bar is not rendered at all.
  if (entries.length === 0) return null;

  const summary = summarizeReactions(entries);

  return (
    <View style={styles.bar} testID="reaction-bar" accessibilityLabel={summary}>
      {entries.map((reaction) => {
        const count = reactionCount(reaction);
        const mine = Boolean(currentUserId) && reaction.users.includes(currentUserId);

        return (
          <TouchableOpacity
            key={reaction.emoji}
            testID={`reaction-chip-${reaction.emoji}`}
            onPress={() => onToggle(reaction.emoji)}
            disabled={disabled}
            activeOpacity={0.7}
            style={[styles.chip, mine && styles.chipMine, disabled && styles.chipDisabled]}
            accessibilityLabel={`${reaction.emoji} ${count}`}>
            <Text style={styles.emoji}>{reaction.emoji}</Text>
            <Text testID={`reaction-count-${reaction.emoji}`} style={styles.count}>
              {count}
            </Text>
            {mine ? (
              <Text testID={`reaction-mine-${reaction.emoji}`} style={styles.mine}>
                ✓
              </Text>
            ) : null}
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  chipMine: {
    backgroundColor: '#24405C',
    borderColor: '#4FC3F7',
  },
  chipDisabled: {
    opacity: 0.5,
  },
  emoji: {
    fontSize: 13,
  },
  count: {
    fontSize: 12,
    color: '#E8ECEF',
    fontWeight: '600',
  },
  mine: {
    fontSize: 11,
    color: '#4FC3F7',
    fontWeight: '700',
  },
});
