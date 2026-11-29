import api, { ApiError } from './api';
import type { Message, MessageType } from '../types';

/**
 * The most matches the backend returns for one search.
 *
 * `MessageService.searchMessages` ends its query with
 * `ORDER BY m.created_at DESC LIMIT 30`, and the route answers `{ messages }`
 * without a total. The size of a result set is therefore the server's
 * decision: there is no `limit`/`offset` to send, no second page to fetch and
 * no total to ask for — so the client must never claim to know how many
 * matches exist in total.
 */
export const SEARCH_MAX_RESULTS = 30;

/**
 * The filters `GET /messages/search` accepts.
 *
 * The route reads them from the query string: `q` (the query), `chatId`,
 * `senderId`, `messageType` (the server also accepts `type` as an alias),
 * `startDate` and `endDate`.
 */
export interface SearchMessagesParams {
  /** The text to look for. The server matches its words, OR-ed. */
  query: string;
  /** Limit the search to one chat. */
  chatId?: string;
  /** Only messages sent by this user. */
  senderId?: string;
  /** Only messages of this type. */
  messageType?: MessageType;
  /** Only messages created at or after this timestamp. */
  startDate?: string;
  /** Only messages created at or before this timestamp. */
  endDate?: string;
}

/** What one search returned. */
export interface SearchMessagesResult {
  /** The query the server was asked for. */
  query: string;
  /** The matches, newest first — at most `SEARCH_MAX_RESULTS` of them. */
  messages: Message[];
}

/**
 * Message search for the mobile client.
 *
 * The service goes through `ApiService.call`, so the request carries the
 * access token, is renewed once when the server answers `419`, and every
 * failure arrives as an `ApiError` with the server's status and its
 * machine-readable code.
 *
 * Two things it deliberately does *not* do:
 *
 * - It never turns a failure into an empty result. A search that failed
 *   throws; a search that found nothing answers with an empty list. The two
 *   are told apart by the caller, and only the second one means "nothing
 *   matched".
 * - It never pretends the encrypted messages were searched. The backend
 *   excludes every row that carries a ciphertext payload, so an E2EE
 *   conversation contributes nothing to the result — the caller has to say so
 *   in the UI.
 */
export class SearchService {
  /**
   * Search the user's messages.
   *
   * The backend's search is plaintext-only by design
   * (`MessageService.searchMessages` skips every row with a
   * `ciphertext_payload`), so encrypted conversations are not searched.
   */
  static async searchMessages(
    params: SearchMessagesParams,
  ): Promise<SearchMessagesResult> {
    const query = params.query.trim();

    if (!query) {
      // The backend reads an empty `q` as "no filter at all" and answers with
      // the newest messages of every chat the user is in. Those are not
      // matches, so the call is refused here rather than dressed up as a
      // result.
      throw new ApiError(
        'Enter something to search for',
        undefined,
        'SEARCH_QUERY_REQUIRED',
      );
    }

    const search = [`q=${encodeURIComponent(query)}`];
    if (params.chatId) search.push(`chatId=${encodeURIComponent(params.chatId)}`);
    if (params.senderId) {
      search.push(`senderId=${encodeURIComponent(params.senderId)}`);
    }
    if (params.messageType) {
      search.push(`messageType=${encodeURIComponent(params.messageType)}`);
    }
    if (params.startDate) {
      search.push(`startDate=${encodeURIComponent(params.startDate)}`);
    }
    if (params.endDate) {
      search.push(`endDate=${encodeURIComponent(params.endDate)}`);
    }

    const response = await api.call<{ messages?: Message[] }>(
      'GET',
      `/messages/search?${search.join('&')}`,
    );

    const messages = response?.messages;
    if (!Array.isArray(messages)) {
      // A 2xx without a list of messages is not a search result. Handing it
      // to the caller would look like a search that found nothing.
      throw new ApiError(
        'The server did not return search results',
        undefined,
        'SEARCH_RESPONSE_INVALID',
      );
    }

    return { query, messages };
  }
}

export default SearchService;
