import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

// Legacy text, search and media checks need their own unsealed conversation.
// Never change encryption on an existing room or use a deployment database.
export function legacyRoom(first: string, second: string, sealedDirect: string) {
    if (process.env.NODE_ENV !== 'test' || !process.env.DB_PATH) {
        throw Error('Set NODE_ENV=test and share a fresh DB_PATH with the test server');
    }
    const db = new DatabaseSync(process.env.DB_PATH);
    const id = 'legacy_' + randomUUID();
    try {
        db.exec('BEGIN IMMEDIATE');
        const direct = db.prepare("SELECT is_e2ee FROM chats WHERE id=? AND type='DIRECT'").get(sealedDirect);
        if (direct?.is_e2ee !== 1) throw Error('New direct chats must be encrypted');
        db.prepare("INSERT INTO chats(id,type,creator_id,is_e2ee) VALUES(?,'GROUP',?,0)").run(id,first);
        const add = db.prepare("INSERT INTO chat_members(id,chat_id,user_id,role) VALUES(?,?,?,?)");
        add.run(randomUUID(),id,first,'OWNER');
        add.run(randomUUID(),id,second,'MEMBER');
        db.exec('COMMIT');
        return id;
    } finally { db.close(); }
}
