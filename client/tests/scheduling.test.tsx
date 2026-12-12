import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageInput } from '../src/components/MessageInput';

let root: ReturnType<typeof createRoot>;
afterEach(() => act(() => root.unmount()));

function change(input: HTMLTextAreaElement | HTMLInputElement, value: string) {
    act(() => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

function setup(schedule: () => Promise<void>) {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const clear = vi.fn();
    act(() => root.render(<MessageInput chatId="one" replyToMessage={null} editingMessage={null}
        onClearReply={clear} onClearEdit={vi.fn()} onSendMessage={() => true}
        onEditSubmit={vi.fn()} onTyping={vi.fn()} onScheduleMessage={schedule} />));
    const input = host.querySelector('textarea')!;
    change(input, 'draft');
    act(() => host.querySelector<HTMLButtonElement>('[title="Schedule Message"]')!.click());
    const when = host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    change(when, '2099-05-01T10:00');
    const submit = when.nextElementSibling as HTMLButtonElement;
    return { host, input, when, submit, clear };
}

it('keeps the draft and date on rejection, then clears them on success', async () => {
    const schedule = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    const { host, input, when, submit, clear } = setup(schedule);
    await act(async () => submit.click());
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(input.value).toBe('draft');
    expect(when.value).toBe('2099-05-01T10:00');
    expect(clear).not.toHaveBeenCalled();
    await act(async () => submit.click());
    expect(input.value).toBe('');
    expect(clear).toHaveBeenCalledTimes(1);
    expect(host.contains(when)).toBe(false);
});

it('blocks duplicate clicks and keeps edits made while waiting', async () => {
    let resolve!: () => void;
    const schedule = vi.fn(() => new Promise<void>(done => { resolve = done; }));
    const { input, submit } = setup(schedule);
    act(() => submit.click());
    expect(submit.disabled).toBe(true);
    act(() => submit.click());
    change(input, 'new draft');
    await act(async () => resolve());
    expect(input.value).toBe('new draft');
    expect(schedule).toHaveBeenCalledTimes(1);
});

it('explains past times without submitting', () => {
    const schedule = vi.fn();
    const { host, when, submit } = setup(schedule);
    change(when, '2000-01-01T12:00');
    act(() => submit.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('future');
    expect(schedule).not.toHaveBeenCalled();
});
