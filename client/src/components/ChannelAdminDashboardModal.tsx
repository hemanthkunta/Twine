import React, { useState, useEffect, useMemo } from 'react';
import { BarChart3, Users, Eye, TrendingUp, X, Sparkles, Radio, Shield, Heart } from 'lucide-react';
import { ApiService } from '../services/api';
import { ChannelAnalytics } from '../types/index';

interface ChannelAdminDashboardModalProps {
  chatId: string;
  channelTitle: string;
  onClose: () => void;
}

/** What the dashboard shows when the server could not compute a number. */
const NO_VALUE = '—';

export const ChannelAdminDashboardModal: React.FC<ChannelAdminDashboardModalProps> = ({
  chatId,
  channelTitle,
  onClose,
}) => {
  const [analytics, setAnalytics] = useState<ChannelAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    ApiService.getChannelAnalytics(chatId)
      .then((data) => {
        if (!cancelled) setAnalytics(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [chatId]);

  // The bars are scaled against the channel's own busiest bucket, so the
  // histogram shows the real shape of the traffic whatever its size.
  const peakViews = useMemo(
    () => (analytics?.viewsByHour ?? []).reduce((peak, bucket) => Math.max(peak, bucket.views), 0),
    [analytics]
  );

  const engagement =
    analytics?.engagementRate === null || analytics?.engagementRate === undefined
      ? NO_VALUE
      : `${analytics.engagementRate.toFixed(1)}%`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-2xl glass-modal rounded-3xl overflow-hidden shadow-2xl border border-[rgba(255,255,255,0.12)]">
        {/* Header */}
        <div className="p-4 px-6 bg-theme-secondary border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-purple-500/15 border border-purple-500/30 text-purple-400">
              <Radio className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Channel Analytics & Admin Dashboard</h3>
              <p className="text-[11px] text-theme-secondary">{analytics?.channelTitle ?? channelTitle}</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-theme-secondary hover:text-white hover:bg-theme-input"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {loading ? (
            <div className="py-12 text-center text-xs text-theme-secondary">Loading broadcast telemetry...</div>
          ) : failed ? (
            <div className="py-12 text-center text-xs text-theme-secondary">
              The analytics could not be loaded.
            </div>
          ) : (
            <>
              {/* Stat Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)]">
                  <div className="flex items-center space-x-1.5 text-[10px] text-theme-secondary font-semibold uppercase tracking-wider mb-1">
                    <Users className="w-3.5 h-3.5 text-blue-400" />
                    <span>Subscribers</span>
                  </div>
                  <div className="text-lg font-bold text-white font-mono">
                    {analytics?.subscriberCount ?? NO_VALUE}
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)]">
                  <div className="flex items-center space-x-1.5 text-[10px] text-theme-secondary font-semibold uppercase tracking-wider mb-1">
                    <Eye className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Total Views</span>
                  </div>
                  <div className="text-lg font-bold text-white font-mono">
                    {analytics?.totalViews ?? NO_VALUE}
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)]">
                  <div className="flex items-center space-x-1.5 text-[10px] text-theme-secondary font-semibold uppercase tracking-wider mb-1">
                    <TrendingUp className="w-3.5 h-3.5 text-[#3fc5f0]" />
                    <span>Views (24h)</span>
                  </div>
                  <div className="text-lg font-bold text-white font-mono">
                    {analytics?.viewsLast24h ?? NO_VALUE}
                  </div>
                  <div className="text-[9px] text-theme-secondary mt-0.5">posts of the last day</div>
                </div>

                <div className="p-3 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)]">
                  <div className="flex items-center space-x-1.5 text-[10px] text-theme-secondary font-semibold uppercase tracking-wider mb-1">
                    <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                    <span>Engagement</span>
                  </div>
                  <div className="text-lg font-bold text-white font-mono">{engagement}</div>
                  <div className="text-[9px] text-theme-secondary mt-0.5">reactions per 100 posts</div>
                </div>
              </div>

              {/* Hourly Views Histogram */}
              <div className="p-4 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] space-y-3">
                <div className="flex items-baseline justify-between">
                  <h4 className="text-xs font-bold text-theme-secondary uppercase tracking-wider">
                    Views by Post Hour
                  </h4>
                  <span className="text-[10px] text-theme-secondary">UTC, 4-hour buckets</span>
                </div>
                {peakViews > 0 ? (
                  <div className="h-28 flex items-end justify-between space-x-2 pt-4 px-2">
                    {(analytics?.viewsByHour || []).map((v, i) => (
                      <div key={i} className="flex-1 flex flex-col items-center space-y-1">
                        <div
                          className="w-full rounded-t-lg bg-gradient-to-t from-[#2f88ff] to-[#3fc5f0] transition-all duration-500"
                          style={{ height: `${Math.max(16, (v.views / peakViews) * 80)}px` }}
                        />
                        <span className="text-[9px] font-mono text-theme-secondary">{v.hour}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-6 text-center text-xs text-theme-secondary">
                    No views recorded yet
                  </div>
                )}
              </div>

              {/* Top Performing Broadcasts */}
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-theme-secondary uppercase tracking-wider">
                  Top Performing Broadcast Posts
                </h4>
                {(analytics?.topPosts ?? []).length === 0 ? (
                  <div className="py-4 text-center text-xs text-theme-secondary">
                    This channel has no posts yet
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {(analytics?.topPosts || []).map((post, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-xl bg-theme-deep border border-[rgba(255,255,255,0.04)] flex items-center justify-between text-xs"
                      >
                        <span className="text-white/90 truncate flex-1 mr-4">{post.text}</span>
                        <div className="flex items-center space-x-3 text-[11px] font-mono text-theme-secondary flex-shrink-0">
                          <span className="flex items-center space-x-1">
                            <Eye className="w-3 h-3 text-emerald-400" />
                            <span>{post.views}</span>
                          </span>
                          <span className="flex items-center space-x-1">
                            <Heart className="w-3 h-3 text-rose-400" />
                            <span>{post.reactions}</span>
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* What the numbers are */}
              <div className="p-3 rounded-xl bg-theme-deep border border-[rgba(255,255,255,0.04)] text-[10px] text-theme-secondary space-y-1">
                <div className="flex items-center space-x-1.5 font-semibold uppercase tracking-wider">
                  <BarChart3 className="w-3 h-3" />
                  <span>How these numbers are counted</span>
                </div>
                <div>Subscribers — the members of this channel.</div>
                <div>Views — one per member who read a post.</div>
                <div>Views (24h) — the views of the posts published in the last day.</div>
                <div>
                  Engagement — reactions per 100 posts
                  {analytics ? ` (${analytics.totalReactions} reactions on ${analytics.messageCount} ${analytics.messageCount === 1 ? 'post' : 'posts'})` : ''}.
                </div>
                <div className="flex items-center space-x-1.5 pt-1">
                  <Shield className="w-3 h-3" />
                  <span>Every figure comes from this channel's own data.</span>
                </div>
              </div>
            </>
          )}

          <button
            onClick={onClose}
            className="w-full py-2.5 bg-theme-elevated hover:bg-[#28384b] text-white font-semibold text-xs rounded-xl border border-theme transition-all"
          >
            Close Dashboard
          </button>
        </div>
      </div>
    </div>
  );
};
