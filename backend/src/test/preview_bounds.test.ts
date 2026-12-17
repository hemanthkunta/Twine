// Keep all DNS and HTTPS activity inside this test process.
import {strict as assert} from 'node:assert';
import {mock} from 'node:test';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import dns from 'node:dns/promises';
import https from 'node:https';
import {LinkPreviewService} from '../services/LinkPreviewService.js';

const destination = '93.184.216.34';
let addresses = [destination];
let requests: any[] = [];
let stream: PassThrough;
const lookup = mock.method(dns,'lookup',async () => addresses.map(address => ({address,family:4})));
mock.method(https,'get',(options:any, reply:any) => {
    requests.push(options);
    const request = new EventEmitter();
    const response = Object.assign(new PassThrough(), {
        statusCode:options.path==='/redirect' ? 302 : 200,
        headers:{'content-type':'text/html', ...(
            options.path==='/large' ? {'content-length':'524289'} :
            options.path==='/compressed' ? {'content-encoding':'gzip'} : {}
        )},
    });
    stream = response;
    options.signal.addEventListener('abort',()=> {
        response.destroy();
        request.emit('error',Error('timeout'));
    },{once:true});
    queueMicrotask(()=>{
        reply(response);
        if (response.destroyed || options.path==='/stall') return;
        if (options.path==='/chunked') {
            response.write(Buffer.alloc(512*1024));
            response.end('!');
        } else response.end('<title>Example</title>');
    });
    return request;
});
syncBuiltinESMExports();
const preview=(path:string)=>LinkPreviewService.fetchPreview('https://fixture.example/'+path);
try {
    assert.equal((await preview('ok'))?.title,'Example');
    assert.equal(lookup.mock.callCount(),1);
    assert.equal(requests[0].hostname,destination);
    assert.equal(requests[0].servername,'fixture.example');
    assert.equal(requests[0].headers.Host,'fixture.example');
    addresses = [destination,'127.0.0.1'];
    assert.equal(await preview('changed'),null);
    assert.equal(requests.length,1);
    addresses = [destination];
    for(const path of ['large','compressed','chunked','redirect']){
        assert.equal(await preview(path),null);
        assert.ok(stream!.destroyed);
    }
    assert.equal(requests.length,5);
    // Use the real deadline while keeping the test process alive.
    const hold = setTimeout(()=>{},12000);
    try {
        const start=Date.now();
        assert.equal(await preview('stall'),null);
        assert.ok(Date.now()-start<11000);
        assert.ok(requests.at(-1).signal.aborted && stream!.destroyed);
    } finally { clearTimeout(hold); }
    console.log('PASS preview DNS pinning, changed addresses, compressed, oversized, chunked, redirect and stalled responses');
} finally {
    mock.restoreAll();
    syncBuiltinESMExports();
}
