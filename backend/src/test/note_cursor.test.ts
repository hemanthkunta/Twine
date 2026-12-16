import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=mkdtempSync(join(tmpdir(),'twine-cursor-'));
process.env.DB_PATH=join(root,'cursor.db');
process.env.NODE_ENV='test';
try {
    const {db,initDatabase}=await import('../db/index.js');
    initDatabase();
    const {noteCursor}=await import('../ws/handlers/noteCursor.js');
    const {PresenceService}=await import('../services/presence.service.js');
    const sent:unknown[]=[];
    PresenceService.broadcastToUsers=(ids,frame)=>{sent.push([ids,frame.payload]);};
    db.exec("INSERT INTO users(id,display_name) VALUES ('note1','One'),('note2','Two'); INSERT INTO chats(id,type) VALUES('room','GROUP'); INSERT INTO chat_members(id,chat_id,user_id,role) VALUES('a','room','note1','OWNER'),('b','room','note2','MEMBER')");
    const data={chat_id:'room',offset:15,name:'fake',text:'private'};
    const socket={};
    await noteCursor(socket,'note1',data);
    await noteCursor(socket,'note1',data);
    await noteCursor({},'other',data);
    await noteCursor({},'note1',{...data,offset:1001});
    db.exec("DELETE FROM chat_members WHERE id='b'");
    await noteCursor({},'note1',data);
    assert.deepEqual(sent,[[['note2'],{chat_id:'room',offset:15,name:'One',user_id:'note1'}]]);
    db.close();
    console.log('PASS member-only cursor, throttling, no text, no spoofing, removal');
} catch(e) { console.error(e); process.exitCode=1; }
finally { rmSync(root,{recursive:true,force:true}); }
process.exit(process.exitCode??0);
