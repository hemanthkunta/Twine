import { EventEmitter } from 'node:events';
import { Redis, type RedisOptions } from 'ioredis';

export interface ClusterEvent<P = unknown> {
  channel: string;
  senderNodeId: string;
  type: string;
  payload: P;
  timestamp: number;
}

type EventListener<P = unknown> = (event: ClusterEvent<P>) => void;

/**
 * PubSubClusterBroker
 * 
 * Enables multi-node horizontal scaling for WebSocket gateways and real-time event distribution.
 * In a multi-replica deployment (Kubernetes / ECS / Nomad), nodes publish events across the cluster
 * so any user connected to Pod A receives messages sent from Pod B.
 * 
 * Supports both high-speed local In-Memory clustering and Redis Pub/Sub cluster adapters.
 */
export class PubSubClusterBroker {
  private static instance: PubSubClusterBroker;
  private nodeId: string;
  private emitter: EventEmitter;
  private subscriptions: Map<string, Set<EventListener>>;
  private publisher?: Redis;
  private subscriber?: Redis;
  private topic = '';

  get connectedForPresence() { return !!this.publisher; }
  get readyForDelivery() { return this.publisher?.status==='ready' && this.subscriber?.status==='ready'; }

  // Reserve one attempt before checking a factor. A lost worker costs one
  // attempt, and its short lease cannot authorize a later completion.
  async loginChallenge(id:string, action:'create'|'claim'|'release'|'consume', value:string, ttl=0) {
    if (!this.publisher || this.publisher.status!=='ready') throw Error('Challenge store unavailable');
    if (!/^[a-f0-9-]{36}$/.test(id)) return null;
    const prefix = this.topic+':{factor-'+id+'}';
    const result = await this.publisher.eval(`
      if ARGV[1]=='create' then
        if redis.call('EXISTS',KEYS[1])==1 then return nil end
        redis.call('HSET',KEYS[1],'body',ARGV[2],'attempts',0)
        redis.call('PEXPIRE',KEYS[1],ARGV[3])
        return 'ok'
      end
      local body=redis.call('HGET',KEYS[1],'body')
      if not body then return nil end
      if ARGV[1]=='claim' then
        if redis.call('EXISTS',KEYS[2])==1 then return nil end
        local attempts=redis.call('HINCRBY',KEYS[1],'attempts',1)
        if attempts>tonumber(cjson.decode(body).maxAttempts) then
          redis.call('DEL',KEYS[1])
          return nil
        end
        redis.call('SET',KEYS[2],ARGV[2],'PX',30000)
        return cjson.encode({body=body,attempts=attempts})
      end
      if redis.call('GET',KEYS[2])~=ARGV[2] then return nil end
      redis.call('DEL',KEYS[2])
      if ARGV[1]=='consume' then redis.call('DEL',KEYS[1]) end
      return 'ok'
    `,2,prefix+':state',prefix+':lease',action,value,ttl);
    return typeof result==='string' ? result : null;
  }

  // The sorted set enforces one cluster-wide limit. Keep public request IDs
  // and hashed polling secrets off the delivery pub/sub channel.
  async deviceLink(action:'start'|'approve'|'poll',id:string,value:string,extra='',session='') {
    if (!this.publisher || this.publisher.status !== 'ready') throw Error('Pairing unavailable');
    if (!/^[a-f0-9]{48}$/.test(id)) return 'gone';
    const prefix = this.topic+':{links}:';
    const result = await this.publisher.eval(`
      local t=redis.call('TIME')
      local now=t[1]*1000+math.floor(t[2]/1000)
      local function discard()
        redis.call('DEL',KEYS[1])
        redis.call('ZREM',KEYS[2],ARGV[2])
      end
      if ARGV[1]=='start' then
        redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf',now)
        if redis.call('ZCARD',KEYS[2])>=500 or redis.call('EXISTS',KEYS[1])==1 then return 'full' end
        redis.call('HSET',KEYS[1],'hash',ARGV[3],'number',ARGV[4])
        redis.call('PEXPIRE',KEYS[1],90000)
        redis.call('ZADD',KEYS[2],now+90000,ARGV[2])
        redis.call('PEXPIRE',KEYS[2],91000)
        return 'started'
      end
      local row=redis.call('HMGET',KEYS[1],'hash','number','user','session')
      if not row[1] then return 'gone' end
      if ARGV[1]=='approve' then
        if row[3] then return 'gone' end
        if row[2]~=ARGV[3] then discard() return 'wrong' end
        redis.call('HSET',KEYS[1],'user',ARGV[4],'session',ARGV[5])
        redis.call('HDEL',KEYS[1],'number')
        return 'approved'
      end
      if row[1]~=ARGV[3] then return 'gone' end
      if not row[3] or not row[4] then return 'pending' end
      discard()
      return cjson.encode({user=row[3],session=row[4]})
    `,2,prefix+id,prefix+'index',action,id,value,extra,session);
    return String(result);
  }

  // One renewable lease per gateway holding at least one local connection.
  // The index contains the last expiry of each account. A sweep and a fresh
  // heartbeat race safely because both recalculate the result inside Redis.
  async presenceTransition(user:string, action:'join'|'leave'|'sweep', ttlMs=45000, devices:number[]=[]) {
    if (!this.publisher) throw Error('Cluster broker is disconnected');
    // Older Redis versions disallow writes after TIME inside a script.
    const [seconds,micros] = await this.publisher.time();
    const now = Number(seconds)*1000+Math.floor(Number(micros)/1000);
    const result = await this.publisher.eval(`
      local now=tonumber(ARGV[5])
      local before=redis.call('ZSCORE',KEYS[2],ARGV[1])
      redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
      if ARGV[3]=='join' then
        redis.call('ZADD',KEYS[1],now+tonumber(ARGV[4]),ARGV[2])
        redis.call('SET',KEYS[3],ARGV[6],'PX',ARGV[4])
        redis.call('PEXPIRE',KEYS[1],tonumber(ARGV[4])*2)
      elseif ARGV[3]=='leave' then
        redis.call('ZREM',KEYS[1],ARGV[2])
        redis.call('DEL',KEYS[3])
      end
      local last=redis.call('ZREVRANGE',KEYS[1],0,0,'WITHSCORES')
      if #last>0 then
        redis.call('ZADD',KEYS[2],last[2],ARGV[1])
        if not before then return 1 end
      else
        redis.call('ZREM',KEYS[2],ARGV[1])
        if before then return -1 end
      end
      return 0`,3,this.topic+':user:'+user,this.topic+':presence',this.topic+':devices:'+user+':'+this.nodeId,
      user,this.nodeId,action,ttlMs,now,JSON.stringify(devices));
    return result === 1 ? true : result === -1 ? false : undefined;
  }

  async connectedDevices(user:string): Promise<number[]> {
    if (!this.publisher) return [];
    const nodes = await this.publisher.zrange(this.topic+':user:'+user,0,-1);
    if (!nodes.length) return [];
    const records = await this.publisher.mget(...nodes.map(node=>this.topic+':devices:'+user+':'+node));
    return records.flatMap(record=>record ? JSON.parse(record) : []).filter(Number.isSafeInteger);
  }

  async onlineAmong(users:string[]) {
    const online = new Set<string>();
    if (!this.publisher || !users.length) return online;
    const pipeline = this.publisher.pipeline().time();
    for (const user of users) pipeline.zscore(this.topic+':presence',user);
    const results = await pipeline.exec();
    if (!results || results[0][0]) return online;
    const [seconds,micros] = results[0][1] as string[];
    const now = Number(seconds)*1000+Math.floor(Number(micros)/1000);
    users.forEach((id,i)=>{
      if (Number(results[i+1][1])>now) online.add(id);
    });
    return online;
  }

  async expiredPresence(): Promise<string[]> {
    if (!this.publisher) return [];
    const [seconds,micros] = await this.publisher.time();
    return this.publisher.zrangebyscore(this.topic+':presence','-inf',
      Number(seconds)*1000+Math.floor(Number(micros)/1000),'LIMIT',0,250);
  }

  async connect(options: RedisOptions, namespace: string): Promise<void> {
    if (this.publisher) throw Error('Cluster broker already connected');
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(namespace)) throw Error('Invalid cluster namespace');
    this.topic = 'twine:gateway:' + namespace;
    const publisher = new Redis({ ...options, lazyConnect: true, enableOfflineQueue: false });
    const subscriber = publisher.duplicate();
    this.publisher = publisher;
    this.subscriber = subscriber;
    for (const peer of [publisher, subscriber]) {
      let warned = false;
      peer.on('error', () => {
        if (!warned) console.warn('Gateway Redis connection unavailable');
        warned=true;
      });
      peer.on('ready',()=>{ warned=false; });
    }
    subscriber.on('message', (topic, body) => {
      if (topic !== this.topic) return;
      try {
        const event: ClusterEvent = JSON.parse(body);
        if (event.senderNodeId !== this.nodeId && event.channel === 'delivery') {
          this.emitter.emit('delivery', event);
        }
      } catch { console.warn('Unable to deliver cluster frame'); }
    });
    try {
      await Promise.all([publisher.connect(), subscriber.connect()]);
      await subscriber.subscribe(this.topic);
      publisher.on('ready',()=>this.emitter.emit('publisher-restored'));
    } catch (error) {
      this.disconnect();
      throw error;
    }
  }

  onPublisherRestored(listener:()=>void) {
    this.emitter.on('publisher-restored',listener);
    return ()=>this.emitter.off('publisher-restored',listener);
  }

  disconnect(): void {
    this.subscriber?.disconnect();
    this.publisher?.disconnect();
    this.subscriber = this.publisher = undefined;
  }

  constructor() {
    this.nodeId = `node_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(1000);
    this.subscriptions = new Map();
  }

  static getInstance(): PubSubClusterBroker {
    if (!PubSubClusterBroker.instance) {
      PubSubClusterBroker.instance = new PubSubClusterBroker();
    }
    return PubSubClusterBroker.instance;
  }

  getNodeId(): string {
    return this.nodeId;
  }

  /**
   * Publish an event to the distributed cluster channel
   */
  publish(channel: string, type: string, payload: unknown): void {
    const event: ClusterEvent<unknown> = {
      channel,
      senderNodeId: this.nodeId,
      type,
      payload,
      timestamp: Date.now(),
    };

    // 1. In-process dispatch
    this.emitter.emit(channel, event);

    if (this.publisher && channel === 'delivery') {
      this.publisher.publish(this.topic, JSON.stringify(event))
        .catch(() => console.warn('Gateway publish failed. Local delivery continues.'));
    }
  }

  /**
   * Subscribe to a cluster channel
   */
  subscribe<P = unknown>(channel: string, listener: EventListener<P>): () => void {
    if (!this.subscriptions.has(channel)) {
      this.subscriptions.set(channel, new Set());
    }
    this.subscriptions.get(channel)!.add(listener as EventListener);
    this.emitter.on(channel, listener as EventListener);

    return () => {
      this.unsubscribe(channel, listener as EventListener);
    };
  }

  /**
   * Unsubscribe from a cluster channel
   */
  unsubscribe(channel: string, listener: EventListener): void {
    const set = this.subscriptions.get(channel);
    if (set) {
      set.delete(listener);
      if (set.size === 0) {
        this.subscriptions.delete(channel);
      }
    }
    this.emitter.removeListener(channel, listener);
  }

  /**
   * Publish to specific user across any cluster node
   */
  publishToUser<P = unknown>(userId: string, type: string, payload: P): void {
    this.publish(`user:${userId}`, type, payload);
  }

  /**
   * Publish to specific chat channel across any cluster node
   */
  publishToChat<P = unknown>(chatId: string, type: string, payload: P): void {
    this.publish(`chat:${chatId}`, type, payload);
  }
}

export const clusterBroker = PubSubClusterBroker.getInstance();
