import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { formatDuration } from '../services/voiceNote.service';
import { mediaSource } from '../services/mediaSource';

interface Props {
  /** The media URL the backend stored. */
  url?: string;
  /** How long the note is, in seconds. */
  duration?: number;
  /** The amplitude bars the recorder captured. */
  waveform?: number[];
  /** Whether the note is the user's own (the colours follow the bubble). */
  isOwn?: boolean;
}

/** The bars a note without a waveform is drawn with. */
const DEFAULT_WAVEFORM = [0.4, 0.7, 0.9, 0.5, 0.8, 0.4, 0.9, 0.6, 0.3, 0.7, 0.5, 0.8];

/**
 * VoiceNotePlayer — play a voice note.
 *
 * The player is created **without a source** and the source is loaded on
 * the first tap, so a conversation with twenty voice notes does not fetch
 * twenty files the moment it is opened. The browser does the same: it
 * creates its `Audio` element when the note is tapped.
 *
 * The drawn waveform is the one the recorder captured. A note that carries
 * no waveform is drawn with a flat placeholder — the same fallback the
 * browser uses.
 */
export default function VoiceNotePlayer({ url, duration, waveform, isOwn }: Props) {
  const player = useAudioPlayer(null, { updateInterval: 200 });
  const status = useAudioPlayerStatus(player);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const bars = useMemo(
    () => (waveform && waveform.length ? waveform : DEFAULT_WAVEFORM),
    [waveform],
  );

  const total = status.duration > 0 ? status.duration : duration || 0;
  const progress = total > 0 ? Math.min(1, status.currentTime / total) : 0;

  const pending = React.useRef(false);
  const active = React.useRef(true);
  React.useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const toggle = useCallback(async () => {
    if (!url || pending.current) return;
    pending.current = true;
    setFailed(false);
    try {
      if (!loaded) {
        const source = await mediaSource(url);
        if (!active.current) return;
        player.replace(source);
        setLoaded(true);
      }
      if (status.playing) {
        player.pause();
      } else {
        player.play();
      }
    } catch {
      if (active.current) { setFailed(true); setLoaded(false); }
    } finally { pending.current = false; }
  }, [loaded, player, status.playing, url]);

  if (!url) {
    return (
      <View style={styles.row} testID="voice-note-unavailable">
        <Text style={[styles.label, isOwn ? styles.ownText : styles.otherText]}>
          Voice message unavailable
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.row} testID="voice-note">
      <TouchableOpacity
        style={styles.playBtn}
        onPress={toggle}
        accessibilityLabel={failed ? 'Retry audio' : status.playing ? 'Pause audio' : 'Play audio'}
        testID="voice-note-play">
        <Text style={styles.playIcon}>{status.playing ? '❚❚' : '▶'}</Text>
      </TouchableOpacity>

      <View style={styles.body}>
        <View style={styles.waveform}>
          {bars.slice(0, 48).map((value, index) => {
            const played = index / Math.max(1, Math.min(48, bars.length) - 1) <= progress;
            return (
              <View
                key={index}
                style={[
                  styles.waveBar,
                  { height: Math.max(3, Math.round(value * 24)) },
                  played ? styles.waveBarPlayed : null,
                ]}
              />
            );
          })}
        </View>
        {failed ? (
          <Text style={styles.error} testID="voice-note-error">
            The voice note could not be played.
          </Text>
        ) : null}
      </View>

      <Text style={[styles.duration, isOwn ? styles.ownText : styles.otherText]}>
        {formatDuration(total)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 200,
  },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#2B5278',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  playIcon: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  body: {
    flex: 1,
    justifyContent: 'center',
  },
  waveform: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 26,
    gap: 2,
  },
  waveBar: {
    width: 3,
    borderRadius: 2,
    backgroundColor: '#5E7A8E',
  },
  waveBarPlayed: {
    backgroundColor: '#4FC3F7',
  },
  duration: {
    fontSize: 12,
    marginLeft: 8,
  },
  label: {
    fontSize: 13,
  },
  ownText: {
    color: '#E8ECEF',
  },
  otherText: {
    color: '#B7C4CE',
  },
  error: {
    color: '#EF5350',
    fontSize: 11,
    marginTop: 2,
  },
});
