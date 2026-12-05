import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import ChannelAnalyticsService from '../services/channelAnalytics.service';
import type { ChannelAnalytics } from '../types';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The channel the dashboard is for. */
  chatId: string;
  /** The channel's title — shown in the header while the numbers load. */
  channelTitle?: string;
  /** The sheet was closed. */
  onClose: () => void;
}

/** What the dashboard shows when the server could not compute a number. */
const NO_VALUE = '—';

/**
 * The channel dashboard.
 *
 * The sheet asks the server for the channel's numbers and shows **exactly**
 * what the server answered. The backend computes them from the channel's own
 * data — its members, its posts, their reactions and the real view counters —
 * so there is nothing here the phone could have invented.
 *
 * Two rules the sheet keeps:
 *
 *  - **A number the server could not compute is a dash, not a zero.** The
 *    engagement rate of a channel with no posts is `null` on the wire, and
 *    the sheet shows `—`; it never rounds "no posts" down to "0%".
 *  - **The bars are scaled against the channel's own busiest bucket**, so the
 *    histogram shows the real shape of the traffic whatever its size.
 */
export default function ChannelAnalyticsSheet({
  visible,
  chatId,
  channelTitle,
  onClose,
}: Props) {
  const [analytics, setAnalytics] = useState<ChannelAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setAnalytics(null);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setAnalytics(null);

    ChannelAnalyticsService.getChannelAnalytics(chatId)
      .then((result) => {
        if (!cancelled) setAnalytics(result);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'The analytics could not be fetched.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [visible, chatId]);

  const peakViews = useMemo(
    () =>
      (analytics?.viewsByHour ?? []).reduce(
        (peak, bucket) => Math.max(peak, bucket.views),
        0,
      ),
    [analytics],
  );

  const engagement =
    analytics?.engagementRate === null || analytics?.engagementRate === undefined
      ? NO_VALUE
      : `${analytics.engagementRate.toFixed(1)}%`;

  const title = analytics?.channelTitle ?? channelTitle;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="channel-analytics-modal">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>📡 Channel analytics</Text>
              {title ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  {title}
                </Text>
              ) : null}
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close"
              testID="channel-analytics-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {loading ? (
              <View style={styles.stateBox} testID="channel-analytics-loading">
                <ActivityIndicator color="#4FC3F7" />
                <Text style={styles.stateText}>Loading broadcast telemetry…</Text>
              </View>
            ) : error ? (
              <View style={styles.stateBox} testID="channel-analytics-error">
                <Text style={styles.errorTitle}>The analytics failed</Text>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : analytics ? (
              <>
                <View style={styles.statGrid}>
                  <View style={styles.statCard}>
                    <Text style={styles.statLabel}>SUBSCRIBERS</Text>
                    <Text style={styles.statValue} testID="channel-analytics-subscribers">
                      {analytics.subscriberCount}
                    </Text>
                  </View>
                  <View style={styles.statCard}>
                    <Text style={styles.statLabel}>TOTAL VIEWS</Text>
                    <Text style={styles.statValue} testID="channel-analytics-total-views">
                      {analytics.totalViews}
                    </Text>
                  </View>
                  <View style={styles.statCard}>
                    <Text style={styles.statLabel}>VIEWS (24H)</Text>
                    <Text style={styles.statValue} testID="channel-analytics-views-24h">
                      {analytics.viewsLast24h}
                    </Text>
                    <Text style={styles.statHint}>posts of the last day</Text>
                  </View>
                  <View style={styles.statCard}>
                    <Text style={styles.statLabel}>ENGAGEMENT</Text>
                    <Text style={styles.statValue} testID="channel-analytics-engagement">
                      {engagement}
                    </Text>
                    <Text style={styles.statHint}>reactions per 100 posts</Text>
                  </View>
                </View>

                <Text style={styles.sectionLabel}>Views by post hour</Text>
                <Text style={styles.sectionHint}>UTC, 4-hour buckets</Text>
                {peakViews > 0 ? (
                  <View style={styles.histogram} testID="channel-analytics-hourly">
                    {analytics.viewsByHour.map((bucket, index) => (
                      <View key={`${bucket.hour}-${index}`} style={styles.barColumn}>
                        <View
                          style={[
                            styles.bar,
                            {
                              height: Math.max(4, Math.round((bucket.views / peakViews) * 60)),
                            },
                          ]}
                          testID={`channel-analytics-hour-${bucket.hour}`}
                        />
                        <Text style={styles.barLabel}>{bucket.hour}</Text>
                      </View>
                    ))}
                  </View>
                ) : (
                  <Text style={styles.emptyText} testID="channel-analytics-no-views">
                    No views recorded yet
                  </Text>
                )}

                <Text style={styles.sectionLabel}>Top performing posts</Text>
                {analytics.topPosts.length === 0 ? (
                  <Text style={styles.emptyText} testID="channel-analytics-no-posts">
                    This channel has no posts yet
                  </Text>
                ) : (
                  <View testID="channel-analytics-top-posts">
                    {analytics.topPosts.map((post) => (
                      <View key={post.id} style={styles.postRow}>
                        <Text style={styles.postText} numberOfLines={2}>
                          {post.text}
                        </Text>
                        <View style={styles.postNumbers}>
                          <Text style={styles.postNumber}>👁 {post.views}</Text>
                          <Text style={styles.postNumber}>♥ {post.reactions}</Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}

                <View style={styles.explainer}>
                  <Text style={styles.explainerTitle}>How these numbers are counted</Text>
                  <Text style={styles.explainerText}>
                    Subscribers — the members of this channel.
                  </Text>
                  <Text style={styles.explainerText}>
                    Views — one per member who read a post.
                  </Text>
                  <Text style={styles.explainerText}>
                    Views (24h) — the views of the posts published in the last day.
                  </Text>
                  <Text style={styles.explainerText}>
                    Engagement — reactions per 100 posts ({analytics.totalReactions}{' '}
                    reactions on {analytics.messageCount}{' '}
                    {analytics.messageCount === 1 ? 'post' : 'posts'}).
                  </Text>
                  <Text style={styles.explainerText}>
                    Every figure comes from this channel's own data.
                  </Text>
                </View>
              </>
            ) : null}
          </ScrollView>

          <TouchableOpacity
            onPress={onClose}
            style={styles.footerButton}
            accessibilityRole="button"
            testID="channel-analytics-done">
            <Text style={styles.footerText}>Close dashboard</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    justifyContent: 'center',
    padding: 16,
  },
  card: {
    backgroundColor: '#17212B',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#2A3A4A',
    maxHeight: '85%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  headerText: {
    flex: 1,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    color: '#7E93A0',
    fontSize: 12,
    marginTop: 2,
  },
  closeButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  closeIcon: {
    color: '#7E93A0',
    fontSize: 16,
  },
  body: {
    paddingHorizontal: 16,
  },
  bodyContent: {
    paddingVertical: 14,
    gap: 6,
  },
  stateBox: {
    alignItems: 'center',
    paddingVertical: 28,
    gap: 8,
  },
  stateText: {
    color: '#7E93A0',
    fontSize: 13,
  },
  errorTitle: {
    color: '#F87171',
    fontSize: 15,
    fontWeight: '700',
  },
  errorText: {
    color: '#EF5350',
    fontSize: 13,
    textAlign: 'center',
  },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
  },
  statCard: {
    flexGrow: 1,
    flexBasis: '46%',
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 10,
  },
  statLabel: {
    color: '#7E93A0',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  statValue: {
    color: '#E8ECEF',
    fontSize: 20,
    fontWeight: '700',
    marginTop: 2,
  },
  statHint: {
    color: '#7E93A0',
    fontSize: 9,
    marginTop: 2,
  },
  sectionLabel: {
    color: '#4FC3F7',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 10,
    marginBottom: 2,
  },
  sectionHint: {
    color: '#7E93A0',
    fontSize: 10,
    marginBottom: 6,
  },
  histogram: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    height: 78,
    gap: 6,
  },
  barColumn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  bar: {
    width: '100%',
    minWidth: 8,
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
    backgroundColor: '#3FC5F0',
  },
  barLabel: {
    color: '#7E93A0',
    fontSize: 9,
    marginTop: 3,
  },
  emptyText: {
    color: '#7E93A0',
    fontSize: 12,
    fontStyle: 'italic',
    marginBottom: 4,
  },
  postRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0F1822',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 10,
    marginBottom: 6,
    gap: 8,
  },
  postText: {
    flex: 1,
    color: '#E8ECEF',
    fontSize: 12,
  },
  postNumbers: {
    gap: 2,
  },
  postNumber: {
    color: '#7E93A0',
    fontSize: 11,
  },
  explainer: {
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 10,
    marginTop: 10,
    gap: 3,
  },
  explainerTitle: {
    color: '#7E93A0',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  explainerText: {
    color: '#7E93A0',
    fontSize: 10,
    lineHeight: 15,
  },
  footerButton: {
    margin: 16,
    marginTop: 0,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#28384B',
    alignItems: 'center',
  },
  footerText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
});
