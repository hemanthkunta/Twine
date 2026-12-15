import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRollout } from './check-rollout.mjs';

test('rollout requires healthy API and exact browser files', async t => {
  const dir = await mkdtemp(join(tmpdir(),'twine-rollout-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const html = '<script src="/assets/app-x.js"></script><link href="/assets/app.css">';
  await mkdir(join(dir,'assets'));
  await writeFile(join(dir,'index.html'),html);
  await writeFile(join(dir,'assets/app-x.js'),'app');
  await writeFile(join(dir,'assets/app.css'),'css');
  const fixtures = {
    '/api/health': ['{"status":"ok"}'],
    '/api/ready': ['{"status":"ready","database":"connected"}'],
    '/api/auth/demo-users': ['', {status:403}],
    '/': [html], '/assets/app-x.js': ['app'], '/assets/app.css': ['css']
  };
  const run = overrides => checkRollout('https://example.invalid',dir,(url,options) => {
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    return new Response(...(overrides[url.pathname] ?? fixtures[url.pathname]));
  });
  await run({});
  await assert.rejects(run({'/':['old shell']}), /Release mismatch/);
  await assert.rejects(run({'/assets/app-x.js':['old script']}), /Release mismatch/);
  await assert.rejects(run({'/assets/app.css':['old style']}), /Release mismatch/);
  await assert.rejects(run({'/api/ready':['', {status:503}]}), /503/);
  await assert.rejects(run({'/api/ready':['{"status":"ready"}']}), /Database/);
  await assert.rejects(run({'/api/auth/demo-users':['[]']}), /HTTP 200/);
  for (const path of ['/','/assets/app-x.js','/assets/app.css']) {
    await assert.rejects(run({[path]:['stale']}), /Release mismatch/);
  }
});
