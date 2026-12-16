import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {WebSocket} from 'ws';
process.env.NODE_ENV='test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const dir=mkdtempSync(join(tmpdir(),'twine-room-test-'));
process.env.DB_PATH=join(dir,'room.db');
delete process.env.DB_BACKUP_DIR;
delete process.env.TWINE_ENCRYPTED_BACKUPS;
const {db,initDatabase}=await import('../db/index.js');
const {signalRoom}=await import('../ws/groupRoom.js');
class Participant extends EventEmitter {
    readyState = 1;
    events:any[]=[];
    send(data:string) { this.events.push(JSON.parse(data).payload); }
    constructor(public id:string){super();}
    signal(fields:object){return signalRoom(this as unknown as WebSocket,this.id,{chat:'room-test',...fields});}
}
try {
    initDatabase();
    const users=Array.from({length:9},(_,i)=>new Participant('member'+i));
    for (const user of users) db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(user.id,user.id);
    db.prepare("INSERT INTO chats(id,type,creator_id) VALUES('room-test','GROUP','member0')").run();
    for (const [i,user] of users.entries()) {
        db.prepare("INSERT INTO chat_members(id,chat_id,user_id,role) VALUES(?,'room-test',?,'MEMBER')").run(user.id,user.id);
        await user.signal({action:'join'});
        if(i<8) assert.deepEqual(user.events[0].peers,users.slice(0,i).map(p=>p.id));
        else assert.match(user.events[0].error,/eight/);
    }
    for (const a of users.slice(0,8)) for (const b of users.slice(0,8)) {
        if(a===b) continue;
        await a.signal({target:b.id,description:{type:'offer',sdp:'local-test'}});
        assert.equal(b.events.at(-1).from,a.id);
    }
    users[3].emit('close');
    await users[8].signal({action:'join'});
    assert.equal(users[8].events.at(-1).peers.length,7);
    assert.ok(!users[8].events.at(-1).peers.includes(users[3].id));
    console.log('PASS eight participants, 56 directed signaling paths, ninth refused and vacated seat reused');
} catch(error) { console.error(error); process.exitCode=1; }
finally {
    db.close();
    rmSync(dir,{recursive:true,force:true});
    process.exit(process.exitCode ?? 0);
}
