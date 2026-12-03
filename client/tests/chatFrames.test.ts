import { describe, expect, it } from 'vitest';
import { runChatFrameChecks } from './chatFramesHarness';

const EXPECTED_CHECKS = [
    'roster frame updates the member count',
    'roster frame leaves the other chats alone',
    'roster frame carries the disappearing timer',
    'an empty roster frame changes nothing',
    'the removed conversation leaves the chat list',
    'the removed conversation is gone',
    'the open conversation is cleared',
];

describe('the roster and removal frames', () => {
    it('passes every frame assertion', async () => {
        // The harness throws with the failing assertion name, so a broken
        // production hook fails the suite loudly instead of silently.
        const passed = await runChatFrameChecks();
        expect(passed).toEqual(EXPECTED_CHECKS);
    });
});
