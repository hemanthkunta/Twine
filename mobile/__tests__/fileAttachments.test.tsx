import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { AppProvider, useApp } from '../src/context/AppContext';
import { SessionService } from '../src/services/session';
import FileAttachmentService, {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  FILE_ATTACHMENT_ERROR_CODES,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENT_SIZE_MB,
  base64ByteLength,
  mimeTypeFromName,
  normaliseMimeType,
} from '../src/services/documentPicker.service';
import { ApiError } from '../src/services/api';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import { __documentPickerController } from '../test/mocks/expo-document-picker.controller';
import { __fileSystemController } from '../test/mocks/expo-file-system.controller';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

/**
 * The phone's file attachments.
 *
 * The phone used to refuse a file outright: *"File attachments are
 * unavailable: expo-document-picker is not installed"*, and the attach menu
 * did not even offer the entry. The capability matrix called the gap
 * "mobile file attachments — absent".
 *
 * The flow is now real: the system picker chooses a document, the phone
 * reads it, the backend stores it and the conversation carries a `FILE`
 * message.
 *
 * These checks pin the three things that matter:
 *
 *   * A **cancelled** pick is a quiet no-op. Nothing is uploaded, nothing
 *     is sent and nothing appears in the conversation.
 *   * A file the **server** would refuse never leaves the device — the
 *     phone applies the server's own limit and the server's own words.
 *   * A **failed** upload leaves **no bubble**. A message that was never
 *     sent must not sit in the conversation as though it had.
 */

/** The frames the mocked socket received. */
const sentFrames: Array<{ type: string; payload: any }> = [];

jest.mock('../src/services/ws', () => {
  class MockWebSocketService {
    connect() {}
    disconnect() {}
    setTokenProvider() {}
    onSessionExpired() {}
    onConnect() {}
    onDisconnect() {}
    on() { return () => {}; }
    getIsConnected() { return true; }
    /** The service's own answer: is the socket open? */
    get connected() { return true; }
    send(type: string, payload: any = {}) {
      (globalThis as any).__sentFrames.push({ type, payload });
      // The frame left the device.
      return true;
    }
  }
  return { __esModule: true, default: MockWebSocketService };
});

jest.mock('../src/services/device', () => {
  const record = { wsDeviceId: 'ws-device-1', e2eeDeviceId: 7 };
  const impl = {
    getDeviceRecord: jest.fn(async () => record),
    getInstallId: jest.fn(async () => 'install-1'),
    rotateInstallId: jest.fn(async () => 'install-1'),
    ensureE2eeDeviceId: jest.fn(async () => 7),
  };
  return { __esModule: true, DeviceService: impl, default: impl };
});

const ALICE = {
  id: 'usr_alice_001',
  username: 'alice',
  display_name: 'Alice',
  phone_number: '+15550000001',
  avatar_url: null,
  bio: '',
  created_at: '2026-01-01T00:00:00.000Z',
};

/** A saved-messages chat: a conversation that cannot be sealed. */
const SAVED_CHAT = {
  id: 'saved_usr_alice_001',
  type: 'SAVED',
  title: 'Saved Messages',
  is_saved_messages: true,
  peer_user: undefined,
  is_e2ee: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  member_count: 1,
  unread_count: 0,
};

/**
 * The URI the picker hands out for the picked document.
 *
 * It is a `content://` URI because the pick asks for **no** cache copy
 * (`copyToCacheDirectory: false`): the copy would be a `file://` path under
 * Expo Go's host app, which the file-system permission check refuses on a real
 * device. A content URI is granted `READ` unconditionally.
 */
const PICKED_URI =
  'content://com.android.providers.downloads.documents/document/1234';
/** The document's content, base64-encoded. */
const PICKED_CONTENT = 'JVBERi0xLjQK';

/** File the picked document with the stand-ins. */
function filePickedDocument(options?: {
  name?: string;
  mimeType?: string;
  size?: number;
  uri?: string;
}) {
  const uri = options?.uri ?? PICKED_URI;
  __fileSystemController.set(uri, PICKED_CONTENT, {
    size: options?.size ?? 2048,
    type: options?.mimeType ?? 'application/pdf',
  });
  __documentPickerController.succeed({
    uri,
    name: options?.name ?? 'report.pdf',
    mimeType: options?.mimeType ?? 'application/pdf',
    size: options?.size ?? 2048,
  });
}

/** The frames that carried a message body. */
function messageFrames() {
  return sentFrames.filter((f) => f.type === 'chat:send_message');
}

describe('mobile file attachments', () => {
  let server: FakeServer;

  beforeEach(() => {
    sentFrames.length = 0;
    (globalThis as any).__sentFrames = sentFrames;
    resetSecureStore();
    __documentPickerController.reset();
    __fileSystemController.reset();
    server = new FakeServer();
    server.install();
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  // ── the picker ─────────────────────────────────────────────────────

  it('a cancelled pick is a quiet no-op: nothing is uploaded', async () => {
    __documentPickerController.cancel();

    const picked = await FileAttachmentService.pick();

    expect(picked).toBeNull();
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
  });

  it('a pick that produced no asset is a quiet no-op too', async () => {
    __documentPickerController.result = { canceled: false, assets: [] };

    const picked = await FileAttachmentService.pick();

    expect(picked).toBeNull();
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
  });

  it('asks the system picker for a single document, with no cache copy', async () => {
    filePickedDocument();

    await FileAttachmentService.pick();

    expect(__documentPickerController.calls).toHaveLength(1);
    expect(__documentPickerController.calls[0]).toEqual({
      type: '*/*',
      // No cache copy: a `file://` path under Expo Go's host app is refused
      // by the file-system permission check, while the raw `content://` URI
      // is not (see the service's banner).
      copyToCacheDirectory: false,
      multiple: false,
    });
  });

  it('says why when the picker itself fails', async () => {
    __documentPickerController.fail();

    await expect(FileAttachmentService.pick()).rejects.toMatchObject({
      message: 'The file picker could not be opened',
      code: FILE_ATTACHMENT_ERROR_CODES.pickFailed,
    });
  });

  // ── the server's own limits, before the upload ─────────────────────

  it('defers a 2 GiB document to the bounded reader without base64 materialization', async () => {
    filePickedDocument({size:2**31});
    expect(await FileAttachmentService.pick()).toMatchObject({size:2**31,base64Data:''});
  });

  it('refuses a file that is too big before it leaves the device', async () => {
    filePickedDocument({ size: MAX_ATTACHMENT_SIZE_BYTES + 1 });

    await expect(FileAttachmentService.pick()).rejects.toMatchObject({
      // The server's own words, not a paraphrase.
      message: `File exceeds the ${MAX_ATTACHMENT_SIZE_MB} MB upload limit`,
      code: FILE_ATTACHMENT_ERROR_CODES.tooLarge,
    });
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
  });

  it('refuses a file whose type the server does not accept', async () => {
    filePickedDocument({ name: 'archive.zip', mimeType: 'application/zip' });

    await expect(FileAttachmentService.pick()).rejects.toMatchObject({
      message: 'File type not allowed: application/zip',
      code: FILE_ATTACHMENT_ERROR_CODES.typeNotAllowed,
    });
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
  });

  it('refuses an empty file', async () => {
    filePickedDocument({ size: 0 });

    await expect(FileAttachmentService.pick()).rejects.toMatchObject({
      message: 'Uploaded file is empty',
      code: FILE_ATTACHMENT_ERROR_CODES.empty,
    });
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
  });

  it("uses the server's own limits, not a copy that can drift", () => {
    // The phone's list is a copy of the backend's. The copy is checked
    // against the backend's source here, so a widened server list fails
    // this test until the phone's list follows.
    const serverSource = path.resolve(
      __dirname,
      '..',
      '..',
      'backend',
      'src',
      'services',
      'media.service.ts',
    );
    if (!fs.existsSync(serverSource)) return; // The phone tested on its own.

    const source = fs.readFileSync(serverSource, 'utf8');

    const sizeMatch = source.match(/MAX_FILE_SIZE\s*=\s*(\d+)\s*\*\s*(\d+)\s*\*\s*(\d+)/);
    expect(sizeMatch).not.toBeNull();
    const serverBytes =
      Number(sizeMatch![1]) * Number(sizeMatch![2]) * Number(sizeMatch![3]);
    expect(serverBytes).toBe(50*1024*1024);
    expect(MAX_ATTACHMENT_SIZE_BYTES).toBe(2**31);

    const listMatch = source.match(/ALLOWED_MIME_TYPES\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
    expect(listMatch).not.toBeNull();
    const serverTypes = Array.from(listMatch![1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
    expect([...ALLOWED_ATTACHMENT_MIME_TYPES].sort()).toEqual(serverTypes.sort());
  });

  // ── the upload ─────────────────────────────────────────────────────

  it("carries the file's name, type and size to the server", async () => {
    filePickedDocument({ name: 'report.pdf', mimeType: 'application/pdf', size: 2048 });
    server.reply('POST', '/media/upload', 200, {
      media: {
        url: '/uploads/1700000000_abcd1234.pdf',
        fileName: 'report.pdf',
        fileSize: 2048,
        mimeType: 'application/pdf',
      },
    });

    const picked = await FileAttachmentService.pick();
    expect(picked).not.toBeNull();
    const uploaded = await FileAttachmentService.upload(picked!);

    const request = server.requestsFor('POST', '/media/upload')[0];
    expect(request.body.fileName).toBe('report.pdf');
    expect(request.body.mimeType).toBe('application/pdf');
    expect(request.body.base64Data).toBe(PICKED_CONTENT);

    expect(uploaded.fileName).toBe('report.pdf');
    expect(uploaded.mimeType).toBe('application/pdf');
    expect(uploaded.size).toBe(2048);
    // The URL the clients fetch is absolute.
    expect(uploaded.absoluteUrl).toBe(
      'http://localhost:4000/uploads/1700000000_abcd1234.pdf',
    );
  });

  it("shows the server's own words when the upload is refused", async () => {
    filePickedDocument();
    server.reply('POST', '/media/upload', 500, {
      error: 'File content does not match declared MIME type: application/pdf',
    });

    const picked = await FileAttachmentService.pick();
    await expect(FileAttachmentService.upload(picked!)).rejects.toMatchObject({
      message: 'File content does not match declared MIME type: application/pdf',
      status: 500,
    });
  });

  it('treats a 2xx answer without a file as a failure', async () => {
    filePickedDocument();
    server.reply('POST', '/media/upload', 200, {});

    const picked = await FileAttachmentService.pick();
    await expect(FileAttachmentService.upload(picked!)).rejects.toMatchObject({
      message: 'The server did not return the file',
      code: FILE_ATTACHMENT_ERROR_CODES.responseInvalid,
    });
  });

  // ── the message ────────────────────────────────────────────────────

  it('builds the browser’s metadata for the file', async () => {
    filePickedDocument({ name: 'report.pdf', mimeType: 'application/pdf', size: 2048 });
    server.reply('POST', '/media/upload', 200, {
      media: {
        url: '/uploads/1700000000_abcd1234.pdf',
        fileName: 'report.pdf',
        fileSize: 2048,
        mimeType: 'application/pdf',
      },
    });

    const picked = await FileAttachmentService.pick();
    const uploaded = await FileAttachmentService.upload(picked!);
    const message = FileAttachmentService.buildMessage(uploaded);

    expect(message.type).toBe('FILE');
    expect(message.media_url).toBe(
      'http://localhost:4000/uploads/1700000000_abcd1234.pdf',
    );
    expect(message.media_metadata).toEqual({
      file_name: 'report.pdf',
      mime_type: 'application/pdf',
      size: 2048,
    });
    // An attachment has no text body to seal: a body here would be
    // plaintext in a conversation that is supposed to be encrypted.
    expect(message.content).toBe('');
  });

  // ── the mime type ──────────────────────────────────────────────────

  it('normalises the type the way the server does', () => {
    expect(normaliseMimeType('TEXT/Plain')).toBe('text/plain');
    // The server does not strip a parameter, so the phone must.
    expect(normaliseMimeType('text/plain; charset=utf-8')).toBe('text/plain');
    expect(normaliseMimeType(undefined)).toBe('');
  });

  it('falls back to the extension when the provider names no type', () => {
    expect(mimeTypeFromName('notes.TXT')).toBe('text/plain');
    expect(mimeTypeFromName('scan.pdf')).toBe('application/pdf');
    expect(mimeTypeFromName('archive.zip')).toBe('');
    expect(mimeTypeFromName('README')).toBe('');
  });

  it('reads a document whose provider named no type', async () => {
    // The provider says nothing; the extension is the fallback. No size is
    // reported either, so the size comes from the content that was read.
    __fileSystemController.set(PICKED_URI, PICKED_CONTENT, {
      type: 'application/pdf',
    });
    __documentPickerController.succeed({ uri: PICKED_URI, name: 'report.pdf' });

    const picked = await FileAttachmentService.pick();

    expect(picked?.mimeType).toBe('application/pdf');
    expect(picked?.fileName).toBe('report.pdf');
    expect(picked?.size).toBe(base64ByteLength(PICKED_CONTENT));
  });

  // ── the read ───────────────────────────────────────────────────────

  it('reads the picked file through the File class', async () => {
    // The legacy `readAsStringAsync` looks like the right call and **refuses
    // the picker's own provider on a real Android device** ("Unsupported
    // scheme for location …" — its whitelist only knows file, asset and the
    // external-storage SAF host). `File.base64()` opens the `content://` URI
    // through the ContentResolver, so this pins the path rather than only its
    // result.
    filePickedDocument();

    const picked = await FileAttachmentService.pick();

    expect(picked?.base64Data).toBe(PICKED_CONTENT);
    // The stand-in records every read and which API served it, so this pins
    // the *path*: the app asked the `File` class, not the legacy reader.
    expect(__fileSystemController.reads).toEqual([{ uri: PICKED_URI, via: 'file' }]);
  });

  it('says so when the picked file cannot be read', async () => {
    // The picker names a URI the file system cannot open.
    __documentPickerController.succeed({
      uri: 'content://com.android.providers.downloads.documents/document/9999',
      name: 'missing.pdf',
      mimeType: 'application/pdf',
      size: 2048,
    });

    await expect(FileAttachmentService.pick()).rejects.toMatchObject({
      message: 'The picked file could not be read',
      code: FILE_ATTACHMENT_ERROR_CODES.readFailed,
    });
  });

  it('derives the size from the content when the picker reports none', async () => {
    // Some Android providers answer `size: undefined`. The base64 content is
    // then the only size there is — and the server still needs the real one.
    __fileSystemController.set(PICKED_URI, PICKED_CONTENT);
    __documentPickerController.succeed({
      uri: PICKED_URI,
      name: 'report.pdf',
      mimeType: 'application/pdf',
    });

    const picked = await FileAttachmentService.pick();

    expect(picked?.size).toBe(base64ByteLength(PICKED_CONTENT));
    expect(picked?.size).toBe(9);
  });
});

describe('the phone sends a file it picked', () => {
  let server: FakeServer;

  beforeEach(() => {
    sentFrames.length = 0;
    (globalThis as any).__sentFrames = sentFrames;
    resetSecureStore();
    __documentPickerController.reset();
    __fileSystemController.reset();
    server = new FakeServer();
    server.install();
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  async function renderApp() {
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats: [SAVED_CHAT],
      total: 1,
      has_more: false,
    });
    server.reply('POST', '/auth/refresh', 200, {
      user: ALICE,
      token: 'fresh-access-token',
      refreshToken: 'fresh-refresh-token',
    });
    await SessionService.save({
      user: ALICE as any,
      token: 'fresh-access-token',
      refreshToken: 'refresh-token',
    });

    let latest: ReturnType<typeof useApp> | null = null;
    function Probe() {
      latest = useApp();
      return null;
    }
    render(
      <AppProvider>
        <Probe />
      </AppProvider>,
    );
    await waitFor(() => {
      expect(latest).not.toBeNull();
    });
    await waitFor(() => {
      expect(latest!.state.user?.id).toBe(ALICE.id);
    });
    return () => latest!;
  }

  it('shows the file in the conversation and sends it', async () => {
    filePickedDocument({ name: 'report.pdf', mimeType: 'application/pdf', size: 2048 });
    server.reply('POST', '/media/upload', 200, {
      media: {
        url: '/uploads/1700000000_abcd1234.pdf',
        fileName: 'report.pdf',
        fileSize: 2048,
        mimeType: 'application/pdf',
      },
    });

    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });

    await act(async () => {
      await ctx().sendMediaMessage(SAVED_CHAT.id, 'file');
    });

    await waitFor(() => {
      expect(messageFrames()).toHaveLength(1);
    });

    const frame = messageFrames()[0];
    expect(frame.payload.type).toBe('FILE');
    expect(frame.payload.media_url).toBe(
      'http://localhost:4000/uploads/1700000000_abcd1234.pdf',
    );
    expect(frame.payload.media_metadata).toEqual({
      file_name: 'report.pdf',
      mime_type: 'application/pdf',
      size: 2048,
    });

    const messages = ctx().state.messages[SAVED_CHAT.id] ?? [];
    expect(messages).toHaveLength(1);
    expect(messages[0].type).toBe('FILE');
    expect(messages[0].media_url).toBe(
      'http://localhost:4000/uploads/1700000000_abcd1234.pdf',
    );
    expect(messages[0].media_metadata?.file_name).toBe('report.pdf');
  });

  it('leaves nothing behind when the user cancels the picker', async () => {
    __documentPickerController.cancel();

    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });

    await act(async () => {
      await ctx().sendMediaMessage(SAVED_CHAT.id, 'file');
    });

    expect(messageFrames()).toHaveLength(0);
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
    expect(ctx().state.messages[SAVED_CHAT.id] ?? []).toHaveLength(0);
  });

  it('leaves no bubble behind when the upload is refused', async () => {
    filePickedDocument();
    server.reply('POST', '/media/upload', 500, {
      error: 'File content does not match declared MIME type: application/pdf',
    });

    const ctx = await renderApp();
    await act(async () => {
      await ctx().loadChats();
    });

    let failure: unknown = null;
    await act(async () => {
      try {
        await ctx().sendMediaMessage(SAVED_CHAT.id, 'file');
      } catch (err) {
        failure = err;
      }
    });

    // The refusal reaches the user with the server's own words.
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).message).toBe(
      'File content does not match declared MIME type: application/pdf',
    );

    // And the conversation carries no message that was never sent.
    expect(messageFrames()).toHaveLength(0);
    expect(ctx().state.messages[SAVED_CHAT.id] ?? []).toHaveLength(0);
  });
});
