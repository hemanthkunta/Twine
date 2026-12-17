import type { RequestHandler } from 'express';

const name = '__Host-twine-refresh';
const options = {path:'/', secure:true, httpOnly:true, sameSite:'strict' as const};

// The web app and API share an HTTPS origin. Native clients continue to use
// bearer tokens. A cookie alone never authorizes an API request.
export const browserSession: RequestHandler = (req,res,next) => {
    if (req.get('X-Twine-Browser') !== '1') return next();
    const origin = req.get('origin');
    const localTest = origin === process.env.CORS_ORIGIN && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '');
    if (req.method !== 'POST' || (!localTest && origin !== 'https://' + req.get('host')) ||
        !req.is('application/json')) {
        res.sendStatus(403);
        return;
    }
    res.set('Cache-Control','no-store');
    const raw = req.headers.cookie?.split(';').map(c=>c.trim()).find(c=>c.startsWith(name+'='));
    const pair = raw?.slice(name.length+1).split('.');
    // A pre-cookie installation can exchange its old credential once. The
    // normal rotation path validates and consumes it, including the age checks.
    const legacy = !raw && typeof req.body?.refreshToken === 'string' &&
        /^[a-zA-Z0-9_-]{64}$/.test(req.body.refreshToken);
    if (req.path === '/refresh' && !legacy) {
        if (!pair || pair.length !== 2 || req.body?.refreshToken !== 'cookie:' + pair[0]) {
            res.sendStatus(401);
            return;
        }
        req.body.refreshToken = pair[1];
    }
    const send = res.json.bind(res);
    res.json = body => {
        if (req.path === '/logout' && res.statusCode < 300) res.clearCookie(name,options);
        if (body?.refreshToken) {
            const {refreshToken,...rest} = body;
            if (!rest.sessionId) return send(rest);
            res.cookie(name,rest.sessionId+'.'+refreshToken,{...options,maxAge:7*86400000});
            return send({...rest,refreshToken:'cookie:'+rest.sessionId});
        }
        return send(body);
    };
    next();
};
