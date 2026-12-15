// Local bundle check only. Never publish or contact the live API.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const api = 'https://twine-app.azurewebsites.net/api';
const ws = 'wss://twine-app.azurewebsites.net/ws';
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^EXPO_PUBLIC_/i.test(name)) delete env[name];
}
Object.assign(env, {
  NODE_ENV: 'production', EXPO_NO_DOTENV: '1', EXPO_OFFLINE: '1',
  EXPO_PUBLIC_API_BASE_URL: api, EXPO_PUBLIC_WS_URL: ws,
});
for (const platform of ['android', 'ios']) {
  const output = join(root, 'dist', 'release', platform);
  execFileSync(process.execPath, [
    join(root, 'node_modules/expo/bin/cli'), 'export', '--platform', platform,
    '--output-dir', output, '--max-workers', '2',
  ], { cwd: root, env, stdio: 'inherit', windowsHide: true });
  const metadata = JSON.parse(readFileSync(join(output, 'metadata.json'), 'utf8'));
  const bundle = readFileSync(join(output, metadata.fileMetadata[platform].bundle));
  if (!bundle.includes(api) || !bundle.includes(ws)) {
    throw Error(platform + ' bundle is missing Twine release endpoints');
  }
  console.log('Verified Twine API and WebSocket URLs in ' + platform + ' bundle');
}
