import { test as base } from '@playwright/test';

export const test = base.extend({
  launchOptions: [async ({ browserName }, use) => {
    if (browserName === 'firefox') {
      await use({ firefoxUserPrefs: {
        'media.navigator.streams.fake': true,
        'media.navigator.permission.disabled': true,
        'media.autoplay.default': 0,
      } });
    } else if (browserName === 'chromium') {
      await use({ channel: 'chromium', args: ['--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
    } else {
      await use({});
    }
  }, { scope: 'worker' }],
});
