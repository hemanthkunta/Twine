import { describe, expect, it } from '@jest/globals';
import { render } from '@testing-library/react-native';
import React from 'react';
import CallUnavailableNotice from '../src/components/CallUnavailableNotice';
import PushUnavailableNotice from '../src/components/PushUnavailableNotice';
import {
  CALLS_ERROR_CODES,
  CALL_FRAME_TYPES,
  CallsService,
} from '../src/services/calls.service';

/**
 * The two notices exist because two features are missing a platform
 * dependency, not because the app forgot them. The checks below pin down
 * that they say what is actually true — and, just as importantly, that they
 * do not look like the feature they are replacing.
 */
describe('mobile capability notices', () => {
  it('says why calls cannot be placed, and how to fix it', async () => {
    const capability = CallsService.capability();

    expect(capability.supported).toBe(false);
    expect(capability.reason).toMatch(/custom development build/i);
    expect(capability.detail).toMatch(/react-native-webrtc/i);
    expect(capability.detail).toMatch(/Expo Go cannot load/i);

    const screen = await render(
      <CallUnavailableNotice visible reason={capability.reason} />,
    );

    expect(screen.getByTestId('call-notice')).toBeTruthy();
    expect(screen.getByTestId('call-notice-reason')).toHaveTextContent(
      /custom development build/i,
    );
    // A notice is not a call screen: there is nothing to hang up.
    expect(screen.queryByTestId('call-hangup')).toBeNull();
    expect(screen.queryByTestId('call-notice-close')).toBeNull();
  });

  it('closes the call notice when a close handler is given', async () => {
    let closed = false;
    const screen = await render(
      <CallUnavailableNotice visible onClose={() => (closed = true)} />,
    );

    const { fireEvent } = await import('@testing-library/react-native');
    await fireEvent.press(screen.getByTestId('call-notice-close'));

    expect(closed).toBe(true);
  });

  it('refuses a call in a build that cannot place one', () => {
    expect(() => CallsService.assertAvailable()).toThrow(/custom development build/i);
    try {
      CallsService.assertAvailable();
    } catch (err: any) {
      expect(err.code).toBe(CALLS_ERROR_CODES.unsupported);
    }
  });

  it('allows a call in a build that can place one', () => {
    expect(() =>
      CallsService.assertAvailable({ nativeModuleAvailable: true }),
    ).not.toThrow();
  });

  it('names the WebRTC frames the browser client uses', () => {
    // The two clients share one backend, so the frame names have to match.
    expect(CALL_FRAME_TYPES.callUser).toBe('webrtc:call_user');
    expect(CALL_FRAME_TYPES.answer).toBe('webrtc:answer');
    expect(CALL_FRAME_TYPES.callAccepted).toBe('webrtc:call_accepted');
    expect(CALL_FRAME_TYPES.callEnded).toBe('webrtc:call_ended');
    expect(CALL_FRAME_TYPES.iceCandidate).toBe('webrtc:ice_candidate');
    expect(CALL_FRAME_TYPES.renegotiate).toBe('webrtc:renegotiate');
    expect(CALL_FRAME_TYPES.hangup).toBe('webrtc:hangup');
  });

  it('says why push cannot be delivered, without promising it', async () => {
    const screen = await render(
      <PushUnavailableNotice visible reason="Push notifications cannot be delivered in this build." />,
    );

    expect(screen.getByTestId('push-notice')).toBeTruthy();
    expect(screen.getByTestId('push-notice-reason')).toHaveTextContent(
      /cannot be delivered/i,
    );
    // The honest part: what still works.
    expect(screen.getByTestId('push-notice')).toHaveTextContent(/Messages arrive while connected/i);
    expect(screen.getByTestId('push-notice')).toHaveTextContent(/pause the connection/i);
    expect(screen.getByTestId('push-notice')).toHaveTextContent(
      /cannot wake a stopped app/i,
    );
  });
});
