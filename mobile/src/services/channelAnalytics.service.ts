import api, { ApiError } from './api';
import type { ChannelAnalytics } from '../types';

/**
 * The channel dashboard's numbers.
 *
 * The backend computes them from the data it actually holds:
 *
 *  - `chat_members` for the subscriber count,
 *  - `messages` and `message_reactions` for the posts and their reactions,
 *  - the Redis view counters (`views:<messageId>`) for the views.
 *
 * Nothing here is invented and nothing is guessed: a number the server cannot
 * compute comes back as `null` and the phone shows a dash for it.
 *
 * The route needs the caller to be a **member** of the chat — a non-member
 * is refused with a `403`, and the phone shows the server's own words.
 */
export const CHANNEL_ANALYTICS_ERROR_CODES = {
  /** The server's answer was not the shape the route promises. */
  RESPONSE_INVALID: 'CHANNEL_ANALYTICS_RESPONSE_INVALID',
} as const;

/** A number the server sent — finite, not a string, not `NaN`. */
function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** One post of the channel, with the numbers the dashboard needs. */
function isTopPost(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const post = value as { id?: unknown; text?: unknown; views?: unknown; reactions?: unknown };
  return (
    typeof post.id === 'string' &&
    typeof post.text === 'string' &&
    isNumber(post.views) &&
    isNumber(post.reactions)
  );
}

/** One bucket of the hourly histogram. */
function isHourBucket(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const bucket = value as { hour?: unknown; views?: unknown };
  return typeof bucket.hour === 'string' && isNumber(bucket.views);
}

export class ChannelAnalyticsService {
  /**
   * The dashboard numbers of a channel.
   *
   * A `2xx` answer that does not carry the numbers is a **failure**, not an
   * empty dashboard: the phone must not show a channel with no subscribers
   * and no posts when the server simply answered something else.
   */
  static async getChannelAnalytics(chatId: string): Promise<ChannelAnalytics> {
    const response = await api.call<Partial<ChannelAnalytics>>(
      'GET',
      `/channels/${chatId}/analytics`,
    );

    const valid =
      !!response &&
      typeof response.channelTitle === 'string' &&
      isNumber(response.subscriberCount) &&
      isNumber(response.totalViews) &&
      isNumber(response.viewsLast24h) &&
      isNumber(response.messageCount) &&
      isNumber(response.totalReactions) &&
      (response.engagementRate === null || isNumber(response.engagementRate)) &&
      Array.isArray(response.topPosts) &&
      response.topPosts.every(isTopPost) &&
      Array.isArray(response.viewsByHour) &&
      response.viewsByHour.every(isHourBucket);

    if (!valid) {
      throw new ApiError(
        'The server did not return the channel analytics',
        undefined,
        CHANNEL_ANALYTICS_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return {
      channelTitle: response.channelTitle as string,
      subscriberCount: response.subscriberCount as number,
      totalViews: response.totalViews as number,
      viewsLast24h: response.viewsLast24h as number,
      engagementRate: response.engagementRate ?? null,
      messageCount: response.messageCount as number,
      totalReactions: response.totalReactions as number,
      topPosts: response.topPosts as ChannelAnalytics['topPosts'],
      viewsByHour: response.viewsByHour as ChannelAnalytics['viewsByHour'],
    };
  }
}

export default ChannelAnalyticsService;
