import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {closeSync, existsSync, mkdtempSync, openSync, readSync, readdirSync, renameSync,
  mkdirSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync, writeSync} from 'node:fs';
import {basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const partSize = 8 * 1024 ** 2;
const count = 256;
const total = count * partSize;
const cut = 64;
const part = Buffer.alloc(partSize);
const readBuffer = Buffer.alloc(partSize);
const sha = () => createHash('sha256');
const digest = bytes => sha().update(bytes).digest('hex');
const source = i => part.fill(sha().update('twine-fixture-' + i).digest());
const name = i => join('parts', String(i));

// A single writer owns this session. Each atomically named part is a
// checkpoint. The sender supplies a trusted manifest on every reconnect.
function accept(i, data, manifest) {
  assert(Number.isInteger(i) && i >= 0 && i < count, 'quota');
  assert.equal(data.length, partSize, 'length');
  assert.equal(digest(data), manifest[i], 'checksum');
  if (existsSync(name(i)) && verify(i,manifest)) return 'duplicate';
  writeFileSync('incoming', data, {mode:0o600, flush:true});
  renameSync('incoming',name(i));
  return 'saved';
}

function verify(i,manifest) {
  if (!existsSync(name(i)) || statSync(name(i)).size !== partSize) return false;
  const fd = openSync(name(i),'r');
  try {
    let n = 0;
    while (n < partSize) {
      const got = readSync(fd,readBuffer,n,partSize-n,null);
      if (!got) return false;
      n += got;
    }
    return digest(readBuffer) === manifest[i];
  } finally { closeSync(fd); }
}

function run() {
  const manifest = [];
  const original = sha();
  for (let i=0;i<count;i++) {
    original.update(source(i));
    manifest.push(digest(part));
  }
  function cancel() {
    rmSync('incoming',{force:true});
    rmSync('parts',{recursive:true,force:true});
  }
  mkdirSync('parts',{mode:0o700});
  accept(0,source(0),manifest);
  writeFileSync('incoming',source(1).subarray(0,103));
  cancel();
  cancel();
  assert.deepEqual(readdirSync('.'),[]);
  mkdirSync('parts',{mode:0o700});
  const child = spawnSync(process.execPath,['--max-old-space-size=64',fileURLToPath(import.meta.url),'--interrupt'],{
    input:JSON.stringify(manifest),windowsHide:true,timeout:120000,encoding:'utf8',
  });
  assert.equal(child.status,77,child.stderr);
  assert.equal(statSync('incoming').size,103);
  rmSync('incoming');
  assert.equal(readdirSync('parts').length,cut);
  // Corrupt a previously committed part without changing its size.
  writeFileSync(name(9),source(10));
  assert.throws(()=>accept(count,part,manifest),/quota/);
  assert.throws(()=>accept(cut,source(cut+1),manifest),/checksum/);
  assert(!existsSync(name(cut)));
  assert.equal(accept(1,source(1),manifest),'duplicate');
  let reused = 0;
  for (let i=0;i<count;i++) {
    if (verify(i,manifest)) { reused++; continue; }
    assert.equal(accept(i,source(i),manifest),'saved');
  }
  assert.equal(reused,cut-1);
  const result = sha();
  for (let i=0;i<count;i++) {
    assert(verify(i,manifest));
    result.update(readBuffer);
  }
  const checksum = result.digest('hex');
  assert.equal(checksum,original.digest('hex'));
  const peakKiB = Math.max(process.resourceUsage().maxRSS,Number(child.stdout.trim()));
  assert(peakKiB < 192 * 1024,'worker exceeded 192 MiB');
  return {bytes:total,checksum,reused,repaired:1,peakWorkerKiB:peakKiB};
}

if (process.argv[2] === '--interrupt') {
  assert(/^\.twine-transfer-[a-zA-Z0-9]{6}$/.test(basename(process.cwd())));
  assert.deepEqual(readdirSync('.'),['parts']);
  assert.deepEqual(readdirSync('parts'),[]);
  const manifest = JSON.parse(readFileSync(0,'utf8'));
  for (let i=0;i<cut;i++) accept(i,source(i),manifest);
  writeFileSync('incoming',source(cut).subarray(0,103),{flush:true});
  writeSync(1,String(process.resourceUsage().maxRSS));
  process.exit(77);
}
const base = process.cwd();
const disk = statfsSync(base);
assert(disk.bavail*disk.bsize > total + 1024**3,'Need 3 GiB free');
const dir = mkdtempSync(join(base,'.twine-transfer-'));
try {
  process.chdir(dir);
  const report = run();
  console.log(JSON.stringify(report));
} finally {
  process.chdir(base);
  rmSync(dir,{recursive:true,force:true});
}
