import {it, expect, vi} from 'vitest';
import {wsClient} from '../src/services/ws';

function connection() {
  const Client = wsClient.constructor as new () => typeof wsClient;
  const client = new Client();
  const socket = {readyState:WebSocket.OPEN,send:vi.fn()};
  Object.assign(client,{owner:'alice',socket,isConnected:true,isAuthenticated:true,replayAcks:true});
  const receive = (type:string, replay_id = 'replay_12345678-1234-1234-1234-123456789abc') =>
    client['handleFrame']({seq:1,type,payload:{replay_id},timestamp:Date.now()});
  return {client,socket,receive};
}

it.each([['chat:new_message','message'],['chat:receipt_update','receipt']])(
  'acknowledges %s only after local acceptance', async (type,phase) => {
    const {client,socket,receive} = connection();
    client.on(type,()=>false);
    await receive(type);
    expect(socket.send).not.toHaveBeenCalled();
    client.on(type,async()=>true);
    await receive(type,'replay_invalid');
    expect(socket.send).not.toHaveBeenCalled();
    await receive(type);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({type:'chat:replay_ack',
      payload:{phase,replay_id:'replay_12345678-1234-1234-1234-123456789abc'}});
    Object.assign(client,{replayAcks:false});
    await receive(type);
    expect(socket.send).toHaveBeenCalledTimes(1);
  });

it('never acknowledges delayed work under another account', async()=>{
  const {client,socket,receive} = connection();
  client.on('chat:new_message',async()=>true);
  const pending = receive('chat:new_message');
  Object.assign(client,{owner:'bob'});
  await pending;
  expect(socket.send).not.toHaveBeenCalled();
});
