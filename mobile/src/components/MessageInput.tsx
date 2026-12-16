import React, { useEffect, useRef, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  View,
  TextInput,
  TouchableOpacity,
  Text,
  StyleSheet,
  ActivityIndicator,
  ActionSheetIOS,
  PermissionsAndroid,
  Image, Modal, ScrollView,
  Alert,
  Platform,
} from 'react-native';
import { MediaKind } from '../types';
import type {TransferControls} from '../services/largeDocument';
import { useDraft } from '../services/useDraft';
import { locationPin } from '../services/locationPin';
import { reactionShelf, type Shelf } from '../services/reactionShelf';
import VoiceRecorder from './VoiceRecorder';
import AttachMenuSheet, { type AttachMenuOption } from './AttachMenuSheet';
import {SketchEditor} from './SketchEditor';
import type { VoiceRecording } from '../services/voiceNote.service';

interface Props {
  draftScope?: {user: string; chat: string};
  /**
   * Sends the text.
   *
   * The second argument is the message this one replies to, if the composer
   * is in a reply.
   *
   * The result says whether the message **went out**. A send that was
   * refused — the contact is blocked, the encryption keys are not ready, the
   * content check blocked the text — answers `false`, and the composer keeps
   * the text so the user can read it, fix it and try again. That is the
   * browser's rule (`client/src/components/MessageInput.tsx`): a refused send
   * must not throw the words away.
   */
  onSend: (text: string, replyToId?: string) => boolean | Promise<boolean>;
  onSendImage?: () => Promise<void>;
  onSendMedia?: (kind: MediaKind) => Promise<void>;
  /**
   * Attaches a **file** from the device.
   *
   * The entry is only offered when this handler exists, and the phone now
   * has one: the conversation screen picks the document with
   * `expo-document-picker` and uploads it. A handler that fails says why
   * instead of the menu closing on nothing.
   */
  onSendFile?: (controls?:TransferControls) => Promise<void>;
  /** Sends a finished recording as a voice note. */
  onSendVoiceNote?: (recording: VoiceRecording) => Promise<void>;
  /** The message the composer replies to. */
  replyTo?: { id: string; senderName?: string; preview?: string; expires_at?: string|null; is_deleted?: boolean|number } | null;
  /** The reply was abandoned. */
  onCancelReply?: () => void;
  /** Opens the poll composer. */
  onCreatePoll?: () => void;
  /** Opens the scheduled-message sheet. */
  onScheduleMessage?: () => void;
  /** Opens the list of the pending scheduled messages. */
  onShowScheduled?: () => void;
  onTyping?: (isTyping: boolean) => void;
  /**
   * Text the parent wants in the composer.
   *
   * The `nonce` is what makes it a *command* rather than a value: the same
   * text twice (two smart replies with the same words, two `@ai` triggers)
   * has to be inserted twice, so the composer watches the nonce and not the
   * text.
   *
   * The `mode` says what the insertion means. A **smart reply** and an
   * **`@ai` trigger** are whole messages: they replace what is in the
   * composer, because a quick reply that lands *after* the user's own
   * half-written sentence produces a message that is neither. A **topic
   * tag** is a fragment: it is appended to the sentence the user is writing.
   */
  composerInsert?: {
    value: string;
    nonce: number;
    mode?: 'replace' | 'append';
  } | null;
  /**
   * The user asked for the AI copilot marker.
   *
   * The caller decides what that means — in an encrypted conversation the
   * assistant cannot read the thread, and the caller says so instead of
   * putting a marker in the composer that nothing would answer.
   */
  onAskAI?: () => void;
  placeholder?: string;
}

export default function MessageInput({
  draftScope,
  onSend,
  onSendImage,
  onSendMedia,
  onSendFile,
  onSendVoiceNote,
  replyTo,
  onCancelReply,
  onCreatePoll,
  onScheduleMessage,
  onShowScheduled,
  onTyping,
  composerInsert,
  onAskAI,
  placeholder = 'Message...',
}: Props) {
  const [text, setText] = useState('');
  const [locating, setLocating] = useState(false);
  const [searchPack, setSearchPack] = useState<string|null>(null);
  const [shelf, setShelf] = useState<Shelf>('All');
  const [,refreshShelf] = useState(0);
  const library = reactionShelf(draftScope?.user);
  const choices = searchPack === null ? [] : library.list(shelf,searchPack);
  useEffect(() => {setSearchPack(null);}, [draftScope?.chat, draftScope?.user]);
  const locationRequest = useRef(0);
  useEffect(() => {
    setLocating(false);
    return () => { locationRequest.current++; };
  }, [draftScope?.user, draftScope?.chat]);
  const addLocation = async () => {
    const id = ++locationRequest.current;
    setLocating(true);
    try {
      const {requireOptionalNativeModule} = require('expo') as typeof import('expo');
      const native = Platform.OS === 'android' ?
        requireOptionalNativeModule<{currentLocation?():Promise<{latitude:number;longitude:number}>}>('TwineAlerts') : null;
      const location = native?.currentLocation ? {
        async request() {
          const {ACCESS_COARSE_LOCATION: coarse, ACCESS_FINE_LOCATION: fine} = PermissionsAndroid.PERMISSIONS;
          const grants = await PermissionsAndroid.requestMultiple([coarse, fine]);
          return {granted: [grants[coarse], grants[fine]].includes(PermissionsAndroid.RESULTS.GRANTED)};
        },
        read: () => native.currentLocation!(),
      } : (() => {
        const expo = require('expo-location') as typeof import('expo-location');
        return {request: () => expo.requestForegroundPermissionsAsync(),
          read: async () => (await expo.getCurrentPositionAsync({accuracy:expo.Accuracy.Balanced})).coords};
      })();
      const permission = await location.request();
      if (id !== locationRequest.current) return;
      if (!permission.granted) {
        Alert.alert('Location access denied', 'You can still type a meeting place in your message.');
        return;
      }
      const coords = await location.read();
      if (id !== locationRequest.current) return;
      const pin = locationPin(coords.latitude,coords.longitude);
      setText(previous => previous ? previous + '\n' + pin : pin);
    } catch {
      if (id === locationRequest.current) Alert.alert('Location unavailable','Check your device location settings.');
    } finally {
      if (id === locationRequest.current) setLocating(false);
    }
  };
  const draft = useDraft(draftScope?.user ?? '', draftScope?.chat ?? '', text, setText);
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  /** The last insert command the composer applied. */
  const lastInsertNonce = useRef(0);
  /** Whether the attach menu is on screen (Android). */
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [sketch,setSketch] = useState(false);
  useEffect(()=>setSketch(false), [draftScope?.chat,draftScope?.user,replyTo?.id]);

  // Text the parent asked for goes into the composer.
  useEffect(() => {
    if (!composerInsert) return;
    if (composerInsert.nonce === lastInsertNonce.current) return;
    lastInsertNonce.current = composerInsert.nonce;
    const value = composerInsert.value;
    if (composerInsert.mode === 'append') {
      setText((previous) => (previous.length > 0 ? `${previous} ${value}` : value));
      return;
    }
    // The default is a replacement: the command carries a whole message, so
    // it replaces what was there. Appending it to a half-written sentence
    // produced a message that was neither the user's nor the suggestion's.
    setText(value);
  }, [composerInsert]);

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const sent = await onSend(trimmed, replyTo?.id);
    // A refused send keeps the text: the user has to be able to read what
    // they wrote and try again.
    if (sent === false) return;
    setText('');
    onTyping?.(false);
    onCancelReply?.();
  };

  const pickMedia = async (kind: MediaKind) => {
    if (uploading) return;
    setUploading(true);
    try {
      if (kind === 'image' && !onSendMedia && onSendImage) {
        await onSendImage();
      } else if (onSendMedia) {
        await onSendMedia(kind);
      } else {
        Alert.alert('Attachments unavailable', 'No attachment handler is configured.');
      }
    } catch (e) {
      Alert.alert(
        'Attachment failed',
        e instanceof Error ? e.message : 'Could not attach the selected media.',
      );
    } finally {
      setUploading(false);
    }
  };

  /**
   * Attaches a file from the device.
   *
   * The phone picks the document with `expo-document-picker`, uploads it and
   * sends a `FILE` message. A **cancelled** pick is not a failure: the
   * handler simply does nothing, and the menu closes on nothing because
   * nothing happened.
   */
  const transfer = useRef<AbortController|null>(null);
  const [transferLabel,setTransferLabel]=useState('');
  useEffect(()=>()=>{transfer.current?.abort();},[draftScope?.chat,draftScope?.user]);
  const pickFile = async () => {
    if (!onSendFile) {
      Alert.alert(
        'Attachments unavailable',
        'This build cannot pick a file from the device.',
      );
      return;
    }
    if(transfer.current) return;
    const controller = new AbortController();
    transfer.current=controller;
    setUploading(true);
    try {
      await onSendFile({signal:controller.signal,progress:setTransferLabel});
    } catch (e) {
      if(controller.signal.aborted) return;
      Alert.alert(
        'Attachment failed',
        e instanceof Error ? e.message : 'Could not attach the selected file.',
      );
    } finally {
      transfer.current=null;
      setTransferLabel('');
      setUploading(false);
    }
  };

  /**
   * The menu of "everything a message can be besides text".
   *
   * The poll and the scheduled message live in the same menu as the
   * attachments: they are all the things a message can be besides text. An
   * entry appears only when the caller can actually carry it out — the
   * "File" entry needs `onSendFile`, and without one it could only fail.
   */
  const attachOptions: AttachMenuOption[] = [];
  if (onSendMedia) attachOptions.push({key:'pack',label:'Stickers and GIFs',icon:'✨'});
  if (draftScope?.user) attachOptions.push({key:'location',label:'Add current location to draft',icon:'📍'});
  if (onSendMedia || onSendImage) {
    attachOptions.push({ key: 'image', label: 'Photo', icon: '🖼' });
    if (onSendMedia) {
      attachOptions.push({ key: 'video', label: 'Video', icon: '🎬' });
      attachOptions.push({ key: 'video-note', label: 'Record video note', icon: '📹' });
    }
  }
  if (onSendFile) {
    attachOptions.push({ key: 'file', label: 'File', icon: '📎' });
  }
  if (onCreatePoll) attachOptions.push({ key: 'poll', label: 'Poll', icon: '📊' });
  if (onScheduleMessage) {
    attachOptions.push({ key: 'schedule', label: 'Schedule', icon: '⏰' });
  }
  if (onShowScheduled) {
    attachOptions.push({ key: 'scheduled', label: 'Scheduled', icon: '🗓' });
  }
  if (onAskAI) attachOptions.push({ key: 'ai', label: 'Ask Aether AI', icon: '🤖' });
  if (draftScope) attachOptions.push({key:'sketch',label:'Sketch',icon:'✏️'});

  /** Carries out one entry of the menu. */
  const runAttachOption = (key: string) => {
    setAttachMenuOpen(false);
    if (key==='sketch') { setSketch(true); return; }
    if (key === 'pack') { setShelf('All'); setSearchPack(''); return; }
    if (key === 'location') { void addLocation(); return; }
    if (key === 'poll') {
      onCreatePoll?.();
      return;
    }
    if (key === 'schedule') {
      onScheduleMessage?.();
      return;
    }
    if (key === 'scheduled') {
      onShowScheduled?.();
      return;
    }
    if (key === 'ai') {
      onAskAI?.();
      return;
    }
    if (key === 'file') {
      void pickFile();
      return;
    }
    void pickMedia(key as MediaKind);
  };

  const handleAttach = () => {
    if (uploading) return;
    if (attachOptions.length === 0) return;

    // iOS has a native action sheet that takes any number of entries.
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ['Cancel', ...attachOptions.map((option) => option.label)],
          cancelButtonIndex: 0,
          userInterfaceStyle: 'dark',
        },
        (index) => {
          if (index === 0) return;
          runAttachOption(attachOptions[index - 1].key);
        },
      );
      return;
    }

    // Android's `Alert.alert` keeps **only three buttons** — React Native
    // drops the rest without a word ("At most three buttons … Ignore
    // rest."). The menu has more than three entries, so on Android it is a
    // sheet: every entry is reachable.
    setAttachMenuOpen(true);
  };

  const handleVoiceRecorded = async (recordingResult: VoiceRecording) => {
    if (!onSendVoiceNote) {
      Alert.alert('Voice messages unavailable', 'No voice-note handler is configured.');
      return;
    }
    try {
      await onSendVoiceNote(recordingResult);
    } catch (e) {
      Alert.alert(
        'Voice message failed',
        e instanceof Error ? e.message : 'Could not send the voice message.',
      );
    }
  };

  return (
    <SafeAreaView edges={['bottom']} style={styles.wrapper} testID="composer-safe-area">
      {sketch && <SketchEditor key={JSON.stringify([draftScope,replyTo?.id,replyTo?.is_deleted,replyTo?.expires_at])}
        base={replyTo?.is_deleted || replyTo?.expires_at ? undefined : replyTo?.preview}
        send={body=>onSend(body,replyTo?.id)} close={()=>setSketch(false)} />}
      {!!transferLabel && <TouchableOpacity accessibilityRole="button" onPress={()=>transfer.current?.abort()}>
        <Text style={{color:'#88dafa',padding:10}}>{transferLabel} · Cancel</Text>
      </TouchableOpacity>}
      {searchPack !== null && <Modal visible animationType="slide" onRequestClose={()=>setSearchPack(null)}>
        <SafeAreaView style={{flex:1,padding:16,backgroundColor:'#17243e'}}>
          <TouchableOpacity onPress={()=>setSearchPack(null)}><Text style={{color:'#88dafa',padding:12}}>Close stickers and GIFs</Text></TouchableOpacity>
          <TextInput accessibilityLabel="Search stickers and GIFs" placeholder="Try love, cool or GIF" placeholderTextColor="#afc6dd"
            style={{color:'white',padding:12}} value={searchPack} onChangeText={setSearchPack}/>
          {!!draftScope?.user && <View style={{flexDirection:'row',flexWrap:'wrap'}}>
            {(['All','Favorites','Recent'] as const).map(name=>
              <TouchableOpacity key={name} accessibilityRole="button" accessibilityState={{selected:shelf===name}}
                onPress={()=>setShelf(name)}>
                <Text style={{padding:14,color:shelf===name?'#88dafa':'white'}}>{name}</Text>
              </TouchableOpacity>)}
          </View>}
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{flexDirection:'row',flexWrap:'wrap'}}>
            {choices.map(r=><View key={r.id} style={{width:'50%',alignItems:'center'}}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={r.label}
                style={{alignItems:'center',paddingVertical:10}}
                onPress={()=>Alert.alert('Send '+r.label+'?', 'This image will be uploaded without end-to-end encryption.', [
                  {text:'Cancel',style:'cancel'}, {text:'Send',onPress:()=>{library.select(r.id); setSearchPack(null); void pickMedia(`reaction:${r.id}`);}},
                ])}>
                <Image style={{width:96,height:96}} source={{uri:'data:'+r.mime+';base64,'+r.data}}/>
                <Text style={{color:'white'}}>{r.label}</Text>
              </TouchableOpacity>
              {!!draftScope?.user && <TouchableOpacity accessibilityRole="button" accessibilityLabel={'Favorite '+r.label}
                accessibilityState={{selected:library.saved(r.id)}} onPress={()=>{library.toggle(r.id); refreshShelf(n=>n+1);}}>
                <Text style={{color:'#ffd670',padding:12,fontSize:20}}>{library.saved(r.id)?'★':'☆'}</Text>
              </TouchableOpacity>}
            </View>)}
            {!choices.length && <Text style={{color:'white'}}>No matching stickers or GIFs</Text>}
          </ScrollView>
        </SafeAreaView>
      </Modal>}
      {locating && <TouchableOpacity accessibilityRole="button" onPress={() => {
        locationRequest.current++; setLocating(false);
      }}><Text style={{color:'#88dafa',padding:10}}>Finding location… Cancel</Text></TouchableOpacity>}
      {!!draftScope?.user && <View style={{ paddingHorizontal: 12 }}>
        <TouchableOpacity accessibilityRole="button" onPress={() => draft.toggle(!draft.open)}>
          <Text style={{ color: '#88dafa', paddingVertical: 7 }}>Transfer draft{draft.automatic ? ' · Sync on' : ''}</Text>
        </TouchableOpacity>
        {!draft.open && !!draft.notice && <Text style={{color:'white'}}>{draft.notice}</Text>}
        {draft.open && <>
          <TouchableOpacity accessibilityRole="button" disabled={draft.busy} onPress={draft.sync}>
            <Text style={{color:'#88dafa', paddingVertical:8}}>{draft.automatic ? 'Stop draft sync' : 'Sync while this chat is open'}</Text>
          </TouchableOpacity>
          <Text style={{color:'white'}}>Use the same private key on both devices. Clearing or sending removes the synced copy after a short delay.</Text>
          <Text style={{color:'#ddd'}}>Keep the key private. Enter it on your other device. Sending does not remove the saved copy.</Text>
          <TextInput accessibilityLabel="Private draft key" placeholder="Private draft key" placeholderTextColor="#aaa"
            style={{color:'white', paddingVertical:8}} editable={!draft.busy} autoCorrect={false} autoCapitalize="none"
            autoComplete="off" value={draft.key} onChangeText={draft.change} />
          <View style={{flexDirection:'row', flexWrap:'wrap', gap:12}}>
            {!draft.key && <TouchableOpacity disabled={draft.busy} onPress={draft.generate}>
              <Text style={{color:'#88dafa', paddingVertical:8}}>Generate key</Text>
            </TouchableOpacity>}
            {(['Save','Restore','Remove'] as const).map(a =>
              <TouchableOpacity key={a} disabled={draft.busy} onPress={() => draft.run(a)}>
                <Text style={{color:'#88dafa', paddingVertical:8}}>{a} draft</Text>
              </TouchableOpacity>)}
          </View>
          {!!draft.notice && <Text accessibilityLiveRegion="polite" style={{color:'white'}}>{draft.notice}</Text>}
        </>}
      </View>}
      {replyTo ? (
        <View style={styles.replyBar} testID="composer-reply-bar">
          <View style={styles.replyBarContent}>
            <Text style={styles.replyBarTitle} numberOfLines={1}>
              {replyTo.senderName ? `Reply to ${replyTo.senderName}` : 'Reply'}
            </Text>
            {replyTo.preview ? (
              <Text style={styles.replyBarPreview} numberOfLines={1}>
                {replyTo.preview}
              </Text>
            ) : null}
          </View>
          <TouchableOpacity
            style={styles.replyCancel}
            onPress={() => onCancelReply?.()}
            testID="composer-cancel-reply"
            accessibilityLabel="Cancel reply">
            <Text style={styles.replyCancelIcon}>✕</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View style={styles.container}>
      <TouchableOpacity
        style={styles.attachBtn}
        onPress={handleAttach}
        disabled={uploading}
        testID="open-attach-menu"
        accessibilityRole="button"
        accessibilityLabel="Attach">
        {uploading ? (
          <ActivityIndicator color="#4FC3F7" size="small" />
        ) : (
          <Text style={styles.attachIcon}>📎</Text>
        )}
      </TouchableOpacity>
      <TextInput
        style={styles.input}
        value={text}
        testID="message-input"
        accessibilityLabel="Message"
        onChangeText={(val) => {
          setText(val);
          // An emptied composer means "I stopped typing". Announcing typing
          // here would keep the peer's indicator alive for its full expiry
          // after the text is already gone.
          onTyping?.(val.trim().length > 0);
        }}
        placeholder={placeholder}
        placeholderTextColor="#5E7A8E"
        multiline
        maxLength={4096}
      />
      {text.trim().length > 0 ? (
        <TouchableOpacity
          style={styles.sendBtn}
          onPress={() => {
            void handleSend();
          }}
          testID="send-button">
          <Text style={styles.sendIcon}>↑</Text>
        </TouchableOpacity>
      ) : onSendVoiceNote ? (
        <TouchableOpacity
          style={styles.micBtn}
          onPress={() => setRecording(true)}
          disabled={uploading}
          testID="open-voice-recorder">
          <Text style={styles.micIcon}>🎙</Text>
        </TouchableOpacity>
      ) : null}

      <VoiceRecorder
        visible={recording}
        onRecorded={handleVoiceRecorded}
        onCancel={() => setRecording(false)}
        onError={(message) => Alert.alert('Voice message failed', message)}
      />
      </View>

      {/* The attach menu. On Android this is a sheet, because the native
          alert keeps only three of the eight entries. */}
      <AttachMenuSheet
        visible={attachMenuOpen}
        options={attachOptions}
        onSelect={runAttachOption}
        onClose={() => setAttachMenuOpen(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#1E2C3A',
    borderTopWidth: 1,
    borderTopColor: '#2A3A4A',
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#182533',
    borderLeftWidth: 3,
    borderLeftColor: '#4FC3F7',
  },
  replyBarContent: {
    flex: 1,
  },
  replyBarTitle: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '600',
  },
  replyBarPreview: {
    color: '#7E93A0',
    fontSize: 12,
  },
  replyCancel: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  replyCancelIcon: {
    color: '#7E93A0',
    fontSize: 14,
  },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  attachBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#15232E',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 6,
  },
  attachIcon: {
    fontSize: 16,
  },
  input: {
    flex: 1,
    backgroundColor: '#15232E',
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 16,
    maxHeight: 100,
  },
  sendBtn: {
    marginLeft: 8,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#2B5278',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendIcon: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  micBtn: {
    marginLeft: 8,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#2B5278',
    alignItems: 'center',
    justifyContent: 'center',
  },
  micIcon: {
    fontSize: 16,
  },
});
