import React, { useEffect, useState } from 'react';
import {
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  MESSAGE_ACTION_EMOJIS,
  canDeleteMessage,
  canEditMessage,
  canPinMessage,
} from '../services/messageActions.service';
import type { Message } from '../types';

export interface MessageActionMenuProps {
  /** The message the menu acts on. */
  message: Message;
  /** The account that is looking at the message. */
  currentUserId: string;
  /** Whether the menu is on screen. */
  visible: boolean;
  /** The menu was closed. */
  onClose: () => void;
  /** The user picked a reaction. */
  onReact?: (emoji: string) => void;
  /** The user saved an edit — the callback gets the new text. */
  onEdit?: (content: string) => void | Promise<boolean>;
  /** The user confirmed the deletion. */
  onDelete?: () => void;
  /** The user confirmed the pin — the callback gets the *next* state. */
  onPin?: (isPinned: boolean) => void;
  /** The user chose "Reply" — the caller starts a reply to this message. */
  onReply?: () => void;
  /** The user chose "Forward" — the caller opens the forward picker. */
  onForward?: () => void;
  /** The user chose "Thread" — the caller opens the side branch. */
  onThread?: () => void;
  /**
   * The user chose "Translate" — the caller opens the translate sheet.
   *
   * The action is only offered for a message that has a text body: there is
   * nothing to label otherwise.
   */
  onTranslate?: () => void;
  /**
   * Whether the message may be edited at all.
   *
   * Encrypted edits require the original envelope and a fresh seal.
   */
  allowEdit?: boolean;
  /**
   * May the account remove somebody else's message?
   *
   * The owner or an admin of a group or a channel may remove a message that
   * breaks the rules. That is the **moderation** right — different from the
   * right to delete one's own message — so it is a different argument. The
   * server checks the role again on every frame, so this only decides
   * whether the action is offered.
   */
  canModerate?: boolean;
  /** Open the menu straight in the edit mode. */
  editing?: boolean;
}

/**
 * The actions on a message — reactions, edit, delete and pin.
 *
 * The menu is the phone's answer to the browser's message context menu, and
 * it follows the backend's rules:
 *
 *  - **React** — anybody who is a member of the chat may react. The same
 *    emoji twice removes the reaction again.
 *  - **Edit** — only the sender may edit their own message.
 *  - **Delete** — the sender may delete their own message, and an owner or
 *    an admin of a group or a channel may remove somebody else's. Membership
 *    is not ownership, and it is not moderation either; the server refuses
 *    it as well.
 *  - **Pin** — any member may pin a message; one chat has at most one
 *    pinned message.
 *
 * Deleting and pinning are confirmed **inside** the menu: both are hard to
 * undo (a deleted message is gone, a pin replaces the chat's previous
 * pinned message), so a single tap is not enough.
 *
 * The menu never performs an action itself. It reports what the user chose
 * and the caller sends the frame — the menu is transport-agnostic, exactly
 * like `MessageActionsService`.
 */
export default function MessageActionMenu({
  message,
  currentUserId,
  visible,
  onClose,
  onReact,
  onEdit,
  onDelete,
  onPin,
  onReply,
  onForward,
  onThread,
  onTranslate,
  allowEdit = true,
  canModerate = false,
  editing = false,
}: MessageActionMenuProps) {
  const [editingMode, setEditingMode] = useState(false);
  const [editDismissed, setEditDismissed] = useState(false);
  const [draft, setDraft] = useState('');
  const [original, setOriginal] = useState<Message | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingPin, setConfirmingPin] = useState(false);

  // The parent may open the menu straight in the edit mode.
  useEffect(() => {
    if (editing) {
      setOriginal(message);
      setEditingMode(true);
      setEditDismissed(false);
      setDraft(message?.content_text ?? '');
      setError(null);
    }
  }, [editing]);

  // Every new sheet starts from a clean slate.
  useEffect(() => {
    if (!visible) {
      setOriginal(null);
      setEditingMode(false);
      setEditDismissed(false);
      setDraft('');
      setError(null);
      setConfirmingDelete(false);
      setConfirmingPin(false);
    }
  }, [visible]);

  // Nothing is rendered while the menu is closed.
  if (!visible) return null;

  const mayEdit = allowEdit && canEditMessage(message, currentUserId);
  const mayDelete = canDeleteMessage(message, currentUserId, canModerate);
  const mayPin = canPinMessage(message, currentUserId);
  const isModerating = mayDelete && message?.sender_id !== currentUserId;
  const isEditing = (editing || editingMode) && !editDismissed;
  const nextPinned = !message?.is_pinned;

  const handleReact = (emoji: string) => {
    onReact?.(emoji);
    onClose();
  };

  const handleReply = () => {
    onReply?.();
    onClose();
  };

  const handleForward = () => {
    onForward?.();
    onClose();
  };

  const handleThread = () => {
    onThread?.();
    onClose();
  };

  const handleTranslate = () => {
    onTranslate?.();
    onClose();
  };

  const handleStartEdit = () => {
    setOriginal(message);
    setEditingMode(true);
    setEditDismissed(false);
    setDraft(message?.content_text ?? '');
    setError(null);
  };

  const handleCancelEdit = () => {
    setEditingMode(false);
    setEditDismissed(true);
    setDraft('');
    setError(null);
  };

  const handleSaveEdit = async () => {
    if (saving) return;
    if (!original || original.id !== message.id ||
        original.ciphertext_payload !== message.ciphertext_payload ||
        original.content_text !== message.content_text) {
      setError('This message changed while you were editing. Copy your draft, then reopen the latest message.');
      return;
    }
    const content = draft.trim();
    if (!content) {
      // An empty edit is not an edit — the server would refuse it anyway.
      setError('The message cannot be empty');
      return;
    }
    setSaving(true);
    try {
      if (onEdit && await onEdit(content) !== false) {
        onClose();
        return;
      }
    } catch {
      // A rejected send leaves the draft in the editor.
    } finally {
      setSaving(false);
    }
    setError('Edit unconfirmed. Check the latest message before trying again.');
  };

  const handleConfirmDelete = () => {
    onDelete?.();
    onClose();
  };

  const handleConfirmPin = () => {
    onPin?.(nextPinned);
    onClose();
  };

  return (
    <Modal visible animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card} testID="message-action-menu">
          <View style={styles.header}>
            <Text style={styles.title}>Message actions</Text>
            <TouchableOpacity onPress={onClose} style={styles.closeButton} testID="message-action-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          {isEditing ? (
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>Edit message</Text>
              <TextInput
                style={styles.input}
                value={draft}
                editable={!saving}
                onChangeText={setDraft}
                multiline
                autoFocus
                placeholder="Message text"
                placeholderTextColor="#5E7A8E"
                testID="message-edit-input"
              />
              {error ? (
                <Text style={styles.error} testID="message-edit-error">
                  {error}
                </Text>
              ) : null}
              <View style={styles.row}>
                <TouchableOpacity
                  onPress={handleCancelEdit}
                  style={styles.secondaryButton}
                  testID="message-edit-cancel">
                  <Text style={styles.secondaryText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSaveEdit}
                  disabled={saving}
                  style={styles.primaryButton}
                  testID="message-edit-save">
                  <Text style={styles.primaryText}>{saving ? 'Saving…' : 'Save'}</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={styles.body}>
              {/* The reaction strip. The buttons inside it are
                  `reaction-emoji-<emoji>`. */}
              <View style={styles.section} testID="message-action-react">
                <Text style={styles.sectionLabel}>React</Text>
                <View style={styles.emojiRow}>
                  {MESSAGE_ACTION_EMOJIS.map((emoji) => (
                    <TouchableOpacity
                      key={emoji}
                      onPress={() => handleReact(emoji)}
                      style={styles.emojiButton}
                      testID={`reaction-emoji-${emoji}`}>
                      <Text style={styles.emojiText}>{emoji}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {mayEdit ? (
                <TouchableOpacity onPress={handleStartEdit} style={styles.action} testID="message-action-edit">
                  <Text style={styles.actionText}>Edit</Text>
                </TouchableOpacity>
              ) : null}

              {!allowEdit ? (
                <Text style={styles.notice} testID="message-edit-unavailable">
                  Editing is unavailable for this message.
                </Text>
              ) : null}

              {onReply ? (
                <TouchableOpacity onPress={handleReply} style={styles.action} testID="message-action-reply">
                  <Text style={styles.actionText}>Reply</Text>
                </TouchableOpacity>
              ) : null}

              {onThread ? (
                <TouchableOpacity onPress={handleThread} style={styles.action} testID="message-action-thread">
                  <Text style={styles.actionText}>Thread</Text>
                </TouchableOpacity>
              ) : null}

              {onForward ? (
                <TouchableOpacity onPress={handleForward} style={styles.action} testID="message-action-forward">
                  <Text style={styles.actionText}>Forward</Text>
                </TouchableOpacity>
              ) : null}

              {onTranslate && message?.content_text ? (
                <TouchableOpacity onPress={handleTranslate} style={styles.action} testID="message-action-translate">
                  <Text style={styles.actionText}>Translate</Text>
                </TouchableOpacity>
              ) : null}

              {mayDelete ? (
                <View>
                  <TouchableOpacity
                    onPress={() => setConfirmingDelete(true)}
                    style={styles.action}
                    testID={
                      isModerating ? 'message-action-moderate-delete' : 'message-action-delete'
                    }>
                    <Text style={styles.dangerText}>
                      {isModerating ? 'Remove for everyone' : 'Delete'}
                    </Text>
                  </TouchableOpacity>
                  {confirmingDelete ? (
                    <View style={styles.confirmBox}>
                      <Text style={styles.confirmText}>
                        {isModerating
                          ? 'Remove this message for everyone in the chat? You are a moderator here.'
                          : 'Delete this message for everyone in the chat?'}
                      </Text>
                      <View style={styles.row}>
                        <TouchableOpacity
                          onPress={() => setConfirmingDelete(false)}
                          style={styles.secondaryButton}
                          testID="message-delete-cancel">
                          <Text style={styles.secondaryText}>Cancel</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={handleConfirmDelete}
                          style={styles.dangerButton}
                          testID="message-delete-confirm">
                          <Text style={styles.dangerText}>
                            {isModerating ? 'Remove' : 'Delete'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {mayPin ? (
                <View>
                  <TouchableOpacity
                    onPress={() => setConfirmingPin(true)}
                    style={styles.action}
                    testID="message-action-pin">
                    <Text style={styles.actionText}>{nextPinned ? 'Pin' : 'Unpin'}</Text>
                  </TouchableOpacity>
                  {confirmingPin ? (
                    <View style={styles.confirmBox}>
                      <Text style={styles.confirmText}>
                        {nextPinned
                          ? 'Pin this message? It replaces the chat’s pinned message.'
                          : 'Unpin this message?'}
                      </Text>
                      <View style={styles.row}>
                        <TouchableOpacity
                          onPress={() => setConfirmingPin(false)}
                          style={styles.secondaryButton}
                          testID="message-pin-cancel">
                          <Text style={styles.secondaryText}>Cancel</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={handleConfirmPin}
                          style={styles.primaryButton}
                          testID="message-pin-confirm">
                          <Text style={styles.primaryText}>
                            {nextPinned ? 'Pin' : 'Unpin'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#17212B',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#242F3D',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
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
  body: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  section: {
    paddingVertical: 8,
  },
  sectionLabel: {
    color: '#7E93A0',
    fontSize: 12,
    marginBottom: 8,
  },
  emojiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  emojiButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  emojiText: {
    fontSize: 22,
  },
  action: {
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  actionText: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '600',
  },
  input: {
    backgroundColor: '#15232E',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 15,
    minHeight: 72,
    textAlignVertical: 'top',
  },
  error: {
    color: '#F87171',
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
  },
  notice: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
    paddingVertical: 6,
  },
  confirmBox: {
    marginTop: 4,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#101C27',
    borderWidth: 1,
    borderColor: '#2B3A4C',
    gap: 8,
  },
  confirmText: {
    color: '#E8ECEF',
    fontSize: 13,
    lineHeight: 18,
  },
  row: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  secondaryText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
  primaryButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#2F88FF',
  },
  primaryText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  dangerButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#B42318',
  },
  dangerText: {
    color: '#F87171',
    fontSize: 14,
    fontWeight: '600',
  },
});
