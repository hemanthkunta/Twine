import { sha256 } from '@noble/hashes/sha2';
import api from './api';
import { base64ToBytes, bytesToBase64 } from './crypto';
import { DeviceService } from './device';
import { E2EEService } from './e2ee';
import {
  computeTransferSharedSecret,
  decryptTransferBatch,
  deriveTransferKey,
  encryptTransferBatch,
  generateTransferEphemeralKeyPair,
  signTransferChallenge,
  verifyTransferChallengeSignature,
  type TransferBatchPayload,
  type TransferMessage,
} from './historyTransferCrypto';
import { OfflineStorageService } from './offlineStorage';
import { SignalStore } from './signalStore';
import type {
  HistoryTransferBatch,
  HistoryTransferEnvelope,
  HistoryTransferPolicy,
  HistoryTransferRecord,
  HistoryTransferStatus,
} from '../types';

/**
 * The phone's half of a device-to-device history transfer.
 *
 * A history transfer moves **decrypted** message history from one
 * installation to another. The server coordinates it — it issues the
 * challenge, keeps the authorization state and relays the encrypted batches —
 * but it never holds a key that can open a batch. The two devices derive the
 * transfer key between themselves; see `historyTransferCrypto.ts`.
 *
 * The flow has four steps on each side, and the phone follows the browser's
 * (`client/src/services/e2ee.ts`, `client/src/components/HistoryTransferModal.tsx`)
 * because both clients talk to the same backend:
 *
 *  - **Source** — generate an ephemeral X25519 key pair, ask the server to
 *    open a transfer, sign the server's challenge with the Ed25519 identity
 *    key, hand the pairing code to the user, wait for the destination to
 *    approve, seal the history in batches of 100 and relay them.
 *  - **Destination** — read the pairing code, ask the server for the
 *    transfer's status, check the source's signature **locally** against the
 *    identity key the directory publishes for the source device, generate an
 *    ephemeral key pair, sign the challenge, approve, then read, open, import
 *    and acknowledge every batch.
 *
 * Three rules the phone keeps:
 *
 *  - **The server is authoritative.** The source's ephemeral public key is
 *    read from the server's status, not from the pasted code — the pasted
 *    code is a hint, and a substituted blob is refused by the signature
 *    check rather than trusted.
 *  - **A placeholder is never shipped.** A body that could not be opened is
 *    left out of the transfer and counted, because a message that reads
 *    "[Encrypted message — key unavailable]" on the new device would look
 *    like a real one.
 *  - **A wrong shape is a failure.** Every answer is checked against the
 *    shape the route promises; a `2xx` that carries something else raises
 *    `HISTORY_TRANSFER_RESPONSE_INVALID` instead of being read as an empty
 *    transfer.
 */

/**
 * The machine-readable codes this service raises.
 *
 * The server's own codes (`TRANSFER_001` … `TRANSFER_014`) travel on the
 * `ApiError` the API client raises and are shown verbatim. The codes below
 * are the ones the **phone** adds: a promise the route does not keep, a
 * pairing code that cannot be read, a source that did not sign the
 * challenge correctly.
 */
export const HISTORY_TRANSFER_ERROR_CODES = {
  /** The server's answer was not the shape the route promises. */
  RESPONSE_INVALID: 'HISTORY_TRANSFER_RESPONSE_INVALID',
  /** The pairing code could not be read. */
  PAYLOAD_INVALID: 'HISTORY_TRANSFER_PAYLOAD_INVALID',
  /** The source's signature over the challenge did not hold. */
  SOURCE_NOT_AUTHENTIC: 'HISTORY_TRANSFER_SOURCE_NOT_AUTHENTIC',
  /** This installation has no Ed25519 identity key to sign with. */
  IDENTITY_KEY_MISSING: 'HISTORY_TRANSFER_IDENTITY_KEY_MISSING',
  /** The history could not be read for export. */
  EXPORT_FAILED: 'HISTORY_TRANSFER_EXPORT_FAILED',
  /** The other side did not answer in time. */
  TIMEOUT: 'HISTORY_TRANSFER_TIMEOUT',
  /** The run was cancelled by the user. */
  CANCELLED: 'HISTORY_TRANSFER_CANCELLED',
} as const;

/** How many messages travel in one batch. */
export const HISTORY_TRANSFER_BATCH_SIZE = 100;

/** How long the client waits between two polls of the server. */
const POLL_INTERVAL_MS = 1500;

/** How long the source waits for the destination to approve. */
const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

/** How long a batch acknowledgement is waited for. */
const ACK_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * How long the destination waits for the source's batches.
 *
 * The source may have gone away between the approval and the first batch —
 * the phone was locked, the other device was wiped. The destination must not
 * poll the server for ever: it gives up and says so.
 */
const RECEIVE_TIMEOUT_MS = 10 * 60 * 1000;

/** How many messages the phone asks the server for in one page. */
const HISTORY_PAGE_SIZE = 50;

/**
 * A failure the phone raises itself.
 *
 * The server's own refusals arrive as `ApiError` and are shown verbatim; this
 * class is for the failures the client detects — a promise the route does
 * not keep, a code that cannot be read, a signature that does not hold.
 */
export class HistoryTransferError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'HistoryTransferError';
  }
}

/**
 * The pairing code — the blob the source hands to the destination.
 *
 * The field names mirror the `POST /history-transfer/initiate` answer
 * (`transferId`, `challenge`, `sourceEphemeralPubKey`, `expiresAt`) plus the
 * destination identifiers the destination matches against its own session.
 */
export interface HistoryTransferAuthPayload {
  type: 'history_transfer_auth';
  version: number;
  transferId: string;
  /** The server's challenge, base64. */
  challenge: string;
  /** The source's ephemeral X25519 public key, base64. */
  sourceEphemeralPubKey: string;
  sourceUserId: string;
  sourceDeviceId: number;
  destUserId: string;
  destDeviceId: number;
  expiresAt: string;
  policy: HistoryTransferPolicy;
}

/**
 * Serialise the pairing code.
 *
 * The field names are camelCase; the parser also accepts the legacy
 * snake_case spelling that the browser emitted before the code was pasted
 * rather than scanned.
 */
export function buildTransferAuthPayload(
  fields: Omit<HistoryTransferAuthPayload, 'type' | 'version'>,
): string {
  return JSON.stringify({
    type: 'history_transfer_auth',
    version: 1,
    ...fields,
  });
}

/**
 * Read a pasted pairing code.
 *
 * A blob that is not a pairing code, or one that is missing the three
 * fields the transfer cannot start without, is refused with
 * `HISTORY_TRANSFER_PAYLOAD_INVALID`.
 */
export function parseTransferAuthPayload(raw: string): HistoryTransferAuthPayload {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HistoryTransferError(
      'The transfer code could not be read',
      HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
    );
  }

  if (!data || typeof data !== 'object' || data.type !== 'history_transfer_auth') {
    throw new HistoryTransferError(
      'The transfer code could not be read',
      HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
    );
  }

  const transferId = data.transferId ?? data.transfer_id;
  const challenge = data.challenge;
  const sourceEphemeralPubKey =
    data.sourceEphemeralPubKey ?? data.source_ephemeral_pubkey;

  if (
    typeof transferId !== 'string' ||
    !transferId ||
    typeof challenge !== 'string' ||
    !challenge ||
    typeof sourceEphemeralPubKey !== 'string' ||
    !sourceEphemeralPubKey
  ) {
    throw new HistoryTransferError(
      'The transfer code is incomplete',
      HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
    );
  }

  const rawPolicy = data.policy ?? {};
  const rawRange = rawPolicy.date_range ?? null;

  return {
    type: 'history_transfer_auth',
    version: Number(data.version ?? 1),
    transferId,
    challenge,
    sourceEphemeralPubKey,
    sourceUserId: str(data.sourceUserId ?? data.source_user_id),
    sourceDeviceId: num(data.sourceDeviceId ?? data.source_device_id),
    destUserId: str(data.destUserId ?? data.dest_user_id),
    destDeviceId: num(data.destDeviceId ?? data.dest_device_id),
    expiresAt: str(data.expiresAt ?? data.expires_at),
    policy: {
      include_groups:
        typeof rawPolicy.include_groups === 'boolean' ? rawPolicy.include_groups : true,
      include_direct:
        typeof rawPolicy.include_direct === 'boolean' ? rawPolicy.include_direct : true,
      date_range: rawRange
        ? {
            ...(typeof rawRange.start === 'string' ? { start: rawRange.start } : {}),
            ...(typeof rawRange.end === 'string' ? { end: rawRange.end } : {}),
          }
        : null,
    },
  };
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * A short fingerprint of the transfer, shown on both devices.
 *
 * It is derived from the transfer id and the server's challenge, so both
 * devices show the same number. It does **not** authenticate anybody — the
 * authentication is the Ed25519 signature over the challenge, checked
 * against the identity key the key directory publishes for the source
 * device — but it lets a person confirm that the two devices are talking
 * about the same transfer before approving it.
 */
export async function computeTransferFingerprint(
  transferId: string,
  challenge: string,
): Promise<string> {
  const material = new TextEncoder().encode(`${transferId}:${challenge}`);
  const digest = sha256(material);
  const groups: string[] = [];
  for (let i = 0; i < 10; i++) {
    const chunk = (digest[i * 3] << 16) | (digest[i * 3 + 1] << 8) | digest[i * 3 + 2];
    groups.push(String(chunk % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}

/**
 * A run the user can stop.
 *
 * The flag is checked at every safe point — between two polls, between two
 * batches — so a cancelled run stops without leaving half a transfer behind.
 */
export interface HistoryTransferRunControl {
  /** Set to `true` to stop the run at the next safe point. */
  cancelled: boolean;
}

/** What the run is doing, for the progress line. */
export type HistoryTransferPhase =
  | 'preparing'
  | 'waiting-for-approval'
  | 'exporting'
  | 'sending'
  | 'waiting-for-acknowledgement'
  | 'receiving'
  | 'importing'
  | 'completed';

/** The progress of a run. */
export interface HistoryTransferProgress {
  phase: HistoryTransferPhase;
  /** How many batches are done (or how many messages are exported). */
  current: number;
  /** How many batches there are in total. */
  total: number;
  /** How many messages travel (or arrived) so far. */
  messageCount: number;
  /** How many bodies were left out because they could not be opened. */
  skipped: number;
}

/** The source's options. */
export interface HistoryTransferSourceOptions {
  /** The signed-in account. */
  userId: string;
  /** This installation's Signal device id. */
  deviceId: number;
  /** The account the history is transferred to. */
  destUserId: string;
  /** The destination installation's Signal device id. */
  destDeviceId: number;
  /** What the transfer may include. */
  policy?: HistoryTransferPolicy;
  /** Called as soon as the pairing code is ready. */
  onCode?: (code: string, fingerprint: string) => void;
  /** Called as the run advances. */
  onProgress?: (progress: HistoryTransferProgress) => void;
  /** A flag the user can set to stop the run. */
  control?: HistoryTransferRunControl;
  /** The interval between two polls (tests shorten it). */
  pollIntervalMs?: number;
}

/** The destination's options. */
export interface HistoryTransferDestinationOptions {
  /** The signed-in account. */
  userId: string;
  /** This installation's Signal device id. */
  deviceId: number;
  /** The pasted pairing code. */
  code: string;
  /** Called as soon as the source has been authenticated. */
  onVerified?: (fingerprint: string) => void;
  /** Called as the run advances. */
  onProgress?: (progress: HistoryTransferProgress) => void;
  /** A flag the user can set to stop the run. */
  control?: HistoryTransferRunControl;
  /** The interval between two polls (tests shorten it). */
  pollIntervalMs?: number;
}

/** What a finished run reports. */
export interface HistoryTransferSummary {
  transferId: string;
  /** How many batches the transfer carried. */
  totalBatches: number;
  /** How many messages travelled. */
  messageCount: number;
  /** How many bodies were left out because they could not be opened. */
  skipped: number;
  /** Whether the transfer was closed on the server. */
  completed: boolean;
  /**
   * The chats whose messages were **imported** (the destination half).
   *
   * The recovered bodies land in the local cache, and the conversation reads
   * the cache when it opens a message — but the chat list and an open
   * conversation are **server-driven**, so the app has to be told which
   * conversations changed. Without this the recovered bodies stay invisible
   * until the user happens to reopen the chat, and the chat list keeps
   * showing the placeholder.
   */
  importedChatIds?: string[];
}

/**
 * The ephemeral key of a transfer, held in memory for its duration.
 *
 * The private half never reaches the disk and never reaches the server: it
 * is gone when the transfer ends. A transfer that was started in another
 * session cannot be continued here, and that is the point — the key is what
 * opens the batches.
 */
interface EphemeralState {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}

const ephemeralKeys = new Map<string, EphemeralState>();

/** Forget the ephemeral key of a transfer. */
export function forgetTransferEphemeralKey(transferId: string): void {
  ephemeralKeys.delete(transferId);
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// ── Response validation ──────────────────────────────────────────────────────

function invalid(what: string): never {
  throw new HistoryTransferError(
    `The server's answer was not the shape ${what} promises`,
    HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function validateInitiation(value: unknown): {
  transferId: string;
  challenge: string;
  sourceEphemeralPubKey: string;
  expiresAt: string;
} {
  if (!isObject(value)) invalid('the initiate route');
  const transferId = value.transferId;
  const challenge = value.challenge;
  const sourceEphemeralPubKey = value.sourceEphemeralPubKey;
  const expiresAt = value.expiresAt;
  if (
    typeof transferId !== 'string' ||
    !transferId ||
    typeof challenge !== 'string' ||
    !challenge ||
    typeof sourceEphemeralPubKey !== 'string' ||
    !sourceEphemeralPubKey ||
    typeof expiresAt !== 'string' ||
    !expiresAt
  ) {
    invalid('the initiate route');
  }
  return { transferId, challenge, sourceEphemeralPubKey, expiresAt };
}

function validateBatchRow(value: unknown): HistoryTransferBatch {
  if (!isObject(value)) invalid('a batch row');
  const batchSeq = value.batchSeq;
  const status = value.status;
  const messageCount = value.messageCount;
  const byteSize = value.byteSize;
  if (
    typeof batchSeq !== 'number' ||
    !Number.isInteger(batchSeq) ||
    typeof status !== 'string' ||
    typeof messageCount !== 'number' ||
    typeof byteSize !== 'number'
  ) {
    invalid('a batch row');
  }
  return {
    batchSeq,
    status,
    messageCount,
    byteSize,
    sentAt: typeof value.sentAt === 'string' ? value.sentAt : null,
    ackedAt: typeof value.ackedAt === 'string' ? value.ackedAt : null,
  };
}

function validateStatus(value: unknown): HistoryTransferStatus {
  if (!isObject(value)) invalid('the status route');
  const transferId = value.transferId;
  const status = value.status;
  if (typeof transferId !== 'string' || !transferId || typeof status !== 'string') {
    invalid('the status route');
  }
  if (typeof value.isSource !== 'boolean' || typeof value.isDest !== 'boolean') {
    invalid('the status route');
  }
  if (
    typeof value.sourceUserId !== 'string' ||
    typeof value.destUserId !== 'string' ||
    typeof value.sourceDeviceId !== 'number' ||
    typeof value.destDeviceId !== 'number'
  ) {
    invalid('the status route');
  }

  const session = value.session;
  if (session !== null && session !== undefined) {
    if (
      !isObject(session) ||
      typeof session.status !== 'string' ||
      typeof session.totalBatches !== 'number'
    ) {
      invalid('the status route');
    }
  }

  const batches = value.batches;
  if (!Array.isArray(batches)) invalid('the status route');

  return {
    transferId,
    status,
    isSource: value.isSource,
    isDest: value.isDest,
    sourceUserId: value.sourceUserId,
    sourceDeviceId: value.sourceDeviceId,
    destUserId: value.destUserId,
    destDeviceId: value.destDeviceId,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    approvedAt: typeof value.approvedAt === 'string' ? value.approvedAt : null,
    expiresAt: typeof value.expiresAt === 'string' ? value.expiresAt : '',
    cancelledAt: typeof value.cancelledAt === 'string' ? value.cancelledAt : null,
    sourceEphemeralPubKey:
      typeof value.sourceEphemeralPubKey === 'string' ? value.sourceEphemeralPubKey : null,
    destEphemeralPubKey:
      typeof value.destEphemeralPubKey === 'string' ? value.destEphemeralPubKey : null,
    sourceChallengeSignature:
      typeof value.sourceChallengeSignature === 'string'
        ? value.sourceChallengeSignature
        : null,
    session:
      session === null || session === undefined
        ? null
        : { status: (session as any).status, totalBatches: (session as any).totalBatches },
    batches: batches.map(validateBatchRow),
  };
}

function validateEnvelope(value: unknown): HistoryTransferEnvelope {
  if (!isObject(value)) invalid('the batch route');
  const { batchSeq, envelope, messageCount, byteSize, status } = value;
  if (
    typeof batchSeq !== 'number' ||
    !Number.isInteger(batchSeq) ||
    typeof envelope !== 'string' ||
    !envelope ||
    typeof messageCount !== 'number' ||
    typeof byteSize !== 'number' ||
    typeof status !== 'string'
  ) {
    invalid('the batch route');
  }
  return { batchSeq, envelope, messageCount, byteSize, status };
}

function validateSuccess(value: unknown): void {
  if (!isObject(value) || value.success !== true) {
    invalid('a success route');
  }
}

// ── Service ──────────────────────────────────────────────────────────────────

export class HistoryTransferService {
  /**
   * Open a transfer on the server.
   *
   * The source's ephemeral public key travels with the request: the server
   * keeps the public half only, so a server-generated key would leave the
   * source unable to derive the transfer key.
   */
  static async initiate(body: {
    sourceDeviceId: number;
    destDeviceId: number;
    destUserId: string;
    policy: HistoryTransferPolicy;
    sourceEphemeralPubKey: string;
  }): Promise<{
    transferId: string;
    challenge: string;
    sourceEphemeralPubKey: string;
    expiresAt: string;
  }> {
    const response = await api.call<unknown>('POST', '/history-transfer/initiate', body);
    return validateInitiation(response);
  }

  /**
   * Sign the server's challenge with the **source** device's Ed25519
   * identity key.
   */
  static async signChallenge(transferId: string, signature: string): Promise<void> {
    const response = await api.call<unknown>('POST', '/history-transfer/sign', {
      transferId,
      signature,
    });
    validateSuccess(response);
  }

  /**
   * Approve a transfer on the destination device.
   */
  static async authorize(
    transferId: string,
    signature: string,
    destEphemeralPubKey: string,
  ): Promise<void> {
    const response = await api.call<unknown>('POST', '/history-transfer/authorize', {
      transferId,
      signature,
      destEphemeralPubKey,
    });
    validateSuccess(response);
  }

  /** The state of a transfer, exactly as the server reports it. */
  static async getStatus(transferId: string): Promise<HistoryTransferStatus> {
    const response = await api.call<unknown>(
      'GET',
      `/history-transfer/status/${encodeURIComponent(transferId)}`,
    );
    return validateStatus(response);
  }

  /**
   * The batches of a transfer, without their envelopes.
   *
   * Both participants may read the list: the destination uses it to learn
   * what is waiting for it, the source to see what was acknowledged.
   */
  static async getBatches(
    transferId: string,
  ): Promise<{ batches: HistoryTransferBatch[]; totalBatches: number }> {
    const response = await api.call<unknown>(
      'GET',
      `/history-transfer/batches/${encodeURIComponent(transferId)}`,
    );
    if (!isObject(response)) invalid('the batches route');
    const { batches, totalBatches } = response;
    if (!Array.isArray(batches) || typeof totalBatches !== 'number') {
      invalid('the batches route');
    }
    return { batches: batches.map(validateBatchRow), totalBatches };
  }

  /** One sealed batch. Only the destination may read it. */
  static async getBatch(
    transferId: string,
    batchSeq: number,
  ): Promise<HistoryTransferEnvelope> {
    const response = await api.call<unknown>(
      'GET',
      `/history-transfer/batch/${encodeURIComponent(transferId)}/${batchSeq}`,
    );
    return validateEnvelope(response);
  }

  /**
   * Relay one sealed batch to the destination device.
   *
   * `totalBatches` travels **inside** the encrypted plaintext, so the
   * receiver reads the real total from the batch it decrypts — the field
   * here is the server's bookkeeping, not the receiver's source of truth.
   */
  static async sendBatch(
    transferId: string,
    batchSeq: number,
    envelope: string,
    messageCount: number,
    totalBatches: number,
  ): Promise<void> {
    const response = await api.call<unknown>(
      'POST',
      `/history-transfer/batch/${encodeURIComponent(transferId)}`,
      { batchSeq, envelope, messageCount, totalBatches },
    );
    validateSuccess(response);
  }

  /** Acknowledge the receipt of one batch. */
  static async acknowledgeBatch(
    transferId: string,
    batchSeq: number,
    success: boolean,
  ): Promise<void> {
    const response = await api.call<unknown>(
      'POST',
      `/history-transfer/ack/${encodeURIComponent(transferId)}`,
      { batchSeq, success },
    );
    validateSuccess(response);
  }

  /** Cancel a transfer. */
  static async cancel(transferId: string): Promise<void> {
    const response = await api.call<unknown>(
      'POST',
      `/history-transfer/cancel/${encodeURIComponent(transferId)}`,
    );
    validateSuccess(response);
  }

  /** Close a transfer. */
  static async complete(transferId: string): Promise<void> {
    const response = await api.call<unknown>(
      'POST',
      `/history-transfer/complete/${encodeURIComponent(transferId)}`,
    );
    validateSuccess(response);
  }

  /** The transfers this account takes part in. */
  static async list(): Promise<
    Array<{
      transferId: string;
      role: 'source' | 'dest';
      status: string;
      partnerUserId: string;
      partnerDeviceId: number;
      createdAt: string;
      progress: { current: number; total: number };
    }>
  > {
    const response = await api.call<unknown>('GET', '/history-transfer/list');
    if (!isObject(response)) invalid('the list route');
    const transfers = response.transfers;
    if (!Array.isArray(transfers)) invalid('the list route');
    return transfers.map((row) => {
      if (!isObject(row)) invalid('the list route');
      const progress = row.progress;
      return {
        transferId: str(row.transferId),
        role: row.role === 'dest' ? 'dest' : 'source',
        status: str(row.status),
        partnerUserId: str(row.partnerUserId),
        partnerDeviceId: num(row.partnerDeviceId),
        createdAt: str(row.createdAt),
        progress: isObject(progress)
          ? { current: num(progress.current), total: num(progress.total) }
          : { current: 0, total: 0 },
      };
    });
  }

  // ── High-level flows ──────────────────────────────────────────────────────

  /**
   * The source half of a transfer, from the first request to the last
   * acknowledgement.
   *
   * The pairing code is handed over through `onCode` as soon as it exists,
   * so the user can read it to the other device while the history is being
   * exported.
   */
  static async runAsSource(
    options: HistoryTransferSourceOptions,
  ): Promise<HistoryTransferSummary> {
    const {
      userId,
      destUserId,
      destDeviceId,
      onCode,
      onProgress,
      control,
      pollIntervalMs = POLL_INTERVAL_MS,
    } = options;

    const deviceId = DeviceService.getResolvedDeviceId(userId) ?? options.deviceId;
    const policy: HistoryTransferPolicy = {
      include_groups: options.policy?.include_groups ?? true,
      include_direct: options.policy?.include_direct ?? true,
      date_range: options.policy?.date_range ?? null,
    };

    const report = (progress: HistoryTransferProgress) => {
      onProgress?.(progress);
    };

    const throwIfCancelled = () => {
      if (control?.cancelled) {
        throw new HistoryTransferError(
          'The transfer was cancelled',
          HISTORY_TRANSFER_ERROR_CODES.CANCELLED,
        );
      }
    };

    report({
      phase: 'preparing',
      current: 0,
      total: 0,
      messageCount: 0,
      skipped: 0,
    });

    // 1. The ephemeral key pair. The private half never leaves this device.
    const ephemeral = await generateTransferEphemeralKeyPair();
    const sourceEphemeralPubKey = bytesToBase64(ephemeral.publicKey);

    // 2. Open the transfer on the server.
    const initiation = await HistoryTransferService.initiate({
      sourceDeviceId: deviceId,
      destDeviceId,
      destUserId,
      policy,
      sourceEphemeralPubKey,
    });

    ephemeralKeys.set(initiation.transferId, {
      privateKey: ephemeral.privateKey,
      publicKey: ephemeral.publicKey,
    });

    // 3. Sign the server's challenge with this installation's Ed25519
    //    identity key, so the server authenticates the source as well.
    const identity = await SignalStore.getIdentityKeyPair(userId, deviceId);
    if (!identity) {
      throw new HistoryTransferError(
        'This device has no identity key to sign the transfer with',
        HISTORY_TRANSFER_ERROR_CODES.IDENTITY_KEY_MISSING,
      );
    }
    const signature = await signTransferChallenge(
      identity.privKey,
      base64ToBytes(initiation.challenge),
    );
    await HistoryTransferService.signChallenge(
      initiation.transferId,
      bytesToBase64(signature),
    );

    // 4. The pairing code — the only thing the two devices exchange by hand.
    const code = buildTransferAuthPayload({
      transferId: initiation.transferId,
      challenge: initiation.challenge,
      sourceEphemeralPubKey: initiation.sourceEphemeralPubKey,
      sourceUserId: userId,
      sourceDeviceId: deviceId,
      destUserId,
      destDeviceId,
      expiresAt: initiation.expiresAt,
      policy,
    });
    const fingerprint = await computeTransferFingerprint(
      initiation.transferId,
      initiation.challenge,
    );
    onCode?.(code, fingerprint);

    await OfflineStorageService.saveHistoryTransfer({
      transferId: initiation.transferId,
      userId,
      role: 'source',
      status: 'pending',
      partnerUserId: destUserId,
      partnerDeviceId: destDeviceId,
      myDeviceId: deviceId,
      policy,
      totalBatches: 0,
      currentBatch: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    throwIfCancelled();

    // 5. Wait for the destination to approve. The server hands out the
    //    destination's ephemeral public key with the approval.
    report({
      phase: 'waiting-for-approval',
      current: 0,
      total: 0,
      messageCount: 0,
      skipped: 0,
    });

    const destEphemeralPubKey = await waitForApproval(
      initiation.transferId,
      pollIntervalMs,
      control,
    );

    // 6. Export the history this device can actually read.
    report({
      phase: 'exporting',
      current: 0,
      total: 0,
      messageCount: 0,
      skipped: 0,
    });
    const exported = await HistoryTransferService.exportHistory(userId, deviceId, policy);
    const totalBatches = exported.batches.length;
    report({
      phase: 'exporting',
      current: exported.messageCount,
      total: exported.messageCount,
      messageCount: exported.messageCount,
      skipped: exported.skipped,
    });

    throwIfCancelled();

    // 7. Derive the transfer key from the ephemeral exchange.
    const transferKey = await deriveTransferKeyFor(
      initiation.transferId,
      'source',
      destEphemeralPubKey,
    );

    // 8. Seal and relay every batch. The envelope is sealed as it is:
    //    `total_batches` travels inside the encrypted plaintext.
    report({
      phase: 'sending',
      current: 0,
      total: totalBatches,
      messageCount: exported.messageCount,
      skipped: exported.skipped,
    });

    for (let i = 0; i < exported.batches.length; i++) {
      throwIfCancelled();
      const batch = exported.batches[i];
      const envelope = await encryptTransferBatch(
        initiation.transferId,
        batch.batch_seq,
        batch,
        transferKey,
      );
      await HistoryTransferService.sendBatch(
        initiation.transferId,
        batch.batch_seq,
        envelope,
        batch.messages.length,
        totalBatches,
      );
      report({
        phase: 'sending',
        current: i + 1,
        total: totalBatches,
        messageCount: exported.messageCount,
        skipped: exported.skipped,
      });
    }

    // 9. Wait for the destination to acknowledge every batch.
    report({
      phase: 'waiting-for-acknowledgement',
      current: 0,
      total: totalBatches,
      messageCount: exported.messageCount,
      skipped: exported.skipped,
    });
    await waitForAcknowledgements(
      initiation.transferId,
      totalBatches,
      pollIntervalMs,
      control,
      (acked) =>
        report({
          phase: 'waiting-for-acknowledgement',
          current: acked,
          total: totalBatches,
          messageCount: exported.messageCount,
          skipped: exported.skipped,
        }),
    );

    // 10. Close the transfer.
    await HistoryTransferService.complete(initiation.transferId);
    await markTransferCompleted(initiation.transferId, 'source');
    forgetTransferEphemeralKey(initiation.transferId);

    report({
      phase: 'completed',
      current: totalBatches,
      total: totalBatches,
      messageCount: exported.messageCount,
      skipped: exported.skipped,
    });

    return {
      transferId: initiation.transferId,
      totalBatches,
      messageCount: exported.messageCount,
      skipped: exported.skipped,
      completed: true,
    };
  }

  /**
   * The destination half of a transfer: read the code, authenticate the
   * source, approve, then read, open, import and acknowledge every batch.
   */
  static async runAsDestination(
    options: HistoryTransferDestinationOptions,
  ): Promise<HistoryTransferSummary> {
    const { userId, code, onVerified, onProgress, control, pollIntervalMs = POLL_INTERVAL_MS } =
      options;

    const deviceId = DeviceService.getResolvedDeviceId(userId) ?? options.deviceId;

    const report = (progress: HistoryTransferProgress) => {
      onProgress?.(progress);
    };

    const throwIfCancelled = () => {
      if (control?.cancelled) {
        throw new HistoryTransferError(
          'The transfer was cancelled',
          HISTORY_TRANSFER_ERROR_CODES.CANCELLED,
        );
      }
    };

    report({
      phase: 'preparing',
      current: 0,
      total: 0,
      messageCount: 0,
      skipped: 0,
    });

    // 1. Read the pairing code.
    const payload = parseTransferAuthPayload(code.trim());

    if (payload.destUserId && payload.destUserId !== userId) {
      throw new HistoryTransferError(
        'This transfer code was issued for a different account',
        HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
      );
    }

    if (payload.expiresAt) {
      const expiry = new Date(
        payload.expiresAt.includes('T')
          ? payload.expiresAt
          : `${payload.expiresAt.replace(' ', 'T')}Z`,
      ).getTime();
      if (!Number.isNaN(expiry) && expiry < Date.now()) {
        throw new HistoryTransferError(
          'The transfer code has expired',
          HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
        );
      }
    }

    throwIfCancelled();

    // 2. The server's status is authoritative — the pasted code is a hint.
    const status = await HistoryTransferService.getStatus(payload.transferId);
    if (!status.isDest) {
      throw new HistoryTransferError(
        'This transfer is not addressed to this account',
        HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
      );
    }
    // The server's record and this session have to name the same account.
    // The pasted code was checked above, but the code is only a hint — the
    // server's status is the authority for everything else in this flow, so
    // a status that names another destination is a mismatch the phone must
    // fail closed on rather than approve a transfer that is not its own.
    if (status.destUserId !== userId) {
      throw new HistoryTransferError(
        'This transfer is addressed to a different account',
        HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
      );
    }
    if (!status.sourceEphemeralPubKey) {
      throw new HistoryTransferError(
        'The source did not publish an ephemeral key',
        HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
      );
    }
    if (!status.sourceChallengeSignature) {
      throw new HistoryTransferError(
        'The source has not signed the challenge yet',
        HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    // 3. Authenticate the source **locally**: the signature over the
    //    challenge must hold against the identity key the directory
    //    publishes for the source device.
    const sourceIdentity = await api.getDeviceIdentity(
      status.sourceUserId,
      status.sourceDeviceId,
    );
    const sourceIdentityKey = sourceIdentity?.identity?.identityKey;
    if (typeof sourceIdentityKey !== 'string' || !sourceIdentityKey) {
      throw new HistoryTransferError(
        'The source device has no published identity key',
        HISTORY_TRANSFER_ERROR_CODES.SOURCE_NOT_AUTHENTIC,
      );
    }
    const authentic = await verifyTransferChallengeSignature(
      base64ToBytes(sourceIdentityKey),
      base64ToBytes(payload.challenge),
      base64ToBytes(status.sourceChallengeSignature),
    );
    if (!authentic) {
      throw new HistoryTransferError(
        'The source device did not sign this transfer correctly',
        HISTORY_TRANSFER_ERROR_CODES.SOURCE_NOT_AUTHENTIC,
      );
    }

    const fingerprint = await computeTransferFingerprint(
      payload.transferId,
      payload.challenge,
    );
    onVerified?.(fingerprint);

    throwIfCancelled();

    // 4. This installation's ephemeral key pair and its signature over the
    //    challenge.
    const ephemeral = await generateTransferEphemeralKeyPair();
    ephemeralKeys.set(payload.transferId, {
      privateKey: ephemeral.privateKey,
      publicKey: ephemeral.publicKey,
    });

    const identity = await SignalStore.getIdentityKeyPair(userId, deviceId);
    if (!identity) {
      throw new HistoryTransferError(
        'This device has no identity key to sign the transfer with',
        HISTORY_TRANSFER_ERROR_CODES.IDENTITY_KEY_MISSING,
      );
    }
    const signature = await signTransferChallenge(
      identity.privKey,
      base64ToBytes(payload.challenge),
    );
    await HistoryTransferService.authorize(
      payload.transferId,
      bytesToBase64(signature),
      bytesToBase64(ephemeral.publicKey),
    );

    await OfflineStorageService.saveHistoryTransfer({
      transferId: payload.transferId,
      userId,
      role: 'dest',
      status: 'approved',
      partnerUserId: status.sourceUserId,
      partnerDeviceId: status.sourceDeviceId,
      myDeviceId: deviceId,
      policy: payload.policy,
      totalBatches: 0,
      currentBatch: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // 5. Derive the transfer key. The source's ephemeral public key comes
    //    from the **server**, not from the pasted code.
    const transferKey = await deriveTransferKeyFor(
      payload.transferId,
      'dest',
      status.sourceEphemeralPubKey,
    );

    // 6. Read, open, import and acknowledge every batch.
    const handled = new Set<number>();
    const importedChatIds = new Set<string>();
    let knownTotal = 0;
    let receivedMessages = 0;
    const deadline = Date.now() + RECEIVE_TIMEOUT_MS;

    for (;;) {
      throwIfCancelled();

      const current = await HistoryTransferService.getStatus(payload.transferId);
      const serverTotal = current.session?.totalBatches ?? 0;
      knownTotal = Math.max(knownTotal, serverTotal);

      for (const row of current.batches) {
        if (handled.has(row.batchSeq)) continue;
        if (row.status !== 'pending') {
          handled.add(row.batchSeq);
          continue;
        }

        const envelope = await HistoryTransferService.getBatch(
          payload.transferId,
          row.batchSeq,
        );
        const batch = await decryptTransferBatch(
          envelope.envelope,
          payload.transferId,
          row.batchSeq,
          transferKey,
        );
        await importHistoryMessages(userId, batch);
        for (const imported of batch.messages) {
          if (imported.chat_id) importedChatIds.add(imported.chat_id);
        }
        await HistoryTransferService.acknowledgeBatch(payload.transferId, row.batchSeq, true);

        handled.add(row.batchSeq);
        receivedMessages += batch.messages.length;
        knownTotal = Math.max(knownTotal, batch.total_batches);

        report({
          phase: 'receiving',
          current: handled.size,
          total: knownTotal,
          messageCount: receivedMessages,
          skipped: 0,
        });
      }

      report({
        phase: 'receiving',
        current: handled.size,
        total: knownTotal,
        messageCount: receivedMessages,
        skipped: 0,
      });

      if (knownTotal > 0 && handled.size >= knownTotal) break;
      // A transfer with nothing to send completes on the source side; the
      // session status is how the destination learns that.
      if (
        current.session?.status === 'completed' &&
        handled.size === current.batches.length
      ) {
        break;
      }
      if (Date.now() > deadline) {
        throw new HistoryTransferError(
          'The source did not send the history in time',
          HISTORY_TRANSFER_ERROR_CODES.TIMEOUT,
        );
      }

      await delay(pollIntervalMs);
    }

    // 7. Close the transfer.
    await HistoryTransferService.complete(payload.transferId);
    await markTransferCompleted(payload.transferId, 'dest');
    forgetTransferEphemeralKey(payload.transferId);

    report({
      phase: 'completed',
      current: handled.size,
      total: knownTotal,
      messageCount: receivedMessages,
      skipped: 0,
    });

    return {
      transferId: payload.transferId,
      totalBatches: knownTotal,
      messageCount: receivedMessages,
      skipped: 0,
      completed: true,
      importedChatIds: Array.from(importedChatIds),
    };
  }

  /**
   * Read the history this device can actually read, and cut it into
   * batches.
   *
   * The **real** chat list decides what is included: a `DIRECT`
   * conversation is a direct chat and everything else (a group, a
   * supergroup, a channel) is a group. The date range filters on the
   * timestamp of the *message*.
   *
   * A body that could not be opened is **left out** and counted. Shipping a
   * placeholder would put a message on the new device that reads like a
   * real one — and the count tells the user exactly how much is missing.
   */
  static async exportHistory(
    userId: string,
    deviceId: number,
    policy: HistoryTransferPolicy,
  ): Promise<{ batches: TransferBatchPayload[]; skipped: number; messageCount: number }> {
    let chats;
    try {
      const response = await api.getChats();
      chats = response.chats ?? [];
    } catch (err) {
      throw new HistoryTransferError(
        err instanceof Error ? err.message : 'The chat list could not be read',
        HISTORY_TRANSFER_ERROR_CODES.EXPORT_FAILED,
      );
    }

    const includeGroups = policy.include_groups ?? true;
    const includeDirect = policy.include_direct ?? true;
    const wanted = chats.filter((chat) =>
      chat.type === 'DIRECT' ? includeDirect : includeGroups,
    );

    const start = policy.date_range?.start
      ? new Date(policy.date_range.start).getTime()
      : null;
    const end = policy.date_range?.end ? new Date(policy.date_range.end).getTime() : null;

    const transferMessages: TransferMessage[] = [];
    let skipped = 0;

    for (const chat of wanted) {
      let rows: any[];
      try {
        rows = await readWholeHistory(chat.id);
      } catch {
        // A chat that cannot be read is left out; the others still travel.
        continue;
      }

      const inRange = rows.filter((message) => {
        const at = new Date(message.created_at).getTime();
        if (Number.isNaN(at)) return false;
        if (start !== null && at < start) return false;
        if (end !== null && at > end) return false;
        return true;
      });
      if (inRange.length === 0) continue;

      // A body this device already opened is taken from the local cache: the
      // Signal message key is single-use, so opening the same message twice
      // fails and would turn a readable body into a placeholder.
      await applyCachedBodies(userId, chat.id, inRange);

      // Open what is still sealed. A message the cache already holds a body
      // for is returned untouched.
      await E2EEService.decryptAll(
        inRange,
        userId,
        deviceId,
        chat.type === 'DIRECT' ? chat.peer_user?.id ?? null : null,
        chat,
      );

      for (const message of inRange) {
        const body = message.content_text;
        if (!isReadableBody(body)) {
          skipped += 1;
          continue;
        }
        transferMessages.push({
          message_id: message.id,
          chat_id: message.chat_id,
          sender_id: message.sender_id,
          type: message.type || 'TEXT',
          content: body,
          timestamp: message.created_at,
          reply_to: message.reply_to_message_id ?? null,
          forwarded_from: message.forwardedFrom?.messageId
            ? {
                message_id: message.forwardedFrom.messageId,
                sender_id: message.forwardedFrom.senderId ?? message.sender_id,
              }
            : null,
        });
      }
    }

    const batches: TransferBatchPayload[] = [];
    for (let i = 0; i < transferMessages.length; i += HISTORY_TRANSFER_BATCH_SIZE) {
      batches.push({
        batch_seq: Math.floor(i / HISTORY_TRANSFER_BATCH_SIZE),
        total_batches: Math.ceil(transferMessages.length / HISTORY_TRANSFER_BATCH_SIZE),
        messages: transferMessages.slice(i, i + HISTORY_TRANSFER_BATCH_SIZE),
      });
    }

    return { batches, skipped, messageCount: transferMessages.length };
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * A body that could not be opened is rendered as a bracketed placeholder.
 *
 * The pattern is the E2EE layer's own: a body that starts with one of
 * those brackets is not a body.
 */
const PLACEHOLDER_PATTERN = /^\[(Encrypted|Unable|Untrusted|No envelope)/;

function isReadableBody(text: string | null | undefined): text is string {
  return typeof text === 'string' && text.length > 0 && !PLACEHOLDER_PATTERN.test(text);
}

/**
 * Read a chat's whole history, page by page.
 *
 * The cursor is the server's own opaque token for "the page before this
 * one" and is handed back verbatim.
 */
async function readWholeHistory(chatId: string): Promise<any[]> {
  const rows: any[] = [];
  let cursor: string | null | undefined;
  const seen = new Set<string>();

  for (;;) {
    const page = await api.getMessagePage(chatId, HISTORY_PAGE_SIZE, cursor);
    const messages = page.messages ?? [];
    for (const message of messages) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      rows.push(message);
    }
    if (!page.has_more || messages.length === 0) break;
    cursor = page.next_cursor ?? null;
    if (!cursor) break;
  }

  return rows;
}

/**
 * Put the bodies this device already opened back into the server's rows.
 *
 * The local cache holds the body of a message whose Signal key has already
 * been spent. Without this the export would try to open it a second time,
 * fail — the key is single-use — and ship the failure as a placeholder.
 */
async function applyCachedBodies(
  userId: string,
  chatId: string,
  rows: any[],
): Promise<void> {
  let cached: Awaited<ReturnType<typeof OfflineStorageService.getLocalMessages>>;
  try {
    cached = await OfflineStorageService.getLocalMessages(userId, chatId);
  } catch {
    return;
  }
  if (!cached || cached.length === 0) return;

  const byId = new Map<string, (typeof cached)[number]>();
  const byCipher = new Map<string, (typeof cached)[number]>();
  for (const row of cached) {
    byId.set(row.id, row);
    if (row.ciphertext_payload) {
      byCipher.set(`${row.sender_id}:${row.ciphertext_payload}`, row);
    }
  }

  for (const row of rows) {
    if (row.content_text) continue;
    const hit =
      byId.get(row.id) ??
      (row.ciphertext_payload
        ? byCipher.get(`${row.sender_id}:${row.ciphertext_payload}`)
        : undefined);
    if (hit && isReadableBody(hit.content_text)) {
      row.content_text = hit.content_text;
    }
  }
}

/**
 * Derive the transfer key of a transfer.
 *
 * Both devices derive the same key from their own ephemeral private key
 * and the peer's ephemeral public key.
 */
async function deriveTransferKeyFor(
  transferId: string,
  role: 'source' | 'dest',
  peerPublicKeyB64: string,
): Promise<Uint8Array> {
  const ephemeral = ephemeralKeys.get(transferId);
  if (!ephemeral) {
    throw new HistoryTransferError(
      'The ephemeral key of this transfer is not available on this device',
      HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    );
  }
  if (!peerPublicKeyB64) {
    throw new HistoryTransferError(
      'The other device has not published its ephemeral key yet',
      HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    );
  }
  const sharedSecret = await computeTransferSharedSecret(
    ephemeral.privateKey,
    base64ToBytes(peerPublicKeyB64),
  );
  return deriveTransferKey(transferId, sharedSecret);
}

/**
 * Wait for the destination to approve.
 *
 * The approval is what carries the destination's ephemeral public key, and
 * the source cannot derive the transfer key without it.
 */
async function waitForApproval(
  transferId: string,
  pollIntervalMs: number,
  control?: HistoryTransferRunControl,
): Promise<string> {
  const deadline = Date.now() + APPROVAL_TIMEOUT_MS;

  for (;;) {
    if (control?.cancelled) {
      throw new HistoryTransferError(
        'The transfer was cancelled',
        HISTORY_TRANSFER_ERROR_CODES.CANCELLED,
      );
    }
    const status = await HistoryTransferService.getStatus(transferId);
    if (status.status === 'cancelled' || status.status === 'expired') {
      throw new HistoryTransferError(
        `The transfer was ${status.status}`,
        HISTORY_TRANSFER_ERROR_CODES.TIMEOUT,
      );
    }
    if (status.status === 'approved' && status.destEphemeralPubKey) {
      return status.destEphemeralPubKey;
    }
    if (Date.now() > deadline) {
      throw new HistoryTransferError(
        'The destination did not approve the transfer in time',
        HISTORY_TRANSFER_ERROR_CODES.TIMEOUT,
      );
    }
    await delay(pollIntervalMs);
  }
}

/**
 * Wait for the destination to acknowledge every batch.
 */
async function waitForAcknowledgements(
  transferId: string,
  totalBatches: number,
  pollIntervalMs: number,
  control: HistoryTransferRunControl | undefined,
  onAcked: (acked: number) => void,
): Promise<void> {
  const deadline = Date.now() + ACK_TIMEOUT_MS;

  for (;;) {
    if (control?.cancelled) {
      throw new HistoryTransferError(
        'The transfer was cancelled',
        HISTORY_TRANSFER_ERROR_CODES.CANCELLED,
      );
    }
    const { batches } = await HistoryTransferService.getBatches(transferId);
    const acked = batches.filter(
      (row) => row.status === 'acknowledged' || row.status === 'failed',
    ).length;
    onAcked(acked);
    if (acked >= totalBatches) return;
    if (Date.now() > deadline) {
      throw new HistoryTransferError(
        'The destination did not acknowledge the batches in time',
        HISTORY_TRANSFER_ERROR_CODES.TIMEOUT,
      );
    }
    await delay(pollIntervalMs);
  }
}

/**
 * Put the messages of an opened batch into the local cache.
 *
 * The bodies are plaintext — they were opened with the transfer key — so
 * the cache holds them the way it holds a body this device opened itself.
 */
async function importHistoryMessages(
  userId: string,
  batch: TransferBatchPayload,
): Promise<void> {
  const messages = batch.messages.map((m) => ({
    id: m.message_id,
    chat_id: m.chat_id,
    sender_id: m.sender_id,
    reply_to_message_id: m.reply_to ?? undefined,
    type: m.type as any,
    content_text: m.content,
    created_at: m.timestamp,
    forwardedFrom: m.forwarded_from
      ? {
          messageId: m.forwarded_from.message_id,
          senderId: m.forwarded_from.sender_id,
        }
      : undefined,
    ciphertext_payload: undefined,
    is_deleted: false,
    is_edited: false,
    is_pinned: false,
    status: 'READ' as const,
  }));

  // The cache refuses a write to a chat that was read before the last
  // sign-out and has not been read since: the body of a message that was
  // being decrypted when the user left must not come back. A **transfer** is
  // a deliberate action in the session that is running now — the user asked
  // for these bodies to land on this device — so the chats it writes to are
  // open in this session, exactly like the chat a message is sent to (see
  // `markChatRead` before the optimistic save in `AppContext.sendMessage`).
  for (const chatId of new Set(messages.map((m) => m.chat_id).filter(Boolean))) {
    OfflineStorageService.markChatRead(userId, chatId);
  }

  await OfflineStorageService.saveMessagesLocally(userId, messages as any);
}

/** Mark a transfer as finished in the local bookkeeping. */
async function markTransferCompleted(
  transferId: string,
  role: 'source' | 'dest',
): Promise<void> {
  const record = await OfflineStorageService.getHistoryTransfer(transferId);
  if (!record) return;
  const next: HistoryTransferRecord = {
    ...record,
    role,
    status: 'completed',
    updatedAt: new Date().toISOString(),
  };
  await OfflineStorageService.saveHistoryTransfer(next);
}

export default HistoryTransferService;
