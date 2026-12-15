import { MeshPacket, MeshPeer, LoRaDeviceConfig } from '../types/index';
import { offlineStorage } from './storage';
import { CryptoService } from './crypto';
import { wsClient } from './ws';

type MeshPacketListener = (packet: MeshPacket) => void;
type PeerUpdateListener = (peers: MeshPeer[]) => void;

/**
 * Whether a packet can actually reach another device.
 *
 * Twine has no BLE packet channel and no Meshtastic serial protocol. The
 * browser APIs the service calls (Web Bluetooth, Web Serial) are real, and
 * what they can prove is reported as-is — but a packet is never presented as
 * having been relayed, and no peer is ever invented.
 */
export const MESH_TRANSPORT_AVAILABLE = false;

/** What a Bluetooth LE scan really established. */
export type MeshScanOutcome =
    | { status: 'unsupported'; reason: string }
    | { status: 'cancelled'; reason: string }
    | { status: 'no-transport'; deviceName: string };

/** What a serial pairing really established. */
export type LoRaConnectOutcome =
    | { status: 'unsupported'; reason: string }
    | { status: 'cancelled'; reason: string }
    | { status: 'port-open'; portName: string };

class MeshTransportService {
  private peers: Map<string, MeshPeer> = new Map();
  private packetListeners: Set<MeshPacketListener> = new Set();
  private peerListeners: Set<PeerUpdateListener> = new Set();
  private packetCache: Set<string> = new Set(); // LRU packet deduplication set
  private isScanning = false;
  private loraConfig: LoRaDeviceConfig = {
    baudRate: 115200,
    frequencyMHz: 915.0,
    channelName: 'LongFast-Primary',
    txPower: 22,
    isConnected: false,
  };

  // Get currently active connected peers
  getPeers(): MeshPeer[] {
    return Array.from(this.peers.values());
  }

  getLoRaConfig(): LoRaDeviceConfig {
    return this.loraConfig;
  }

  // Subscribe to received mesh packets
  onPacket(listener: MeshPacketListener): () => void {
    this.packetListeners.add(listener);
    return () => this.packetListeners.delete(listener);
  }

  // Subscribe to peer discovery updates
  onPeersUpdated(listener: PeerUpdateListener): () => void {
    this.peerListeners.add(listener);
    return () => this.peerListeners.delete(listener);
  }

  private notifyPeers() {
    const list = this.getPeers();
    this.peerListeners.forEach((fn) => fn(list));
  }

  // --- Web Bluetooth LE Scanning ---
  /**
   * Ask the browser for a Bluetooth LE device.
   *
   * The browser can show its device picker, and the user can pick a device.
   * What that proves is *not* that the device is a mesh peer: Twine has no
   * BLE packet channel, so there is no way to exchange a message with it.
   * The outcome says exactly what happened and no peer is invented.
   */
  async scanBluetoothLE(): Promise<MeshScanOutcome> {
    this.isScanning = true;
    try {
      if (!('bluetooth' in navigator)) {
        this.isScanning = false;
        return {
          status: 'unsupported',
          reason: 'This browser does not offer the Web Bluetooth API.',
        };
      }

      const device = await (navigator as any).bluetooth.requestDevice({
        filters: [{ namePrefix: 'Aerogram' }, { services: ['battery_service', 0x180D] }],
        optionalServices: [0x180D],
      });

      this.isScanning = false;
      return {
        status: 'no-transport',
        deviceName: device.name || 'Unnamed Bluetooth device',
      };
    } catch (e) {
      this.isScanning = false;
      return {
        status: 'cancelled',
        reason:
          e instanceof Error ? e.message : 'The device picker was dismissed.',
      };
    }
  }

  // --- LoRa Web Serial Bridge Connector ---
  /**
   * Open a serial port for a LoRa board.
   *
   * Web Serial can open a real port, and the port stays open — that part is
   * true. What is *not* true is that Twine speaks the Meshtastic packet
   * protocol over it, so no message is ever exchanged through the port.
   */
  async connectLoRaSerial(): Promise<LoRaConnectOutcome> {
    try {
      if (!('serial' in navigator)) {
        return {
          status: 'unsupported',
          reason: 'This browser does not offer the Web Serial API.',
        };
      }

      const port = await (navigator as any).serial.requestPort();
      await port.open({ baudRate: this.loraConfig.baudRate });
      this.loraConfig = {
        ...this.loraConfig,
        portName: 'Serial port',
        isConnected: true,
      };
      this.notifyPeers();
      return { status: 'port-open', portName: 'Serial port' };
    } catch (e) {
      return {
        status: 'cancelled',
        reason:
          e instanceof Error ? e.message : 'The port picker was dismissed.',
      };
    }
  }

  disconnectLoRa() {
    this.loraConfig = {
      ...this.loraConfig,
      isConnected: false,
    };
    this.notifyPeers();
  }

  // --- Broadcast Packet over Mesh ---
  async broadcastMessage(chatId: string, content: string, senderName: string): Promise<MeshPacket> {
    const { ciphertext, nonce } = await CryptoService.encrypt(content);
    const packetId = `pkt_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const packet: MeshPacket = {
      packet_id: packetId,
      sender_pubkey: CryptoService.getPublicKey(),
      sender_name: senderName,
      chat_id: chatId,
      hop_count: 0,
      max_hops: 5,
      payload_ciphertext: ciphertext,
      nonce,
      timestamp: Date.now(),
    };

    // Cache to prevent self-looping
    this.packetCache.add(packetId);
    await offlineStorage.cacheMeshPacket(packet);

    // Relay to all active peers
    this.relayPacket(packet);

    return packet;
  }

  // --- Ingest and Relay Packet (with deduplication & TTL hop count) ---
  async receivePacket(packet: MeshPacket): Promise<boolean> {
    // 1. Deduplication Check
    if (this.packetCache.has(packet.packet_id)) {
      return false; // Drop duplicate
    }
    const existsInDb = await offlineStorage.hasMeshPacket(packet.packet_id);
    if (existsInDb) {
      this.packetCache.add(packet.packet_id);
      return false; // Drop duplicate
    }

    // 2. TTL Hop Count Check
    if (packet.hop_count >= packet.max_hops) {
      console.log(`[Mesh Drop] Packet ${packet.packet_id} exceeded max hops (${packet.max_hops})`);
      return false;
    }

    // Cache packet
    this.packetCache.add(packet.packet_id);
    await offlineStorage.cacheMeshPacket(packet);

    // 3. Notify application listeners
    this.packetListeners.forEach((fn) => fn(packet));

    // 4. Relay forward with incremented hop count
    const relayedPacket: MeshPacket = {
      ...packet,
      hop_count: packet.hop_count + 1,
    };

    this.relayPacket(relayedPacket);
    return true;
  }

  /**
   * Hand a packet to the radio.
   *
   * There is no radio transport, so the packet stays on this device. The
   * log says so rather than pretending a neighbour received it.
   */
  private relayPacket(packet: MeshPacket) {
    console.log(
      `[Mesh] Packet ${packet.packet_id} (hop ${packet.hop_count}/${packet.max_hops}) was not relayed: no radio transport is implemented.`
    );
  }

  // --- Auto-Flush Outbox Queue on Reconnect ---
  async flushOutbox(): Promise<number> {
    const owner = wsClient.sendOwner;
    if (!owner) return 0;
    const queue = await offlineStorage.getOutbox();
    if (queue.length === 0) return 0;

    let flushed = 0;
    for (const item of queue) {
      try {
        if (owner !== wsClient.sendOwner) break;
        if (item.owner !== owner || !item.request_id) continue;
        const ref = {temp_id:item.id, chat_id:item.chat_id, request_id:item.request_id};
        if (item.submitted) {
          wsClient.send('chat:send_status',ref);
          continue;
        }
        if (!item.ciphertext_payload && item.is_plaintext !== true) continue;
        if (!await offlineStorage.updateOutbox(item.id,owner,item.request_id,'claim')) continue;
        // Only release when we know send was never called. Once handed to
        // the socket, even a thrown error can leave delivery uncertain.
        if (owner !== wsClient.sendOwner) {
          await offlineStorage.updateOutbox(item.id,owner,item.request_id,'unsent');
          break;
        }
        wsClient.send('chat:send_message', {
          ...ref,
          content: item.ciphertext_payload ? '' : item.content,
          ciphertext_payload: item.ciphertext_payload,
          type: item.type || 'TEXT',
          reply_to_id: item.reply_to_id,
          media_url: item.media_url,
          media_metadata: item.media_metadata,
        });
        flushed++;
      } catch (err) {
        console.error('Failed to flush outbox item', item.id, err);
        break;
      }
    }

    return flushed;
  }
}

export const meshService = new MeshTransportService();
