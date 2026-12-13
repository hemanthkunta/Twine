import type { WebSocket } from 'ws';
import { db } from '../db/index.js';
import { BlockService } from '../services/block.service.js';
import { createFrame, safeSend } from './handlers/frameUtils.js';

// Room signalling is local to one gateway. Media flows between consenting peers.
const rooms = new Map<string, Map<string, WebSocket>>();
const joined = new Map<WebSocket, { chat: string; user: string; close: () => void }>();

function send(socket: WebSocket, chat: string, event: object) {
    safeSend(socket, createFrame('room:event', { chat, ...event }));
}

function leave(socket: WebSocket) {
    const record = joined.get(socket);
    if (!record) return;
    const { chat, user, close } = record;
    socket.off('close', close);
    joined.delete(socket);
    const room = rooms.get(chat);
    room?.delete(user);
    room?.forEach(peer => send(peer, chat, { left: user }));
    if (!room?.size) rooms.delete(chat);
}

function eligible(chat: string, user: string) {
    return db.prepare(`SELECT 1 FROM chat_members m JOIN chats c ON c.id=m.chat_id
        WHERE m.chat_id=? AND m.user_id=? AND c.type IN ('GROUP','SUPERGROUP')`).get(chat, user);
}

export function refreshRoom(chat: string) {
    rooms.get(chat)?.forEach((socket, user) => {
        if (!eligible(chat, user)) {
            send(socket, chat, { error: 'Membership ended' });
            leave(socket);
        }
    });
}

export function signalRoom(socket: WebSocket, user: string, payload: any) {
    const chat = payload?.chat;
    if (typeof chat !== 'string') return;
    if (payload.action === 'leave') {
        if (joined.get(socket)?.chat === chat) leave(socket);
        return;
    }
    if (!eligible(chat, user)) return send(socket, chat, { error: 'Group membership required' });
    const room = rooms.get(chat) ?? new Map<string, WebSocket>();
    if (payload.action === 'join') {
        if (room.has(user) || joined.has(socket)) return send(socket, chat, { error: 'Already in a room' });
        if (room.size >= 4) return send(socket, chat, { error: 'All four places are taken' });
        const peers = [...room.keys()];
        if (peers.some(id => BlockService.isBlocked(id, user))) return send(socket, chat, { error: 'Room unavailable' });
        room.set(user, socket);
        rooms.set(chat, room);
        const close = () => leave(socket);
        joined.set(socket, { chat, user, close });
        socket.once('close', close);
        send(socket, chat, { peers });
        return;
    }
    if (room.get(user) !== socket || payload.target === user) return;
    const target = room.get(payload.target);
    if (!target || !eligible(chat, payload.target) || BlockService.isBlocked(user, payload.target)) return;
    if (payload.candidate || ['offer', 'answer'].includes(payload.description?.type)) {
        send(target, chat, { from: user, description: payload.description, candidate: payload.candidate });
    }
}
