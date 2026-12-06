import api, { ApiError } from './api';
import type { Message, SmartRepliesAnswer, SmartReplyReason } from '../types';

/**
 * The AI surface for the phone.
 *
 * The backend already served eight AI routes; the browser used six of them
 * and the phone used **none** — the whole surface was missing here. This
 * service is the phone's door to those routes, and it goes through
 * `ApiService.call`, so every request carries the access token, is renewed
 * once when the server answers `419`, and every failure arrives as an
 * `ApiError` with the server's status and its machine-readable code.
 *
 * ## What the server can actually see
 *
 * The server stores an encrypted message's body in `ciphertext_payload` and
 * leaves `content_text` empty. Every AI route that reads a conversation
 * therefore reads **nothing** in an encrypted chat. The routes answer
 * honestly about it (the summary says there is no readable message, the
 * topics come back empty, the smart replies come back empty), and the UI
 * says the same thing — the phone never dresses an empty answer up as an
 * insight.
 *
 * ## What the server does *not* do
 *
 *  - The moderation route is a **classifier**, not a bot: it answers
 *    `ALLOW`/`WARN`/`DELETE` for a text the caller submits. It does not
 *    delete anything, does not warn anybody in the chat and keeps no log.
 *  - The translate route **labels** the language; it does not translate the
 *    text. The phone says so where the answer is shown.
 *  - Voice transcription is not exposed here: the server's transcription is
 *    one of four canned sentences, so a UI for it would be a lie. The
 *    browser does not expose it either.
 */

/** How strict the classifier should be. */
export type AISensitivity = 'LOW' | 'MEDIUM' | 'STRICT';

/** What the classifier recommends for a text. */
export type ModerationAction = 'ALLOW' | 'WARN' | 'DELETE';

/** The category the classifier put the text in. */
export type ModerationCategory = 'SPAM' | 'TOXICITY' | 'PHISHING' | 'CLEAN';

/** The tone the summariser read in the conversation. */
export type AISentiment = 'positive' | 'neutral' | 'urgent';

/** The summary of a conversation. */
export interface AISummary {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  sentiment: AISentiment;
}

/** The answer of the translate route. */
export interface AITranslation {
  original: string;
  translated: string;
  targetLang: string;
}

/** One hit of the semantic search. */
export interface AISemanticResult {
  message: Message;
  score: number;
  matchReason: string;
}

/** The classifier's answer. */
export interface AIModerationResult {
  flagged: boolean;
  reason?: string;
  action: ModerationAction;
  category?: ModerationCategory;
}

/** The topics the server derived from a group's messages. */
export interface AITopicSuggestions {
  suggestedTopics: string[];
  suggestedRename?: string;
  activitySummary: string;
}

/**
 * The machine-readable codes this service raises on its own.
 *
 * They are the client's own codes — the server does not send them — so they
 * say what the *phone* refused, not what the server refused.
 */
export const AI_ERROR_CODES = {
  /** The server's answer was not the shape the route promises. */
  RESPONSE_INVALID: 'AI_RESPONSE_INVALID',
  /** The caller asked for something with no answer (an empty query, a blank text). */
  REQUEST_INVALID: 'AI_REQUEST_INVALID',
} as const;

/** The languages the translate route can be asked for. */
export const AI_TARGET_LANGUAGES: Array<{ code: string; label: string }> = [
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ru', label: 'Russian' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ar', label: 'Arabic' },
];

export class AIService {
  /**
   * Summarise a conversation.
   *
   * The route needs the caller to be a **member** of the chat; a non-member
   * is refused with a `403`. The summary is built from the messages the
   * server can read — in an encrypted chat that is none of them, and the
   * answer says so.
   */
  static async summarizeChat(chatId: string): Promise<AISummary> {
    const response = await api.call<Partial<AISummary>>('POST', '/ai/summarize', {
      chatId,
    });

    if (
      !response ||
      typeof response.summary !== 'string' ||
      !Array.isArray(response.keyPoints) ||
      !Array.isArray(response.actionItems)
    ) {
      throw new ApiError(
        'The server did not return a summary',
        undefined,
        AI_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return {
      summary: response.summary,
      keyPoints: response.keyPoints,
      actionItems: response.actionItems,
      sentiment: response.sentiment ?? 'neutral',
    };
  }

  /**
   * The quick replies the server suggests for this conversation, and the
   * reason the list is what it is.
   *
   * The route answers `{ replies: string[], reason }`. The **reason** is what
   * lets the bar explain an empty list truthfully: an empty list has more
   * than one cause (the server cannot read the messages; the newest message
   * is the account's own; nobody has said anything yet), and only the server
   * knows which of them it is. The phone used to guess from the chat's own
   * encryption flag and told the user that the server could not read a
   * conversation it reads perfectly well.
   *
   * A **legacy** answer — a bare array, as the route used to answer — is
   * still read, but it carries no reason, so the phone claims nothing about
   * why the list is empty.
   */
  static async getSmartReplies(chatId: string): Promise<SmartRepliesAnswer> {
    const response = await api.call<unknown>(
      'GET',
      `/ai/smart-replies/${chatId}`,
    );

    if (Array.isArray(response)) {
      // The shape the route answered before it said why. The suggestions are
      // still usable; the reason is not known, so nothing is claimed.
      return {
        replies: response.filter((reply): reply is string => typeof reply === 'string'),
        reason: 'unknown',
      };
    }

    const body = response as { replies?: unknown; reason?: unknown } | null;
    const replies = body?.replies;
    const reason = body?.reason;

    if (!Array.isArray(replies) || !replies.every((reply: unknown) => typeof reply === 'string')) {
      throw new ApiError(
        'The server did not return smart replies',
        undefined,
        AI_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return {
      replies: replies as string[],
      reason: typeof reason === 'string' ? (reason as SmartReplyReason) : 'unknown',
    };
  }

  /**
   * Ask the server to translate a text.
   *
   * The server's translator **labels** the language — it prefixes the text
   * with a flag and the language code instead of translating it. The answer
   * is handed back unchanged; the UI is what has to say so.
   */
  static async translateMessage(
    text: string,
    targetLang: string,
  ): Promise<AITranslation> {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new ApiError(
        'There is no text to translate',
        undefined,
        AI_ERROR_CODES.REQUEST_INVALID,
      );
    }
    if (!targetLang) {
      throw new ApiError(
        'No target language was chosen',
        undefined,
        AI_ERROR_CODES.REQUEST_INVALID,
      );
    }

    const response = await api.call<Partial<AITranslation>>('POST', '/ai/translate', {
      text: trimmed,
      targetLang,
    });

    if (!response || typeof response.translated !== 'string') {
      throw new ApiError(
        'The server did not return a translation',
        undefined,
        AI_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return {
      original: response.original ?? trimmed,
      translated: response.translated,
      targetLang: response.targetLang ?? targetLang,
    };
  }

  /**
   * Search the user's messages by meaning rather than by word.
   *
   * Without a `chatId` the server searches the account's messages with the
   * keyword search and ranks them; with one it reads that conversation. The
   * server skips every row that carries a ciphertext payload, so an
   * encrypted conversation contributes nothing — the search screen states
   * that next to the results.
   */
  static async semanticSearch(
    query: string,
    chatId?: string,
  ): Promise<AISemanticResult[]> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new ApiError(
        'Enter something to search for',
        undefined,
        AI_ERROR_CODES.REQUEST_INVALID,
      );
    }

    const body: { query: string; chatId?: string } = { query: trimmed };
    if (chatId) body.chatId = chatId;

    const response = await api.call<{ results?: AISemanticResult[] }>(
      'POST',
      '/ai/semantic-search',
      body,
    );

    if (!response || !Array.isArray(response.results)) {
      throw new ApiError(
        'The server did not return search results',
        undefined,
        AI_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return response.results;
  }

  /**
   * Run the server's classifier over a text.
   *
   * This is a **classifier**, not an action: the answer says what the server
   * would think of the text, and nothing is deleted, warned about or logged.
   */
  static async moderateContent(
    text: string,
    sensitivity: AISensitivity = 'MEDIUM',
  ): Promise<AIModerationResult> {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new ApiError(
        'There is no text to check',
        undefined,
        AI_ERROR_CODES.REQUEST_INVALID,
      );
    }

    const response = await api.call<Partial<AIModerationResult>>('POST', '/ai/moderate', {
      text: trimmed,
      sensitivity,
    });

    if (!response || typeof response.flagged !== 'boolean') {
      throw new ApiError(
        'The server did not return a moderation result',
        undefined,
        AI_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return {
      flagged: response.flagged,
      reason: response.reason,
      action: response.action ?? 'ALLOW',
      category: response.category,
    };
  }

  /**
   * The topics the server derived from a group's readable messages.
   *
   * The route needs the caller to be a member. The topics come from the text
   * the server can actually read, so an encrypted group answers with an
   * empty list — never with a fixed set of hashtags that would claim the
   * group talks about something it does not.
   */
  static async suggestGroupTopics(
    chatId: string,
    chatTitle?: string,
  ): Promise<AITopicSuggestions> {
    const body: { chatId: string; chatTitle?: string } = { chatId };
    if (chatTitle) body.chatTitle = chatTitle;

    const response = await api.call<Partial<AITopicSuggestions>>(
      'POST',
      '/ai/suggest-topics',
      body,
    );

    if (!response || !Array.isArray(response.suggestedTopics)) {
      throw new ApiError(
        'The server did not return topic suggestions',
        undefined,
        AI_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return {
      suggestedTopics: response.suggestedTopics,
      suggestedRename: response.suggestedRename,
      activitySummary: response.activitySummary ?? '',
    };
  }
}

export default AIService;
