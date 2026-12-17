import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'twine-session-')), 'test.db');
const { initDatabase } = await import('../db/index.js');
const { AuthService } = await import('../services/auth.service.js');
try {
    await initDatabase();
    const login = AuthService.login('alice', 'password123');
    // Interleave a second renewal after the first lookup and before its write.
    const generate = AuthService.generateRefreshToken;
    let winner = '';
    AuthService.generateRefreshToken = () => {
        AuthService.generateRefreshToken = generate;
        winner = AuthService.refreshAccessToken(login.refreshToken).refreshToken;
        return generate();
    };
    assert.throws(() => AuthService.refreshAccessToken(login.refreshToken), /Invalid or revoked/);
    assert.equal(AuthService.refreshAccessToken(winner).sessionId, login.sessionId);
    console.log('PASS overlapping refresh keeps the winning session');
    const {db} = await import('../db/index.js');
    for (const period of ['created_at','last_active_at']) {
        const old = AuthService.login('alice','password123');
        db.prepare("UPDATE user_sessions SET "+period+"=datetime('now',?) WHERE id=?")
            .run(period==='created_at' ? '-31 days' : '-8 days',old.sessionId);
        assert.equal(AuthService.isSessionValid(old.sessionId,old.user.id),false);
        assert.throws(()=>AuthService.refreshAccessToken(old.refreshToken), /Invalid or revoked/);
    }
    console.log('PASS absolute and idle expiration');
    process.exit(0);
} catch (error) {
    console.error(error);
    process.exit(1);
}
