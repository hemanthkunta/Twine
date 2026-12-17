import {readFileSync, readdirSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
const root = new URL('../client/dist/',import.meta.url);
const html = readFileSync(new URL('index.html',root),'utf8');
const entry = [...html.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.js)"/g)].map(m=>m[1]);
if (!entry.length) throw Error('No JS entry found');
const gzip = entry.reduce((n,f)=>n+gzipSync(readFileSync(new URL(f,root))).length,0);
console.log('Initial HTML JS including module preloads, gzip bytes',gzip);
if (gzip > 310000) throw Error('Initial JS exceeds the 310 kB transfer budget');
for (const f of readdirSync(new URL('assets/',root)).filter(f=>f.endsWith('.js'))) {
    if (readFileSync(new URL('assets/'+f,root)).length > 500000) throw Error('Chunk over 500 kB: '+f);
}
