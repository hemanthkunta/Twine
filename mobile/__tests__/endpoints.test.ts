/**
 * Where the mobile client looks for the backend.
 *
 * The API URL and the socket URL used to be two independent settings with
 * their own fallbacks. A phone could therefore be pointed at one host for
 * the REST calls and at another for the socket — and the mismatch is
 * silent: the API keeps working while the socket never connects. On a real
 * device `localhost` is the phone itself, which makes the mistake easy to
 * miss.
 *
 * The socket URL is therefore derived from the API URL — unless it is set
 * explicitly, because an explicit setting is a deliberate choice.
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_WS_URL,
  deriveWsUrl,
  resolveWsUrl,
} from '../src/services/endpoints';

describe('the WebSocket endpoint', () => {
  const originalWs = process.env.EXPO_PUBLIC_WS_URL;
  const originalApi = process.env.EXPO_PUBLIC_API_BASE_URL;

  afterEach(() => {
    if (originalWs === undefined) delete process.env.EXPO_PUBLIC_WS_URL;
    else process.env.EXPO_PUBLIC_WS_URL = originalWs;
    if (originalApi === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = originalApi;
  });

  it('derives the socket URL from the API URL', () => {
    expect(deriveWsUrl('http://host:4000/api')).toBe('ws://host:4000/ws');
    expect(deriveWsUrl('https://host/api')).toBe('wss://host/ws');
  });

  it('ignores a trailing slash', () => {
    expect(deriveWsUrl('http://host:4000/api/')).toBe('ws://host:4000/ws');
    expect(deriveWsUrl('https://host/api/')).toBe('wss://host/ws');
  });

  it('uses an explicitly configured socket URL', () => {
    process.env.EXPO_PUBLIC_WS_URL = 'wss://socket.example/ws';
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example/api';
    expect(resolveWsUrl()).toBe('wss://socket.example/ws');
  });

  it('derives the socket URL from the configured API URL', () => {
    delete process.env.EXPO_PUBLIC_WS_URL;
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example/api';
    expect(resolveWsUrl()).toBe('wss://api.example/ws');
  });

  it('falls back to the local backend', () => {
    delete process.env.EXPO_PUBLIC_WS_URL;
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    expect(resolveWsUrl()).toBe(DEFAULT_WS_URL);
    expect(DEFAULT_WS_URL).toBe('ws://localhost:4000/ws');
    expect(DEFAULT_API_BASE_URL).toBe('http://localhost:4000/api');
  });
});
