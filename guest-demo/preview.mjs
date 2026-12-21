import worker from './index.js';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
const db=new DatabaseSync(':memory:');
db.exec(readFileSync('drizzle/0000_pilot.sql','utf8'));
export const DB={prepare:q=>({bind:(...args)=>{const stmt=db.prepare(q);return {first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),run:()=>({meta:stmt.run(...args)})}}}),batch:items=>items.map(s=>s.run())};
if(process.argv[1]?.endsWith('preview.mjs'))createServer(async(req,res)=>{
 let body='';for await(const c of req)body+=c;
 const url=(req.headers.origin||'http://localhost')+req.url;
 const r=await worker.fetch(new Request(url,{method:req.method,headers:req.headers,body:body||undefined}),{DB});
 res.writeHead(r.status,Object.fromEntries(r.headers));res.end(await r.text());
}).listen(Number(process.env.PORT||(process.argv.includes('--port')?process.argv[process.argv.indexOf('--port')+1]:5173)),'0.0.0.0');
