import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {it, expect, vi} from 'vitest';
import {GlobalSearchModal} from '../src/components/GlobalSearchModal';
import {downloadHistory} from '../src/services/localHistory';
import type {Message} from '../src/types/index';

vi.mock('../src/services/localHistory', async importOriginal => ({
    ...await importOriginal<typeof import('../src/services/localHistory')>(),
    downloadHistory: vi.fn(),
}));

it('includes older conversation pages in a confirmed device export', async () => {
    const node = document.createElement('div');
    const root = createRoot(node);
    const loadOlder = vi.fn(async () => {});
    const confirm = vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const rows = ['first','second'].map(content_text => ({chat_id:'room',content_text} as Message));
    const draw = (loaded:Message[]) => <GlobalSearchModal scopeChatId="room" loadedMessages={loaded}
        onSelectResult={vi.fn()} onClose={vi.fn()} loadOlder={loadOlder} />;
    const click = (label:string) => Array.from(node.querySelectorAll('button')).find(b=>b.textContent === label)!.click();
    try {
        await act(async () => {root.render(draw(rows.slice(1)));});
        await act(async () => {click('Include older messages');});
        expect(loadOlder).toHaveBeenCalledOnce();
        await act(async () => {root.render(draw(rows));});
        click('Export loaded text');
        expect(downloadHistory).not.toHaveBeenCalled();
        click('Export loaded text');
        expect(downloadHistory).toHaveBeenCalledWith(rows,'room');
        confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
        click('Export masked text');
        expect(downloadHistory).toHaveBeenCalledTimes(1);
        click('Export masked text');
        expect(downloadHistory).toHaveBeenLastCalledWith(rows,'room',true);
    } finally {
        confirm.mockRestore();
        await act(async () => {root.unmount();});
    }
});
