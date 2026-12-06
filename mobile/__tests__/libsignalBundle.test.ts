import { describe, expect, it } from '@jest/globals';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

/**
 * The Signal library must not be in a **second bundle chunk**.
 *
 * The phone was caught on a real device showing:
 *
 *   "Encryption keys could not be published: Cannot read property 'reload'
 *   of undefined"
 *
 * A dynamic `import()` asks Metro for a *second chunk*. When that chunk
 * cannot be fetched, the development runtime falls back to a reload — and in
 * Expo Go `DevSettings` is undefined, so the phone dies with that message
 * instead of publishing its keys. The library was needed late (the key
 * publication, the first seal), so it was exactly the path that hit it.
 *
 * The fix is a **synchronous** `require`, which keeps the library in the
 * ordinary dependency graph: one bundle, no chunk, no reload fallback. The
 * checks below are a source-level guard, because the failure only shows up
 * on a device with a split bundle — a unit test cannot see a chunk.
 */
const SRC = join(__dirname, '..', 'src');

/** Every source file under `src/`, as text. */
function sourceFiles(dir: string = SRC): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry)) continue;
    out.push({ path: full, text: readFileSync(full, 'utf8') });
  }
  return out;
}

const files = sourceFiles();

describe('the Signal library is never a second bundle chunk', () => {
  it('no source file asks Metro for a dynamic libsignal import', () => {
    const offenders = files
      .filter((f) => /import\s*\(\s*['"]libsignal-protocol-typescript/.test(f.text))
      .map((f) => f.path);

    expect(offenders).toEqual([]);
  });

  it('the loader pulls the library in with a synchronous require', () => {
    const crypto = files.find((f) => f.path.endsWith(join('services', 'crypto.ts')));
    expect(crypto).toBeDefined();
    const text = crypto!.text;

    // The loader is the one place that evaluates the library.
    const loader = text.slice(text.indexOf('export async function loadLibsignal'));
    expect(loader).toContain("require('libsignal-protocol-typescript')");
    expect(loader).not.toMatch(/await\s+import\s*\(/);
  });

  it('the UTF-16 decoder is installed before the library is evaluated', () => {
    const crypto = files.find((f) => f.path.endsWith(join('services', 'crypto.ts')));
    const text = crypto!.text;
    const loader = text.slice(text.indexOf('export async function loadLibsignal'));

    // `curve25519-ts` decodes a utf-16le table while its module body runs,
    // so the polyfill has to be in place *before* the require. The Expo Go
    // winter runtime only knows utf-8 and would throw a RangeError.
    const polyfillAt = loader.indexOf('ensureTextDecoderSupportsUtf16Le()');
    const requireAt = loader.indexOf("require('libsignal-protocol-typescript')");

    expect(polyfillAt).toBeGreaterThan(-1);
    expect(requireAt).toBeGreaterThan(-1);
    expect(polyfillAt).toBeLessThan(requireAt);
  });
});
