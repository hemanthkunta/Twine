import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api, { ApiError, NETWORK_ERROR_CODE } from '../src/services/api';
import {
  ChatSettingsService,
  DISAPPEARING_TTL_PRESETS,
  MAX_DISAPPEARING_TTL_SECONDS,
  formatTtlLabel,
  ttlSecondsFromLabel,
} from '../src/services/chatSettings.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const CHAT = 'chat_alice_bob_101';

/**
 * The chat settings service talks to the backend through `ApiService.call`, so
 * the request building, the error mapping (`ApiError` with the server's
 * status and message) and the response parsing are all exercised for real
 * against a fake server.
 *
 * The checks pin down the contract the backend actually has — the three
 * routes, the request bodies and the failures — so the mobile client cannot
 * quietly drift away from it.
 */
describe('mobile chat settings service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('sets the disappearing timer with the contract the backend expects', async () => {
    server.reply('PUT', `/chats/${CHAT}/disappearing`, 200, {
      success: true,
      ttlSeconds: 3600,
    });

    const ttl = await ChatSettingsService.setDisappearingTtl(CHAT, 3600);

    const requests = server.requestsFor('PUT', `/chats/${CHAT}/disappearing`);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ ttlSeconds: 3600 });
    // The request carries the access token, so it goes through the API client.
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');

    // The value the *server* confirmed is returned, not the one that was asked
    // for.
    expect(ttl).toBe(3600);
  });

  it('returns the timer the server confirmed when it differs from the request', async () => {
    server.reply('PUT', `/chats/${CHAT}/disappearing`, 200, {
      success: true,
      ttlSeconds: 60,
    });

    const ttl = await ChatSettingsService.setDisappearingTtl(CHAT, 3600);

    expect(ttl).toBe(60);
  });

  it('refuses a timer that is not a whole number of seconds, and sends nothing', async () => {
    await expect(
      ChatSettingsService.setDisappearingTtl(CHAT, 1.5),
    ).rejects.toThrow(/whole number of seconds/i);
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a negative timer, and sends nothing', async () => {
    await expect(ChatSettingsService.setDisappearingTtl(CHAT, -1)).rejects.toThrow(
      /negative/i,
    );
    expect(server.requests).toHaveLength(0);
  });

  it('refuses a timer longer than a year, and sends nothing', async () => {
    await expect(
      ChatSettingsService.setDisappearingTtl(CHAT, MAX_DISAPPEARING_TTL_SECONDS + 1),
    ).rejects.toThrow(/one year/i);
    expect(server.requests).toHaveLength(0);
  });

  it('accepts exactly the longest timer the server allows', async () => {
    server.reply('PUT', `/chats/${CHAT}/disappearing`, 200, {
      success: true,
      ttlSeconds: MAX_DISAPPEARING_TTL_SECONDS,
    });

    const ttl = await ChatSettingsService.setDisappearingTtl(
      CHAT,
      MAX_DISAPPEARING_TTL_SECONDS,
    );

    expect(ttl).toBe(MAX_DISAPPEARING_TTL_SECONDS);
    expect(server.requestsFor('PUT', `/chats/${CHAT}/disappearing`)).toHaveLength(1);
  });

  it('surfaces "Not a member of this chat" when the server refuses the timer', async () => {
    server.reply('PUT', `/chats/${CHAT}/disappearing`, 403, {
      error: 'Not a member of this chat',
    });

    let caught: unknown = null;
    try {
      await ChatSettingsService.setDisappearingTtl(CHAT, 3600);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(403);
    expect((caught as ApiError).message).toBe('Not a member of this chat');
  });

  it('does not read a 2xx without a timer as a timer that was set', async () => {
    server.reply('PUT', `/chats/${CHAT}/disappearing`, 200, { success: true });

    await expect(ChatSettingsService.setDisappearingTtl(CHAT, 3600)).rejects.toThrow(
      /did not confirm/i,
    );
  });

  it('reports an unreachable server as a failure, not as a timer that was set', async () => {
    server.fail('PUT', `/chats/${CHAT}/disappearing`, 'fetch failed');

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status.
    await expect(
      ChatSettingsService.setDisappearingTtl(CHAT, 3600),
    ).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });

  it('clears the history with the contract the backend expects', async () => {
    server.reply('POST', `/chats/${CHAT}/clear`, 200, {
      success: true,
      message: 'Chat history cleared',
    });

    const cleared = await ChatSettingsService.clearHistory(CHAT);

    const requests = server.requestsFor('POST', `/chats/${CHAT}/clear`);
    expect(requests).toHaveLength(1);
    // The route takes no body.
    expect(requests[0].body).toBeUndefined();
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
    expect(cleared).toBe(true);
  });

  it('surfaces the server\'s message when it refuses to clear the history', async () => {
    server.reply('POST', `/chats/${CHAT}/clear`, 403, {
      error: 'You are not a member of this chat',
    });

    let caught: unknown = null;
    try {
      await ChatSettingsService.clearHistory(CHAT);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(403);
    expect((caught as ApiError).message).toBe('You are not a member of this chat');
  });

  it('does not read a 2xx without a success as a cleared history', async () => {
    server.reply('POST', `/chats/${CHAT}/clear`, 200, {});

    await expect(ChatSettingsService.clearHistory(CHAT)).rejects.toThrow(/did not clear/i);
  });

  it('mutes the chat with the contract the backend expects', async () => {
    server.reply('POST', `/chats/${CHAT}/mute`, 200, {
      success: true,
      is_muted: true,
    });

    const muted = await ChatSettingsService.setMuted(CHAT, true);

    const requests = server.requestsFor('POST', `/chats/${CHAT}/mute`);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toBeUndefined();
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
    expect(muted).toBe(true);
  });

  it('unmutes the chat with the contract the backend expects', async () => {
    server.reply('POST', `/chats/${CHAT}/unmute`, 200, {
      success: true,
      is_muted: false,
    });

    const muted = await ChatSettingsService.setMuted(CHAT, false);

    const requests = server.requestsFor('POST', `/chats/${CHAT}/unmute`);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toBeUndefined();
    expect(muted).toBe(false);
    // Muting and unmuting are two different routes.
    expect(server.requestsFor('POST', `/chats/${CHAT}/mute`)).toHaveLength(0);
  });

  it('surfaces the server\'s message when it refuses to mute', async () => {
    server.reply('POST', `/chats/${CHAT}/mute`, 403, {
      error: 'You are not a member of this chat',
    });

    await expect(ChatSettingsService.setMuted(CHAT, true)).rejects.toThrow(
      'You are not a member of this chat',
    );
  });

  it('does not read a 2xx without a mute state as a muted chat', async () => {
    server.reply('POST', `/chats/${CHAT}/mute`, 200, { success: true });

    await expect(ChatSettingsService.setMuted(CHAT, true)).rejects.toThrow(/did not confirm/i);
  });

  it('escapes the chat id in the path', async () => {
    server.reply('POST', '/chats/chat%2Fweird/clear', 200, { success: true });

    await ChatSettingsService.clearHistory('chat/weird');

    expect(server.requestsFor('POST', '/chats/chat%2Fweird/clear')).toHaveLength(1);
  });
});

/**
 * The label helper is the bridge between the human-readable timer and the
 * whole seconds the server is told. A label that does not map back to the
 * seconds it came from would quietly change a chat's timer.
 */
describe('mobile disappearing-timer labels', () => {
  it('labels the presets the way a person would say them', () => {
    expect(formatTtlLabel(0)).toBe('Off');
    expect(formatTtlLabel(30)).toBe('30 seconds');
    expect(formatTtlLabel(60)).toBe('1 minute');
    expect(formatTtlLabel(3600)).toBe('1 hour');
    expect(formatTtlLabel(86400)).toBe('1 day');
    expect(formatTtlLabel(604800)).toBe('1 week');
  });

  it('maps every label back to exactly the seconds it came from', () => {
    const values = [
      0,
      1,
      30,
      45,
      60,
      90,
      600,
      3600,
      3660,
      7200,
      86400,
      172800,
      604800,
      1209600,
      MAX_DISAPPEARING_TTL_SECONDS,
    ];

    for (const seconds of values) {
      const label = formatTtlLabel(seconds);
      expect(ttlSecondsFromLabel(label)).toBe(seconds);
    }
  });

  it('round-trips the offered presets', () => {
    for (const preset of DISAPPEARING_TTL_PRESETS) {
      expect(ttlSecondsFromLabel(preset.label)).toBe(preset.seconds);
      expect(ttlSecondsFromLabel(preset.shortLabel)).toBe(preset.seconds);
      expect(formatTtlLabel(preset.seconds)).toBe(preset.label);
    }
  });

  it('does not invent seconds for a label that is not a timer', () => {
    expect(ttlSecondsFromLabel('')).toBeNull();
    expect(ttlSecondsFromLabel('soon')).toBeNull();
    expect(ttlSecondsFromLabel('12 fortnights')).toBeNull();
  });

  it('does not claim a timer it cannot make sense of', () => {
    expect(formatTtlLabel(-1)).toBe('Unknown');
    expect(formatTtlLabel(Number.NaN)).toBe('Unknown');
  });
});
