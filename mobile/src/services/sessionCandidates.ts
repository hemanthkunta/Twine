import type { SessionCipher } from 'libsignal-protocol-typescript';
import {
  sessionTypeArrayBufferToString,
  sessionTypeStringToArrayBuffer,
} from 'libsignal-protocol-typescript/lib/session-record.js';

// Simultaneous initiations can leave two valid sessions for one device.
// libsignal tries the open session first and can advance its ratchet before
// discovering that a message belongs to the archived session. Its record
// contains both sessions, so persisting the winner also saves a failed
// attempt unless we detach the candidates. Keep authentication, replay
// checks, ordering and promotion entirely inside the library.
export function isolateSessionCandidates(cipher: SessionCipher): void {
  const decrypt = cipher.decryptWithSessionList.bind(cipher);
  cipher.decryptWithSessionList = (bytes, sessions, errors) => {
    // One cipher is constructed per open. Recursive fallback should reuse
    // the detached list instead of copying it again.
    cipher.decryptWithSessionList = decrypt;
    if (sessions.length < 2) return decrypt(bytes, sessions, errors);
    const candidates = sessions.map(session => {
      const trial = sessionTypeStringToArrayBuffer(sessionTypeArrayBufferToString(session));
      // The library compares the immutable base key by reference when
      // deciding whether the successful session needs promotion.
      trial.indexInfo.baseKey = session.indexInfo.baseKey;
      return trial;
    });
    return decrypt(bytes, candidates, errors);
  };
}
