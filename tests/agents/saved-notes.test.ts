import {test,expect} from '@playwright/test';
import {TestAgent} from './base';

test('saved note is encrypted in transit and readable after reload', async ({page,context}) => {
    const user = new TestAgent(page,context,'alice');
    const note = 'Private saved note '+Date.now();
    const frames: string[] = [];
    let confirmed = false;
    page.on('websocket', socket => {
        socket.on('framesent', frame => frames.push(String(frame.payload)));
        socket.on('framereceived', frame => {
            if (JSON.parse(String(frame.payload)).type === 'chat:message_ack') confirmed = true;
        });
    });
    await user.navigateToApp();
    await user.login('alice');
    await user.waitForWebSocketConnection();
    const vault = page.locator('aside .interactive-card').filter({hasText:'Twine Vault'}).first();
    await vault.click();
    await user.sendMessage(note);
    await expect.poll(()=>confirmed).toBe(true);
    expect(frames.some(frame=>frame.includes(note))).toBe(false);
    const send = frames.map(f=>JSON.parse(f)).find(frame=>frame.type==='chat:send_message');
    expect(send.payload.ciphertext_payload).toBeTruthy();
    await page.reload();
    await user.waitForWebSocketConnection();
    await vault.click();
    await user.waitForMessage(note);
});
