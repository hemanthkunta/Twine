import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { NewChatModal } from '../src/components/NewChatModal';
import { ApiService } from '../src/services/api';

it('distinguishes an unavailable directory from a successful empty search and retries the same query', async () => {
  vi.useFakeTimers();
  const search = vi.spyOn(ApiService, 'searchUsers')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ users: [] });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<NewChatModal onClose={vi.fn()} onSelectUser={vi.fn()} />));
    const input = host.querySelector<HTMLInputElement>('[aria-label="Search people"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alice');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(host.textContent).not.toContain('No matching users');
    const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    await act(async () => retry.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(search.mock.calls).toEqual([['Alice'], ['Alice']]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('No matching users');
  } finally {
    await act(async () => root.unmount());
    search.mockRestore();
    vi.useRealTimers();
  }
});
