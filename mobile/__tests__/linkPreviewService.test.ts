import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api, { ApiError, NETWORK_ERROR_CODE } from '../src/services/api';
import {
  LINK_PREVIEW_ERROR_CODES,
  LINK_PREVIEW_NO_PREVIEW_MESSAGE,
  LinkPreviewService,
  hostnameOf,
  isNoPreviewError,
} from '../src/services/linkPreview.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const LINK = 'https://example.com/article';

/**
 * The link preview service talks to the backend through `ApiService.call`, so
 * the request building, the error mapping (`ApiError` with the server's
 * status and message) and the response parsing are all exercised for real
 * against a fake server.
 *
 * The checks pin down the contract the backend actually has — the route, the
 * request body and the two failures it can answer with — so the mobile
 * client cannot quietly drift away from it.
 */
describe('mobile link preview service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('asks the server for the preview with the contract the backend expects', async () => {
    server.reply('POST', '/links/preview', 200, {
      preview: {
        url: LINK,
        title: 'An article',
        description: 'What the article says',
        imageUrl: 'https://example.com/cover.png',
        siteName: 'Example',
        faviconUrl: 'https://example.com/favicon.ico',
        type: 'article',
      },
    });

    const preview = await LinkPreviewService.preview(LINK);

    const requests = server.requestsFor('POST', '/links/preview');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ url: LINK });
    // The request carries the access token, so it goes through the API client.
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');

    expect(preview).toEqual({
      url: LINK,
      title: 'An article',
      description: 'What the article says',
      imageUrl: 'https://example.com/cover.png',
      siteName: 'Example',
      faviconUrl: 'https://example.com/favicon.ico',
      type: 'article',
    });
  });

  it('keeps only the fields the server sent', async () => {
    server.reply('POST', '/links/preview', 200, {
      preview: { url: LINK, description: 'Only a description' },
    });

    const preview = await LinkPreviewService.preview(LINK);

    // No title is invented for a page that did not have one.
    expect(preview?.title).toBeUndefined();
    expect(preview?.description).toBe('Only a description');
    expect(Object.keys(preview ?? {})).toEqual(['url', 'description']);
  });

  it('refuses a link that is not http(s) before the request', async () => {
    let caught: unknown = null;
    try {
      await LinkPreviewService.preview('ftp://files.example.com/file.zip');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe(LINK_PREVIEW_ERROR_CODES.invalidUrl);
    // Nothing was asked: the server would have refused it as well.
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a malformed link before the request', async () => {
    await expect(LinkPreviewService.preview('not a link')).rejects.toThrow(
      /http and https/i,
    );
    expect(server.requests).toHaveLength(0);
  });

  it('refuses an empty link before the request', async () => {
    await expect(LinkPreviewService.preview('   ')).rejects.toThrow(/no link/i);
    expect(server.requests).toHaveLength(0);
  });

  it('reports a 404 as "no preview available" instead of a failure', async () => {
    server.reply('POST', '/links/preview', 404, {
      error: 'Unable to fetch preview for the provided URL',
      code: 'LINK_PREVIEW_001',
    });

    // The server may simply not be able to read the page — that is an
    // ordinary outcome, not a throw.
    await expect(LinkPreviewService.preview(LINK)).resolves.toBeNull();
    expect(server.requestsFor('POST', '/links/preview')).toHaveLength(1);
    expect(LINK_PREVIEW_NO_PREVIEW_MESSAGE).toMatch(/no preview/i);
  });

  it('reads a 2xx without a preview as "no preview" as well', async () => {
    server.reply('POST', '/links/preview', 200, {});

    await expect(LinkPreviewService.preview(LINK)).resolves.toBeNull();
  });

  it('surfaces a server failure with the server\'s own message', async () => {
    server.reply('POST', '/links/preview', 500, {
      error: 'Failed to generate link preview',
    });

    let caught: unknown = null;
    try {
      await LinkPreviewService.preview(LINK);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(500);
    expect((caught as ApiError).message).toBe('Failed to generate link preview');
  });

  it('surfaces an unreachable server as a failure', async () => {
    server.fail('POST', '/links/preview', 'fetch failed');

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status.
    await expect(LinkPreviewService.preview(LINK)).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });

  it('turns a 400 from the server into the client\'s own refusal', async () => {
    server.reply('POST', '/links/preview', 400, {
      error: 'URL is required',
      code: 'VALIDATION_001',
    });

    let caught: unknown = null;
    try {
      await LinkPreviewService.preview(LINK);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe(LINK_PREVIEW_ERROR_CODES.invalidUrl);
  });
});

/**
 * The link extraction is the part of the feature that runs on every message,
 * so it has to get the edges right: the punctuation of the sentence around a
 * link is not part of the link, and a link that appears twice is one link.
 */
describe('mobile link preview extraction', () => {
  it('pulls a link out of a sentence and leaves the punctuation behind', () => {
    expect(LinkPreviewService.extractUrls('Look at https://example.com/page.')).toEqual([
      'https://example.com/page',
    ]);
    expect(LinkPreviewService.extractUrls('(https://example.com/page)')).toEqual([
      'https://example.com/page',
    ]);
    expect(
      LinkPreviewService.extractUrls('Read https://example.com/page, then go!'),
    ).toEqual(['https://example.com/page']);
  });

  it('keeps the query of a link and the link inside quotes', () => {
    expect(LinkPreviewService.extractUrls('https://example.com/search?q=cats')).toEqual([
      'https://example.com/search?q=cats',
    ]);
    expect(LinkPreviewService.extractUrls('"https://example.com/page"')).toEqual([
      'https://example.com/page',
    ]);
  });

  it('keeps a parenthesis that is balanced inside the link', () => {
    expect(
      LinkPreviewService.extractUrls('https://en.wikipedia.org/wiki/Foo_(bar)'),
    ).toEqual(['https://en.wikipedia.org/wiki/Foo_(bar)']);
  });

  it('removes a duplicate and keeps the order the links appear in', () => {
    expect(
      LinkPreviewService.extractUrls(
        'https://b.example.com/ https://a.example.com/ https://b.example.com/',
      ),
    ).toEqual(['https://b.example.com/', 'https://a.example.com/']);
  });

  it('ignores a link that is not http(s)', () => {
    expect(
      LinkPreviewService.extractUrls('ftp://files.example.com/x mailto:a@example.com'),
    ).toEqual([]);
  });

  it('finds no links in a body without any', () => {
    expect(LinkPreviewService.extractUrls('no links here at all')).toEqual([]);
    expect(LinkPreviewService.extractUrls('')).toEqual([]);
  });

  it('answers the same way for a link that cannot be previewed', () => {
    expect(LinkPreviewService.isPreviewable('https://example.com')).toBe(true);
    expect(LinkPreviewService.isPreviewable('http://example.com')).toBe(true);
    expect(LinkPreviewService.isPreviewable('ftp://example.com')).toBe(false);
    expect(LinkPreviewService.isPreviewable('javascript:alert(1)')).toBe(false);
    expect(LinkPreviewService.isPreviewable('mailto:a@example.com')).toBe(false);
    expect(LinkPreviewService.isPreviewable('')).toBe(false);
    expect(LinkPreviewService.isPreviewable('not a link')).toBe(false);
  });
});

/**
 * The helpers the card uses to name the site of a link and to recognise the
 * "there is no preview" answer.
 */
describe('mobile link preview helpers', () => {
  it('names the host of a link', () => {
    expect(hostnameOf('https://example.com/article')).toBe('example.com');
    expect(hostnameOf('https://user@example.com:8443/article')).toBe('example.com');
  });

  it('has no host for a string that is not a link', () => {
    expect(hostnameOf('not a link')).toBe('');
    expect(hostnameOf('')).toBe('');
  });

  it('recognises the "no preview" answer', () => {
    expect(isNoPreviewError(new ApiError('nope', 404))).toBe(true);
    expect(
      isNoPreviewError(
        new ApiError('nope', undefined, LINK_PREVIEW_ERROR_CODES.notFound),
      ),
    ).toBe(true);
    expect(isNoPreviewError(new ApiError('boom', 500))).toBe(false);
    expect(isNoPreviewError(new Error('boom'))).toBe(false);
  });
});
