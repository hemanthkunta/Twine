import api, { ApiError } from './api';
import type { Message, Poll } from '../types';

/**
 * The request the backend's `POST /polls/create` accepts.
 *
 * The server enforces two rules: a chat, a question and at least two options
 * (`400` otherwise), and membership of the chat (`403`). It does *not* limit
 * how many options a poll may have.
 *
 * `isQuiz`, `correctOptionId` and `explanation` belong to the route as well,
 * but a client cannot name the correct option of a poll that does not exist
 * yet — the option ids are minted by the server. They are kept here so the
 * contract stays visible.
 */
export interface CreatePollParams {
  chatId: string;
  question: string;
  options: string[];
  isAnonymous?: boolean;
  isQuiz?: boolean;
  correctOptionId?: string;
  explanation?: string;
}

/**
 * The message the backend answers `POST /polls/create` with.
 *
 * The poll travels with the message (`message.poll`); the message itself is
 * an ordinary `POLL` message whose media metadata carries the poll id.
 */
export interface PollMessage extends Message {
  poll: Poll;
}

/**
 * Polls — the mobile client's side of the backend's two poll routes.
 *
 * The service is deliberately thin: it goes through `ApiService.call`, so the
 * request carries the access token, is renewed once when the server answers
 * `419`, and every failure arrives as an `ApiError` with the server's status.
 *
 * A failure is never dressed up as an empty poll. `votePoll` either returns
 * the poll the server computed (with the real tallies) or throws — a poll
 * nobody voted on is a poll whose `total_votes` is `0`, and that is a
 * perfectly ordinary answer.
 */
export class PollService {
  /**
   * Create a poll in a chat.
   *
   * The server answers with the `POLL` message it created; the poll itself
   * rides along in `message.poll`.
   */
  static async createPoll(params: CreatePollParams): Promise<PollMessage> {
    const body: Record<string, unknown> = {
      chatId: params.chatId,
      question: params.question,
      options: params.options,
    };
    // The optional fields are only sent when the caller set them: the route
    // treats a missing field and an explicit `false` differently for a quiz
    // (`isQuiz` is what makes `correctOptionId` meaningful).
    if (params.isAnonymous !== undefined) body.isAnonymous = params.isAnonymous;
    if (params.isQuiz !== undefined) body.isQuiz = params.isQuiz;
    if (params.correctOptionId !== undefined) body.correctOptionId = params.correctOptionId;
    if (params.explanation !== undefined) body.explanation = params.explanation;

    const response = await api.call<{ message?: PollMessage }>(
      'POST',
      '/polls/create',
      body,
    );

    const message = response?.message;
    if (!message?.poll) {
      // A 2xx without a poll is not a poll. Handing it to the caller would
      // look like a poll that nobody can vote on.
      throw new ApiError(
        'The server did not return the created poll',
        undefined,
        'POLL_CREATE_INCOMPLETE',
      );
    }
    return message;
  }

  /**
   * Cast (or change) this user's vote.
   *
   * The server keeps one vote per user per poll, so voting again moves the
   * vote instead of adding a second one. The answer is the poll with the
   * recomputed tallies.
   */
  static async votePoll(pollId: string, optionId: string): Promise<Poll> {
    const response = await api.call<{ poll?: Poll }>('POST', '/polls/vote', {
      pollId,
      optionId,
    });

    const poll = response?.poll;
    if (!poll) {
      throw new ApiError(
        'The server did not return the updated poll',
        undefined,
        'POLL_VOTE_INCOMPLETE',
      );
    }
    return poll;
  }
}

/**
 * Did the server refuse the vote because the poll cannot be voted on any more?
 *
 * The backend has no route that closes a poll — a closed poll is one the
 * database says is closed — and `POST /polls/vote` then answers
 * `404 Poll not found or closed`, the very same answer it gives for a poll it
 * does not know at all. Both mean the same thing to the client: this poll
 * cannot be voted on any more, so the vote must not be offered again.
 */
export function isPollClosedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export default PollService;
