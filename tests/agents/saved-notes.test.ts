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

test('narrow inbox keeps navigation clear and saved-note composer usable', async ({page,context}) => {
    await page.setViewportSize({width:320, height:568});
    const user = new TestAgent(page,context,'alice');
    await user.navigateToApp();
    await user.login('alice');
    await user.waitForWebSocketConnection();
    const vault = page.locator('aside .interactive-card').filter({hasText:'Twine Vault'}).first();
    await expect(vault).toBeInViewport();
    const brand = page.locator('header').first().getByText('Twine',{exact:true});
    await expect(brand).toBeInViewport();
    await expect(page.getByText(/CLEAN-UI-NO-BANNERS/)).toHaveCount(0);
    const settingsBtn = page.getByTitle('Settings & Themes');
    await expect(settingsBtn).toBeInViewport();
    const label = await brand.boundingBox();
    expect(label!.x + label!.width).toBeLessThanOrEqual((await settingsBtn.boundingBox())!.x);
    await vault.click();
    const composer = page.getByRole('textbox',{name:'Write a message'});
    await expect(composer).toBeInViewport();
    await expect(page.getByTitle('Record Voice Note')).toHaveCount(0);
    await expect(page.getByTitle('Attach file, image, or AI copilot')).toHaveCount(0);
    await composer.fill('A private note');
    await expect(page.getByTitle('Send Message (Enter)')).toBeInViewport();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
