import { afterEach, expect, it, vi } from 'vitest';
import { ThemeService } from '../src/services/theme.service';

afterEach(() => {
  vi.restoreAllMocks();
  ThemeService.applyTheme('classic_dark');
});

it('keeps the theme usable when browser storage rejects reads and writes', () => {
  const denied = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
  ThemeService.init();
  expect(document.documentElement.dataset.theme).toBe('classic_dark');
  const theme = ThemeService.applyTheme('snow_light');
  expect(document.documentElement.dataset.theme).toBe('snow_light');
  for (const [key, value] of Object.entries(theme.tokens)) {
    expect(document.documentElement.style.getPropertyValue(key).trim()).toBe(value.trim());
  }
});
