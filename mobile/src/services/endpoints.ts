/**
 * Where the backend lives.
 *
 * The API URL and the WebSocket URL used to be two independent settings
 * with their own fallbacks, so a phone could be pointed at one host for the
 * REST calls and another for the socket — and the mismatch is silent: the
 * API keeps working while the socket never connects. On a real device
 * `localhost` is the phone itself, which makes that mistake easy to miss.
 *
 * The socket URL is therefore *derived* from the API URL, unless it is set
 * explicitly: an explicit setting is a deliberate choice and always wins.
 *
 * `EXPO_PUBLIC_*` variables are inlined by the Expo bundler, so they have to
 * be read as whole member expressions (`process.env.EXPO_PUBLIC_WS_URL`).
 * A computed lookup (`process.env[name]`) is not inlined and would be
 * `undefined` in a release build.
 */

export const DEFAULT_API_BASE_URL = 'http://localhost:4000/api';
export const DEFAULT_WS_URL = 'ws://localhost:4000/ws';

/**
 * The WebSocket URL of the backend that serves `apiBaseUrl`.
 *
 *   `http://host:4000/api` → `ws://host:4000/ws`
 *   `https://host/api`     → `wss://host/ws`
 *
 * The `/api` suffix is dropped (the socket lives at the root of the host)
 * and the scheme is translated: the socket follows the transport security
 * of the API it belongs to.
 */
export function deriveWsUrl(apiBaseUrl: string): string {
  const trimmed = apiBaseUrl.trim().replace(/\/+$/, '');
  const host = trimmed.replace(/\/api$/, '');

  let wsBase = host;
  if (host.startsWith('https://')) {
    wsBase = 'wss://' + host.slice('https://'.length);
  } else if (host.startsWith('http://')) {
    wsBase = 'ws://' + host.slice('http://'.length);
  }

  return `${wsBase}/ws`;
}

/**
 * The WebSocket URL the client connects to.
 *
 * `EXPO_PUBLIC_WS_URL` wins when it is set — it is the explicit setting.
 * Otherwise the URL is derived from `EXPO_PUBLIC_API_BASE_URL`, so both
 * point at the same backend.
 */
export function resolveWsUrl(): string {
  const explicit = process.env.EXPO_PUBLIC_WS_URL;
  if (explicit) return explicit;

  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL || DEFAULT_API_BASE_URL;
  return deriveWsUrl(apiBase);
}
