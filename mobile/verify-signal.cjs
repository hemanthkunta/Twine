// Temporary, digest-locked repair for 0.0.18. Remove once an independently
// reviewed replacement enforces authentication. Abort on ANY upstream change.
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const path = require.resolve('libsignal-protocol-typescript/lib/internal/crypto.js');
const hash = body => createHash('sha256').update(body).digest('hex');
const source = fs.readFileSync(path, 'utf8');
const fixed = 'dbe0e9cf82cd7951e5ac5f6cf27d159fc37481f839d0112982bac38a0e0ba140';
if (hash(source) !== fixed) {
    if (hash(source) !== '851943c6b2bf21c423b0d74e5c816b9fd5c76d012b79f99c65a712d1a09c016f')
        throw Error('Unexpected Signal implementation. Review dependency before building.');
    const patched = source.replace(/        \/\/ @TODO [^\n]+\n        \/\/ if \(result !== 0\) \{\n        \/\/     throw new Error\('Bad MAC'\)\n        \/\/ \}/,
        "        if (result !== 0) throw new Error('Bad MAC');");
    if (hash(patched) !== fixed) throw Error('Signal authentication repair failed');
    fs.writeFileSync(path, patched);
}
