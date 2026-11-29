import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import LinkPreviewCard from '../src/components/LinkPreviewCard';
import api from '../src/services/api';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const LINK = 'https://example.com/article';

/**
 * The link preview card is the mobile user's first look at a page somebody
 * linked to, so the checks below pin down what it may and may not say:
 *
 *  - it shows the title, the description and the site the **server** sent,
 *  - it invents nothing the server did not send,
 *  - a page the server cannot read is "no preview", not a crash,
 *  - and it is only tappable when the shell asks it to be.
 */
describe('mobile link preview card', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('renders the title, the description and the site the server sent', async () => {
    server.reply('POST', '/links/preview', 200, {
      preview: {
        url: LINK,
        title: 'An article',
        description: 'What the article says',
        siteName: 'Example',
      },
    });

    const screen = await render(<LinkPreviewCard url={LINK} />);

    await waitFor(() => {
      expect(screen.getByTestId('link-preview-title')).toBeTruthy();
    });
    expect(screen.getByTestId('link-preview-title')).toHaveTextContent(/An article/);
    expect(screen.getByTestId('link-preview-description')).toHaveTextContent(
      /What the article says/,
    );
    expect(screen.getByTestId('link-preview-site')).toHaveTextContent(/Example/);
    expect(screen.queryByTestId('link-preview-error')).toBeNull();
  });

  it('does not invent a title the server did not send', async () => {
    server.reply('POST', '/links/preview', 200, {
      preview: { url: LINK, description: 'What the article says' },
    });

    const screen = await render(<LinkPreviewCard url={LINK} />);

    await waitFor(() => {
      expect(screen.getByTestId('link-preview-description')).toBeTruthy();
    });
    expect(screen.queryByTestId('link-preview-title')).toBeNull();
    // The site falls back to the host of the link.
    expect(screen.getByTestId('link-preview-site')).toHaveTextContent(/example\.com/);
  });

  it('renders the image the server sent', async () => {
    server.reply('POST', '/links/preview', 200, {
      preview: { url: LINK, title: 'An article', imageUrl: 'https://example.com/cover.png' },
    });

    const screen = await render(<LinkPreviewCard url={LINK} />);

    await waitFor(() => {
      expect(screen.getByTestId('link-preview-image')).toBeTruthy();
    });
    expect(screen.getByTestId('link-preview-image').props.source).toEqual({
      uri: 'https://example.com/cover.png',
    });
  });

  it('shows that there is no preview when the server cannot produce one', async () => {
    server.reply('POST', '/links/preview', 404, {
      error: 'Unable to fetch preview for the provided URL',
      code: 'LINK_PREVIEW_001',
    });

    const screen = await render(<LinkPreviewCard url={LINK} />);

    await waitFor(() => {
      expect(screen.getByTestId('link-preview-error')).toBeTruthy();
    });
    expect(screen.getByTestId('link-preview-error')).toHaveTextContent(/no preview/i);
    // Nothing is made up for a page the server could not read.
    expect(screen.queryByTestId('link-preview-title')).toBeNull();
    expect(screen.queryByTestId('link-preview-description')).toBeNull();
  });

  it('shows the server\'s message when the request itself failed', async () => {
    server.reply('POST', '/links/preview', 500, {
      error: 'Failed to generate link preview',
    });

    const screen = await render(<LinkPreviewCard url={LINK} />);

    await waitFor(() => {
      expect(screen.getByTestId('link-preview-error')).toBeTruthy();
    });
    expect(screen.getByTestId('link-preview-error')).toHaveTextContent(
      /Failed to generate link preview/,
    );
  });

  it('shows a loading state while the request is on its way', async () => {
    // The request is answered only when the test releases it, so the loading
    // state is a fact of the render and not a race.
    let release: (() => void) | null = null;
    server.on('POST', '/links/preview', async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { status: 200, body: { preview: { url: LINK, title: 'An article' } } };
    });

    const screen = await render(<LinkPreviewCard url={LINK} />);

    expect(screen.getByTestId('link-preview-loading')).toBeTruthy();
    expect(screen.queryByTestId('link-preview-title')).toBeNull();

    await act(async () => {
      release?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('link-preview-title')).toBeTruthy();
    });
    expect(screen.queryByTestId('link-preview-loading')).toBeNull();
  });

  it('does not ask the server when the caller already has the preview', async () => {
    const screen = await render(
      <LinkPreviewCard
        url={LINK}
        preview={{ url: LINK, title: 'An article', description: 'What the article says' }}
      />,
    );

    expect(screen.getByTestId('link-preview-title')).toHaveTextContent(/An article/);
    expect(screen.getByTestId('link-preview-description')).toHaveTextContent(
      /What the article says/,
    );
    expect(server.requests).toHaveLength(0);
  });

  it('is not pressable unless the shell asks it to open the link', async () => {
    const screen = await render(
      <LinkPreviewCard url={LINK} preview={{ url: LINK, title: 'An article' }} />,
    );

    expect(screen.getByTestId('link-preview').props.onPress).toBeUndefined();
  });

  it('opens the link when the shell gives it a handler', async () => {
    const onOpen = jest.fn();
    const screen = await render(
      <LinkPreviewCard
        url={LINK}
        preview={{ url: LINK, title: 'An article' }}
        onOpen={onOpen}
      />,
    );

    await fireEvent.press(screen.getByTestId('link-preview'));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(LINK);
  });
});
