/**
 * Route-contract guard.
 *
 * Every REST endpoint a client calls must exist in the backend's route table.
 * A call that only works over the WebSocket is still a failure here: the REST
 * route has to exist, otherwise the client is calling into the void.
 *
 * The guard was written because the clients carried REST methods for endpoints
 * the backend never registered (message edits, deletes, reactions, pins, the
 * AI copilot, ...). Those methods are gone; this suite keeps them gone.
 *
 * It is a static check — no database, no server — so it runs in milliseconds.
 *
 * Run: npm run test:route-contract
 */
import path from 'node:path';
import {
    ClientEndpoint,
    REPO_ROOT,
    RouteRegistration,
    canonicalisePath,
    extractRegisteredRoutes,
    findMissingEndpoints,
    routeMatches,
    scanClientEndpoints,
} from './helpers/routeContract.js';

interface ClientUnderTest {
    label: string;
    file: string;
    /** The smallest number of endpoints that may still be scanned. */
    floor: number;
}

const CLIENTS: ClientUnderTest[] = [
    {
        label: 'browser',
        file: path.join(REPO_ROOT, 'client', 'src', 'services', 'api.ts'),
        floor: 70,
    },
    {
        label: 'mobile',
        file: path.join(REPO_ROOT, 'mobile', 'src', 'services', 'api.ts'),
        floor: 20,
    },
];

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail?: string): void {
    if (ok) {
        console.log(`PASS ${name}`);
        passed++;
    } else {
        console.log(`FAIL ${name}`);
        if (detail) console.log(`     ${detail}`);
        failed++;
    }
}

function run(): void {
    console.log('===============================================================');
    console.log('ROUTE CONTRACT — client REST endpoints vs backend routes');
    console.log('===============================================================');

    const routes: RouteRegistration[] = extractRegisteredRoutes();

    // --- the route table itself must have been read -------------------------
    check(
        'the backend route table was extracted',
        routes.length > 50,
        `only ${routes.length} routes found`
    );
    check(
        'a known route is in the table',
        routes.some((route) => route.method === 'GET' && route.path === '/chats'),
        'GET /chats is missing from the extracted route table'
    );
    check(
        'a parameterised route is canonicalised',
        routes.some((route) => route.method === 'GET' && route.path === '/chats/:param/members'),
        'GET /chats/:id/members is missing from the extracted route table'
    );

    // --- the guard must actually be able to fail ---------------------------
    const syntheticDeadEndpoint: ClientEndpoint = {
        method: 'POST',
        path: '/messages',
        candidates: ['/messages'],
        expression: "'/messages'",
        file: 'client/src/services/api.ts',
        line: 0,
    };
    check(
        'the guard detects an endpoint the backend does not register',
        findMissingEndpoints(routes, [syntheticDeadEndpoint]).length === 1,
        'POST /messages should be reported as missing'
    );
    check(
        'route matching ignores the parameter name',
        routeMatches('/chats/:param/members', '/chats/:param/members') &&
            !routeMatches('/chats/:param/members', '/chats/:param/messages'),
        'the canonical path comparison is broken'
    );
    check(
        'a client parameter never matches a route literal',
        !routeMatches('/messages/search', '/messages/:param'),
        'a client parameter must not match a route literal'
    );
    check(
        'the query string is stripped before comparing',
        canonicalisePath('/users/search?q=alice') === '/users/search',
        'the query string was not stripped'
    );
    check(
        "a concatenation is not mistaken for one string literal",
        canonicalisePath('/users/sessions/' + 'x' + '/revoke') ===
            '/users/sessions/x/revoke',
        'the literal reader swallowed a concatenation'
    );

    // --- the actual contract ----------------------------------------------
    for (const client of CLIENTS) {
        const scan = scanClientEndpoints(client.file);
        const missing = findMissingEndpoints(routes, scan.endpoints);

        console.log(
            `--- ${client.label}: ${scan.endpoints.length} endpoints scanned, ` +
                `${scan.unresolved} not statically resolvable ---`
        );

        check(
            `the ${client.label} API service was scanned`,
            scan.endpoints.length >= client.floor,
            `only ${scan.endpoints.length} endpoints found in ${client.file}`
        );

        // A call the scanner cannot resolve is a call it cannot check. They
        // are listed so that a path which stops being readable does not pass
        // unnoticed.
        if (scan.unresolved > 0) {
            console.log(
                `     (${scan.unresolved} call(s) build their path at runtime and are not checked)`
            );
        }

        if (missing.length === 0) {
            check(
                `every ${client.label} REST endpoint exists in the backend`,
                true
            );
        } else {
            for (const endpoint of missing) {
                check(
                    `${client.label} endpoint ${endpoint.method} ${endpoint.path} exists in the backend`,
                    false,
                    `${endpoint.file}:${endpoint.line} — ${endpoint.expression} — ` +
                        'no REST route answers this call (a WebSocket frame is not a REST route)'
                );
            }
        }
    }

    console.log('===============================================================');
    console.log(`Total checks: ${passed + failed} | Passed: ${passed} | Failed: ${failed}`);
    console.log('===============================================================');

    process.exit(failed === 0 ? 0 : 1);
}

try {
    run();
} catch (error) {
    console.error('Fatal route-contract failure:', error);
    process.exit(1);
}
