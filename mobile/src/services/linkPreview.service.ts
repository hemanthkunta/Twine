import api, { ApiError } from './api';

/**
 * The metadata the backend's `POST /links/preview` returns.
 *
 * The shape is the backend's own `LinkPreviewData` (see
 * `backend/src/services/LinkPreviewService.ts`): every field except the URL
 * is optional, because a page may carry a title, a description, an image, a
 * site name, a favicon or none of them. The client never fills a gap the
 * server left — an invented title is a claim the page did not make.
 */
export interface LinkPreview {
  /** The URL the metadata belongs to. */
  url: string;
  title?: string;
  description?: string;
  imageUrl?: string;
  siteName?: string;
  faviconUrl?: string;
  type?: string;
}

/**
 * The machine-readable codes this service raises.
 *
 * They exist so the UI can tell the refusals apart:
 *
 *  - `invalidUrl` — the phone refused to ask. The link is not an `http(s)`
 *    URL, so the server could not have previewed it either.
 *  - `notFound` — the server looked at the link and had nothing for it.
 */
export const LINK_PREVIEW_ERROR_CODES = {
  invalidUrl: 'LINK_PREVIEW_INVALID_URL',
  notFound: 'LINK_PREVIEW_NOT_FOUND',
} as const;

/**
 * What the user is told when a link has no preview.
 *
 * A `404` from `POST /links/preview` is an *ordinary* answer, not a
 * failure: the server simply could not read the page (it is behind a login,
 * it is not HTML, the host is unreachable, the page has no metadata). The
 * wording says exactly that, so a missing preview does not look like a
 * broken client.
 */
export const LINK_PREVIEW_NO_PREVIEW_MESSAGE = 'No preview available for this link';

/** The schemes the backend is willing to fetch. */
const PREVIEWABLE_SCHEME = /^https?:\/\/([^\s/?#]+)/i;

/** The punctuation that follows a link in a sentence instead of belonging to it. */
const TRAILING_PUNCTUATION = new Set(['.', ',', '!', '?', ';', ':', "'", '"']);

/** Whitespace, tested once per character rather than rebuilt per call. */
const WHITESPACE = /\s/;

/** A word character — used to make sure a scheme really starts a word. */
const WORD_CHARACTER = /[A-Za-z0-9]/;

/**
 * Link previews — the mobile client's side of the backend's one preview route.
 *
 * The service goes through `ApiService.call`, so the request carries the
 * access token, is renewed once when the server answers `419`, and every
 * failure arrives as an `ApiError` with the server's status and message.
 *
 * The **server** fetches the link: the phone never opens the URL itself. It
 * would mean fetching a page from the device (a slow, leaky operation) and
 * parsing HTML the server is already able to parse.
 *
 * What the service refuses *before* the request:
 *
 *  - A link that is not `http:`/`https:`. The backend refuses it as well
 *    (it only fetches those two schemes), so the phone does not ask.
 */
export class LinkPreviewService {
  /**
   * The preview for a URL, or `null` when the server had none.
   *
   * A `404` — "Unable to fetch preview for the provided URL" — is an
   * ordinary outcome and is reported as `null` rather than as a failure: the
   * server may simply not be able to read the page, and the message list
   * must not treat that as an error. Every other failure (the server being
   * down, the network being gone, a `500`) is thrown with the server's own
   * message.
   */
  static async preview(url: string): Promise<LinkPreview | null> {
    const target = normalizeUrl(url);

    try {
      const response = await api.call<{ preview?: LinkPreview }>(
        'POST',
        '/links/preview',
        { url: target },
      );

      const data = response?.preview;
      if (!data || typeof data.url !== 'string' || !data.url) {
        // A 2xx without a preview is not a preview. Inventing one would put
        // a title on a page that never had one.
        return null;
      }
      return sanitizePreview(data);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 404) {
          // The server looked at the link and could not build a preview for
          // it. That is an ordinary outcome, not a crash.
          return null;
        }
        if (err.status === 400) {
          // The server says the URL is unusable. The phone refuses such a
          // link before the request anyway, so this is the same refusal
          // under a different name.
          throw new ApiError(
            'This link cannot be previewed',
            err.status,
            LINK_PREVIEW_ERROR_CODES.invalidUrl,
          );
        }
      }
      throw err;
    }
  }

  /**
   * Pull the links out of a message body.
   *
   * This is a scanner and not a regular expression on purpose. A regex can
   * find `https?://\S+`, but it cannot tell a sentence's full stop from a
   * dot that belongs to the URL, and it cannot count the parentheses of
   * `https://en.wikipedia.org/wiki/Foo_(bar)` — a *balanced* closing
   * parenthesis belongs to the URL, an unbalanced one is the punctuation
   * after it. Both rules need the balance of the candidate, so the candidate
   * is scanned once and trimmed by hand.
   *
   * The links come back in the order they appear, without duplicates.
   */
  static extractUrls(text: string): string[] {
    if (typeof text !== 'string' || text.length === 0) return [];

    const lower = text.toLowerCase();
    const urls: string[] = [];
    const seen = new Set<string>();
    let cursor = 0;

    while (cursor < text.length) {
      const start = findSchemeStart(text, lower, cursor);
      if (start < 0) break;

      const end = readUrlEnd(text, start);
      const candidate = trimTrailingPunctuation(text.slice(start, end));

      if (candidate && LinkPreviewService.isPreviewable(candidate) && !seen.has(candidate)) {
        seen.add(candidate);
        urls.push(candidate);
      }

      // Continue after the candidate, so the next link is found in the rest
      // of the message.
      cursor = Math.max(end, start + 1);
    }

    return urls;
  }

  /**
   * Can this link be previewed at all?
   *
   * Only `http:` and `https:` — the two schemes the backend fetches. Every
   * other scheme (`ftp:`, `mailto:`, `javascript:` …) is refused before a
   * request is made.
   */
  static isPreviewable(url: string): boolean {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed) return false;

    const match = PREVIEWABLE_SCHEME.exec(trimmed);
    if (!match) return false;

    // The authority may carry a user info (`user:pass@host`); the host is
    // what has to be there.
    const authority = match[1];
    const host = authority.slice(authority.lastIndexOf('@') + 1);
    return host.length > 0 && !host.startsWith(':');
  }
}

/**
 * Did the server say there is no preview for this link?
 *
 * The service answers that outcome with `null`, but a caller that catches an
 * error (a different service, a future route) recognises it by the status or
 * by the code.
 */
export function isNoPreviewError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === LINK_PREVIEW_ERROR_CODES.notFound)
  );
}

/**
 * The host of a URL, or an empty string when it has none.
 *
 * `new URL` is used, but never unguarded: it throws on a string that is not
 * a URL, and React Native's own URL polyfill does the opposite — it never
 * throws and answers with an empty hostname. Both are handled by the manual
 * parse that follows.
 */
export function hostnameOf(url: string): string {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname) return parsed.hostname;
  } catch {
    // Not a URL as far as the platform is concerned — the manual parse below
    // has the last word.
  }

  const match = /^https?:\/\/(?:[^@/]*@)?([^:/?#]+)/i.exec(trimmed);
  return match ? match[1] : '';
}

/**
 * The URL to ask the server about, or a refusal that names the problem.
 */
function normalizeUrl(url: string): string {
  if (typeof url !== 'string' || !url.trim()) {
    throw new ApiError(
      'There is no link to preview',
      undefined,
      LINK_PREVIEW_ERROR_CODES.invalidUrl,
    );
  }

  const trimmed = url.trim();
  if (!LinkPreviewService.isPreviewable(trimmed)) {
    throw new ApiError(
      'Only http and https links can be previewed',
      undefined,
      LINK_PREVIEW_ERROR_CODES.invalidUrl,
    );
  }
  return trimmed;
}

/**
 * Keep the fields the server sent and drop the ones it did not.
 *
 * A field that is missing, empty or not a string is not shown: the card
 * renders what the page said, not what the client would like it to have
 * said.
 */
function sanitizePreview(data: LinkPreview): LinkPreview {
  const result: LinkPreview = { url: data.url };

  const copy = (
    key: 'title' | 'description' | 'imageUrl' | 'siteName' | 'faviconUrl' | 'type',
  ) => {
    const value = data[key];
    if (typeof value === 'string' && value.trim() !== '') result[key] = value;
  };

  copy('title');
  copy('description');
  copy('imageUrl');
  copy('siteName');
  copy('faviconUrl');
  copy('type');

  return result;
}

/**
 * The next place a link scheme starts, or -1.
 *
 * The scheme has to start a word: `xhttp://example.com` is not a link.
 */
function findSchemeStart(text: string, lower: string, from: number): number {
  const http = lower.indexOf('http://', from);
  const https = lower.indexOf('https://', from);

  let start = -1;
  if (http >= 0) start = http;
  if (https >= 0 && (start < 0 || https < start)) start = https;
  if (start < 0) return -1;

  if (start > 0 && WORD_CHARACTER.test(text[start - 1])) {
    return findSchemeStart(text, lower, start + 1);
  }
  return start;
}

/**
 * The end of the raw candidate that starts at `start`.
 *
 * A link ends at whitespace or at a character that cannot be part of it
 * (`<`, `>`). Everything else — the punctuation that ends a sentence — is
 * trimmed afterwards, because whether it belongs to the URL depends on the
 * URL itself.
 */
function readUrlEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length) {
    const char = text[end];
    if (WHITESPACE.test(char) || char === '<' || char === '>') break;
    end++;
  }
  return end;
}

/**
 * Take the punctuation that ends a sentence off the end of a candidate.
 *
 * A closing bracket is only punctuation when it is *not* balanced inside the
 * URL: the parenthesis of `https://en.wikipedia.org/wiki/Foo_(bar)` belongs
 * to the link, the one of `(https://example.com/page)` does not.
 */
function trimTrailingPunctuation(candidate: string): string {
  let result = candidate;

  for (;;) {
    const before = result;

    while (result.length > 0 && TRAILING_PUNCTUATION.has(result[result.length - 1])) {
      result = result.slice(0, -1);
    }
    while (
      result.length > 0 &&
      result[result.length - 1] === ')' &&
      isUnbalanced(result, '(', ')')
    ) {
      result = result.slice(0, -1);
    }
    while (
      result.length > 0 &&
      result[result.length - 1] === ']' &&
      isUnbalanced(result, '[', ']')
    ) {
      result = result.slice(0, -1);
    }

    if (result === before) return result;
  }
}

/**
 * Does the candidate close more brackets than it opens?
 *
 * A negative balance means the last bracket has no partner inside the URL —
 * so it belongs to the sentence around the link.
 */
function isUnbalanced(candidate: string, open: string, close: string): boolean {
  let balance = 0;
  for (const char of candidate) {
    if (char === open) balance++;
    else if (char === close) balance--;
  }
  return balance < 0;
}

export default LinkPreviewService;
