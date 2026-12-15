import { expect, it } from '@jest/globals';
import { readQuality, saveQuality } from '../src/services/photoQuality';

it('keeps the default photo quality until the individual account changes it', async () => {
  expect(await readQuality('one')).toBe('Balanced');
  await saveQuality('one','Compact');
  expect(await readQuality('one')).toBe('Compact');
  expect(await readQuality('two')).toBe('Balanced');
});
