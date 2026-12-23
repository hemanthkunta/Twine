#!/usr/bin/env node
/**
 * Checks duplicated platform-agnostic helper files between client/ and mobile/
 * for accidental drift (normalized line endings).
 *
 * Run: npm run verify:shared
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const SHARED_FILES = [
  'openRetry.ts',
  'sessionCandidates.ts',
  'historyTransferCrypto.ts',
  'senderKeySignature.ts',
  'assistantChannel.ts',
];

const hashFile = (filePath) => {
  const normalized = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
};

let drifted = 0;
for (const name of SHARED_FILES) {
  const webPath = path.join(root, 'client/src/services', name);
  const mobilePath = path.join(root, 'mobile/src/services', name);
  if (!fs.existsSync(webPath) || !fs.existsSync(mobilePath)) {
    console.log(`[MISSING] ${name}`);
    drifted++;
    continue;
  }
  const webHash = hashFile(webPath);
  const mobileHash = hashFile(mobilePath);
  if (webHash === mobileHash) {
    console.log(`[MATCH]   ${name} (${webHash})`);
  } else {
    console.log(`[DRIFT]   ${name} web=${webHash} mobile=${mobileHash}`);
    drifted++;
  }
}

console.log(`\nShared helper check: ${SHARED_FILES.length - drifted}/${SHARED_FILES.length} identical.`);
if (process.argv.includes('--strict') && drifted > 0) {
  process.exit(1);
}
