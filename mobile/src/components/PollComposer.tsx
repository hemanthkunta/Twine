import React, { useState } from 'react';
import {
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { PollService, type PollMessage } from '../services/poll.service';

interface Props {
  chatId: string;
  onClose: () => void;
  /** Told about the message the server created. */
  onCreated?: (message: PollMessage) => void;
}

/** The server refuses a poll with fewer than two options. */
const MIN_OPTIONS = 2;

/**
 * PollComposer — the phone's counterpart of the browser's poll composer.
 *
 * The composer holds the two things the server asks for (a question and at
 * least two options) and leaves the rest of the decision to the user: the
 * poll can be anonymous.
 *
 * A blank option is never sent: the server does not check the option texts,
 * but a poll with an empty choice is meaningless. That is a rule of this
 * form, not of the backend.
 *
 * Quiz mode is not offered here. The create route takes a `correctOptionId`,
 * but the option ids are minted by the server, so a client cannot name the
 * correct option of a poll that does not exist yet.
 */
export default function PollComposer({ chatId, onClose, onCreated }: Props) {
  const [question, setQuestion] = useState('');
  const [tasks,setTasks] = useState(false);
  const [options, setOptions] = useState<string[]>(['', '']);
  const [isAnonymous, setIsAnonymous] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filledOptions = options.map((option) => option.trim()).filter(Boolean);
  const canCreate =
    question.trim().length > 0 && filledOptions.length >= MIN_OPTIONS && !creating;

  const setOption = (index: number, value: string) => {
    setOptions((current) =>
      current.map((option, position) => (position === index ? value : option)),
    );
  };

  const addOption = () => {
    setOptions((current) => [...current, '']);
  };

  const removeOption = (index: number) => {
    // The last two options stay: the server needs two of them.
    setOptions((current) =>
      current.length <= MIN_OPTIONS
        ? current
        : current.filter((_, position) => position !== index),
    );
  };

  const submit = async () => {
    if (!canCreate) return;
    setCreating(true);
    setError(null);
    try {
      const message = await PollService.createPoll({
        chatId,
        question: (tasks ? '[Task signup] ' : '') + question.trim(),
        options: filledOptions,
        isAnonymous: tasks ? false : isAnonymous,
      });
      onCreated?.(message);
      onClose();
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not create the poll: ${err.message}`
          : 'Could not create the poll',
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <View style={styles.card} testID="poll-composer">
      <View style={styles.header}>
        <Text style={styles.title}>New Poll</Text>
        <TouchableOpacity
          onPress={onClose}
          style={styles.closeButton}
          testID="poll-composer-close"
        >
          <Text style={styles.closeIcon}>✕</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.toggleRow}>
        <Text style={styles.toggleTitle}>Task sign-up</Text>
        <Switch accessibilityLabel="Task sign-up" value={tasks} onValueChange={setTasks} disabled={creating}/>
      </View>
      {tasks && <Text style={styles.toggleHint}>Enter at least two tasks. One choice per member, multiple volunteers per task. Sign-ups are visible and stored as a poll without end-to-end encryption.</Text>}
      <Text style={styles.label}>{tasks ? 'List title' : 'Question'}</Text>
      <TextInput
        style={styles.input}
        value={question}
        onChangeText={setQuestion}
        placeholder={tasks ? 'Plan a team lunch' : 'Ask a question…'}
        placeholderTextColor="#5C7183"
        testID="poll-composer-question"
      />

      <Text style={styles.label}>{tasks ? 'Tasks' : 'Options'}</Text>
      {options.map((option, index) => (
        <View key={index} style={styles.optionRow}>
          <TextInput
            style={[styles.input, styles.optionInput]}
            value={option}
            onChangeText={(value) => setOption(index, value)}
            placeholder={`${tasks ? 'Task':'Option'} ${index + 1}`}
            placeholderTextColor="#5C7183"
            testID={`poll-composer-option-${index}`}
          />
          {options.length > MIN_OPTIONS ? (
            <TouchableOpacity
              onPress={() => removeOption(index)}
              style={styles.removeButton}
              testID={`poll-composer-remove-${index}`}
            >
              <Text style={styles.removeIcon}>✕</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ))}

      <TouchableOpacity
        onPress={addOption}
        style={styles.addButton}
        testID="poll-composer-add-option"
      >
        <Text style={styles.addButtonText}>{tasks ? '+ Add a task' : '+ Add an option'}</Text>
      </TouchableOpacity>

      {!tasks && <View style={styles.toggleRow}>
        <View style={styles.toggleText}>
          <Text style={styles.toggleTitle}>Anonymous voting</Text>
          <Text style={styles.toggleHint}>Hide who voted for what</Text>
        </View>
        <Switch
          value={isAnonymous}
          onValueChange={setIsAnonymous}
          trackColor={{ false: '#2B3A4C', true: '#2F88FF' }}
          thumbColor="#E8ECEF"
          testID="poll-composer-anonymous"
        />
      </View>}

      {error ? (
        <Text style={styles.error} testID="poll-composer-error">
          {error}
        </Text>
      ) : null}

      <TouchableOpacity
        onPress={submit}
        disabled={!canCreate}
        style={[styles.createButton, !canCreate && styles.createButtonDisabled]}
        testID="poll-composer-create"
      >
        <Text style={styles.createButtonText}>
          {creating ? 'Publishing…' : tasks ? 'Create task list' : 'Create Poll'}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#17212B',
    borderRadius: 16,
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
  title: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '700',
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
  label: {
    color: '#7E93A0',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  input: {
    backgroundColor: '#0F1822',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    color: '#E8ECEF',
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  optionInput: {
    flex: 1,
  },
  removeButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeIcon: {
    color: '#F87171',
    fontSize: 14,
  },
  addButton: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
  },
  addButtonText: {
    color: '#4FC3F7',
    fontSize: 13,
    fontWeight: '700',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#242F3D',
    paddingTop: 10,
    marginTop: 4,
    gap: 12,
  },
  toggleText: {
    flex: 1,
  },
  toggleTitle: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  toggleHint: {
    color: '#7E93A0',
    fontSize: 12,
  },
  error: {
    color: '#F87171',
    fontSize: 12,
  },
  createButton: {
    backgroundColor: '#2F88FF',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  createButtonDisabled: {
    backgroundColor: '#2B3A4C',
  },
  createButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
