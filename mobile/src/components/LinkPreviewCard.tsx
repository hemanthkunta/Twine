import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  LINK_PREVIEW_NO_PREVIEW_MESSAGE,
  LinkPreview,
  LinkPreviewService,
  hostnameOf,
  isNoPreviewError,
} from '../services/linkPreview.service';

interface Props {
  /** The link the card is about. */
  url: string;
  /**
   * A preview the caller already has.
   *
   * `undefined` — the card asks the server for it itself. `null` — the
   * caller already knows that there is no preview, so the card shows that
   * without asking again.
   */
  preview?: LinkPreview | null;
  /**
   * Told when the user taps the card.
   *
   * The card is **not** pressable without it: opening a browser is not
   * something this client can promise (Expo Go has no guaranteed `Linking`),
   * so the decision belongs to the shell that wires the card into a chat.
   */
  onOpen?: (url: string) => void;
}

/** What the card is showing right now. */
type CardStatus = 'loading' | 'ready' | 'error';

/**
 * LinkPreviewCard — the card under a message that carries a link.
 *
 * The card shows what the **server** found on the page. It never invents a
 * title, a description or an image: a page without metadata is shown
 * without them, and the site name falls back to the host of the link.
 *
 * The states the user has to be able to tell apart:
 *
 *  - *loading* — the server is reading the page.
 *  - *ready* — the metadata the server sent.
 *  - *no preview* — the server could not read the page. That is an ordinary
 *    answer (the page may be behind a login, or not be HTML at all), so the
 *    card says so instead of showing an error.
 *  - *failed* — the request itself failed; the server's own message is
 *    shown.
 */
export default function LinkPreviewCard({ url, preview, onOpen }: Props) {
  const [status, setStatus] = useState<CardStatus>(() =>
    preview === undefined ? 'loading' : preview ? 'ready' : 'error',
  );
  const [data, setData] = useState<LinkPreview | null>(() => preview ?? null);
  const [errorMessage, setErrorMessage] = useState<string | null>(() =>
    preview === null ? LINK_PREVIEW_NO_PREVIEW_MESSAGE : null,
  );

  useEffect(() => {
    // The caller already has the answer (or knows there is none): there is
    // nothing left to ask the server for.
    if (preview !== undefined) {
      setStatus(preview ? 'ready' : 'error');
      setData(preview ?? null);
      setErrorMessage(preview ? null : LINK_PREVIEW_NO_PREVIEW_MESSAGE);
      return;
    }

    // A card that is replaced while its request is on its way must not write
    // the old answer over the new one.
    let cancelled = false;

    setStatus('loading');
    setData(null);
    setErrorMessage(null);

    LinkPreviewService.preview(url)
      .then((result) => {
        if (cancelled) return;
        if (result) {
          setData(result);
          setStatus('ready');
        } else {
          // The server looked at the link and had nothing for it.
          setStatus('error');
          setErrorMessage(LINK_PREVIEW_NO_PREVIEW_MESSAGE);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setStatus('error');
        setErrorMessage(
          isNoPreviewError(err)
            ? LINK_PREVIEW_NO_PREVIEW_MESSAGE
            : err instanceof Error && err.message
              ? err.message
              : 'Could not load the preview',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [url, preview]);

  // The site the link belongs to: what the server said, or the host of the
  // link itself.
  const site = data?.siteName?.trim() || hostnameOf(data?.url || url);

  const body = (
    <>
      {status === 'loading' ? (
        <View style={styles.loading} testID="link-preview-loading">
          <ActivityIndicator size="small" color="#4FC3F7" />
          <Text style={styles.loadingText}>Loading preview…</Text>
        </View>
      ) : null}

      {status === 'error' && errorMessage ? (
        <Text style={styles.error} testID="link-preview-error">
          {errorMessage}
        </Text>
      ) : null}

      {status === 'ready' && data ? (
        <>
          {data.faviconUrl ? (
            <Image
              source={{ uri: data.faviconUrl }}
              style={styles.favicon}
              testID="link-preview-favicon"
            />
          ) : null}

          {data.imageUrl ? (
            <Image
              source={{ uri: data.imageUrl }}
              style={styles.image}
              resizeMode="cover"
              testID="link-preview-image"
            />
          ) : null}

          {site ? (
            <Text style={styles.site} testID="link-preview-site">
              {site}
            </Text>
          ) : null}

          {data.title ? (
            <Text style={styles.title} testID="link-preview-title">
              {data.title}
            </Text>
          ) : null}

          {data.description ? (
            <Text style={styles.description} testID="link-preview-description">
              {data.description}
            </Text>
          ) : null}
        </>
      ) : null}
    </>
  );

  if (onOpen) {
    return (
      <TouchableOpacity
        testID="link-preview"
        style={styles.card}
        onPress={() => onOpen(url)}
        activeOpacity={0.85}
        accessibilityRole="link"
        accessibilityLabel={data?.title || site || url}
      >
        {body}
      </TouchableOpacity>
    );
  }

  return (
    <View testID="link-preview" style={styles.card}>
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    backgroundColor: '#15232E',
    padding: 10,
    gap: 4,
    overflow: 'hidden',
  },
  loading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  loadingText: {
    color: '#7E93A0',
    fontSize: 12,
  },
  error: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
  },
  favicon: {
    width: 16,
    height: 16,
    borderRadius: 3,
  },
  image: {
    width: '100%',
    height: 140,
    borderRadius: 8,
    marginBottom: 4,
    backgroundColor: '#1E2C3A',
  },
  site: {
    color: '#7E93A0',
    fontSize: 11,
    fontWeight: '600',
  },
  title: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 19,
  },
  description: {
    color: '#C4CED6',
    fontSize: 12,
    lineHeight: 17,
  },
});
