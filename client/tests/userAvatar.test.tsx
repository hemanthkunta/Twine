import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { UserAvatar } from '../src/components/UserAvatar';

vi.mock('../src/services/api', () => ({ ApiService: {} }));

it('shows initials after an image error and accepts a replacement avatar', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (url: string) => act(async () => {
    root.render(<UserAvatar name="Alice   Walker" avatarUrl={url} isOnline />);
  });
  try {
    await render('https://example.invalid/missing');
    await act(async () => {
      host.querySelector('img')!.dispatchEvent(new Event('error'));
    });
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toBe('AW');
    expect(host.querySelector<HTMLDivElement>(':scope > div > div')?.style.display).toBe('flex');
    expect(host.querySelector('[title="Online"]')).toBeTruthy();
    await render('https://example.invalid/replacement');
    expect(host.querySelector('img')?.src).toBe('https://example.invalid/replacement');
  } finally {
    await act(async () => root.unmount());
  }
});
