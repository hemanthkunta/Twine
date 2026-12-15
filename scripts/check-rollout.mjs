import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export async function checkRollout(origin, dir, request = fetch) {
  async function get(path, status = 200) {
    const response = await request(new URL(path, origin), {
      signal: AbortSignal.timeout(10000), redirect: 'error', cache: 'no-store'
    });
    if (response.status !== status) {
      await response.body?.cancel();
      throw Error(path + ' returned HTTP ' + response.status);
    }
    return response;
  }
  const health = await (await get('/api/health')).json();
  if (health.status !== 'ok') throw Error('Unexpected health response');
  const ready = await (await get('/api/ready')).json();
  if (ready.status !== 'ready' || ready.database !== 'connected') throw Error('Database unavailable');
  await (await get('/api/auth/demo-users', 403)).body?.cancel();
  const html = await readFile(join(dir,'index.html'));
  const assets = new Set([...html.toString().matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g)].map(m => m[1]));
  if (![...assets].some(name => name.endsWith('.js'))) throw Error('Missing application entry point');
  for (const path of ['/', ...assets]) {
    const expected = path === '/' ? html : await readFile(join(dir,path.slice(1)));
    const actual = Buffer.from(await (await get(path)).arrayBuffer());
    if (!expected.equals(actual)) throw Error('Release mismatch for ' + path);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = process.argv[2];
  if (!dir) throw Error('Provide the deployed public directory');
  for (let attempt = 1; ; attempt++) {
    try {
      await checkRollout('https://twine-app.azurewebsites.net',dir);
      console.log('Verified production API, database, demo restriction and web bundle');
      break;
    } catch (error) {
      if (attempt >= 18) throw error;
      console.warn('Waiting for rollout',attempt,error.message);
      await sleep(10000);
    }
  }
}
