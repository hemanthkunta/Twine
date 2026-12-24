#!/usr/bin/env node
/**
 * Run the Playwright **agent** gate against the **production** client bundle.
 *
 * The Vite dev server and the deployed bundle are different programs. A green
 * run against `npm run dev` says nothing about the artifact Azure serves, so
 * this script:
 *
 *   1. boots the compiled backend in **production** mode against a **fresh**
 *      database (the demo users are seeded because SEED_DEMO_USERS=true);
 *   2. boots `scripts/serve-production-build.mjs` over the built `client/dist`
 *      — the same `vite build` output Azure deploys;
 *   3. waits for the stack to answer, and proves it is the production one
 *      (`GET /api/auth/demo-users` must answer 403, not 200);
 *   4. runs `npx playwright test tests/agents` against that stack;
 *   5. tears the stack down and exits with Playwright's own exit code.
 *
 * The two servers are children of *this* process, so they live exactly as long
 * as the gate does — and not one second longer.
 *
 * Usage:
 *   node scripts/run-agent-gate-prod.mjs [options]
 *
 *   --project <name>   Playwright project (default: chromium)
 *   --retries <n>      Retry count (default: 1)
 *   --api-port <n>     Backend port (default: 4177)
 *   --port <n>         Static-host port (default: 3001)
 *   --dist <dir>       Built client (default: client/dist)
 *   --grep <pattern>   Only run the tests whose title matches
 *   --help
 *
 * No dependencies: node:http, node:fs, node:child_process only.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function parseArgs(argv) {
    const out = {
        project: 'chromium',
        retries: 1,
        apiPort: 4177,
        port: 3001,
        dist: path.join(REPO_ROOT, 'client', 'dist'),
        grep: null,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => {
            const v = argv[++i];
            if (v === undefined) throw new Error(`Missing value for ${arg}`);
            return v;
        };
        switch (arg) {
            case '--project':
                out.project = next();
                break;
            case '--retries':
                out.retries = Number(next());
                break;
            case '--api-port':
                out.apiPort = Number(next());
                break;
            case '--port':
                out.port = Number(next());
                break;
            case '--dist':
                out.dist = path.resolve(next());
                break;
            case '--grep':
                out.grep = next();
                break;
            case '--help':
            case '-h':
                console.log(
                    'Usage: node scripts/run-agent-gate-prod.mjs [--project chromium] [--retries 1] ' +
                        '[--api-port 4177] [--port 3001] [--dist client/dist] [--grep <pattern>]'
                );
                process.exit(0);
                break;
            default:
                throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return out;
}

const args = parseArgs(process.argv.slice(2));

function fail(message) {
    console.error(`[agent-gate] ${message}`);
    process.exit(1);
}

// ---------------------------------------------------------------- preflight

const BACKEND_ENTRY = path.join(REPO_ROOT, 'backend', 'dist', 'server.js');
const CLIENT_INDEX = path.join(args.dist, 'index.html');
const PLAYWRIGHT_CLI = path.join(REPO_ROOT, 'node_modules', '@playwright', 'test', 'cli.js');

if (!fs.existsSync(BACKEND_ENTRY)) {
    fail(`No compiled backend at ${BACKEND_ENTRY}\n[agent-gate] Build it first: npm --prefix backend run build`);
}
if (!fs.existsSync(CLIENT_INDEX)) {
    fail(`No built client at ${CLIENT_INDEX}\n[agent-gate] Build it first: npm --prefix client run build`);
}
if (!fs.existsSync(PLAYWRIGHT_CLI)) {
    fail(`Playwright is not installed (${PLAYWRIGHT_CLI} is missing)\n[agent-gate] Run: npm ci`);
}

// A fresh database. A long-lived development database accumulates hundreds of
// groups, and the browser client loads the whole chat list — which makes the
// stress test time out. See QA_REPORT.md § "Playwright agent E2E — 2026-11-29".
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-agent-gate-'));
if (process.env.TWINE_PRIOR_WEB_DIST) {
    const prior = path.resolve(process.env.TWINE_PRIOR_WEB_DIST);
    const combined = path.join(workDir, 'mixed-web');
    fs.cpSync(args.dist, combined, {recursive:true});
    fs.copyFileSync(path.join(prior,'index.html'),path.join(combined,'prior.html'));
    fs.cpSync(path.join(prior,'assets'),path.join(combined,'assets'),{recursive:true,force:false});
    args.dist = combined;
}
const dbPath = path.join(workDir, 'messaging.db');
const uploadsDir = path.join(workDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const API_ORIGIN = `http://127.0.0.1:${args.apiPort}`;
const HOST_ORIGIN = `http://127.0.0.1:${args.port}`;

console.log(`[agent-gate] work dir   ${workDir}`);
console.log(`[agent-gate] backend    ${API_ORIGIN}`);
console.log(`[agent-gate] static     ${HOST_ORIGIN} -> ${args.dist}`);

// ------------------------------------------------------------------ servers

const children = [];
let stopping = false;

function killAll() {
    stopping = true;
    for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
            try {
                child.kill('SIGTERM');
            } catch {
                /* already gone */
            }
        }
    }
}

function start(label, command, commandArgs, env, cwd) {
    const child = spawn(command, commandArgs, {
        cwd,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const prefix = `[${label}] `;
    const relay = (stream, out) => {
        stream.setEncoding('utf8');
        let buffered = '';
        stream.on('data', (chunk) => {
            buffered += chunk;
            const lines = buffered.split(/\r?\n/);
            buffered = lines.pop() ?? '';
            for (const line of lines) out.write(prefix + line + '\n');
        });
    };
    relay(child.stdout, process.stdout);
    relay(child.stderr, process.stderr);
    child.on('exit', (code, signal) => {
        console.log(`${prefix}exited (code=${code} signal=${signal})`);
        if (!stopping) {
            killAll();
            fail(`${label} stopped during the browser gate`);
        }
    });
    children.push(child);
    return child;
}

start(
    'backend',
    process.execPath,
    [BACKEND_ENTRY],
    {
        NODE_ENV: 'production',
        PORT: String(args.apiPort),
        WEBSITES_PORT: String(args.apiPort),
        // Production refuses to boot without these three. They are throwaway
        // values for a local gate — nothing here is a deployed secret.
        JWT_SECRET: 'agent-gate-local-jwt-secret-000000000000',
        TURN_SHARED_SECRET: 'agent-gate-local-turn-secret-0000',
        TURN_URLS: 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478',
        CORS_ORIGIN: HOST_ORIGIN,
        DB_PATH: dbPath,
        UPLOADS_DIR: uploadsDir,
        SEED_DEMO_USERS: 'true',
        LOG_LEVEL: 'info',
    },
    path.join(REPO_ROOT, 'backend')
);

start(
    'host',
    process.execPath,
    [
        path.join(REPO_ROOT, 'scripts', 'serve-production-build.mjs'),
        '--port',
        String(args.port),
        '--dist',
        args.dist,
        '--api',
        API_ORIGIN,
    ],
    {},
    REPO_ROOT
);

process.on('SIGINT', () => {
    killAll();
    process.exit(130);
});
process.on('SIGTERM', () => {
    killAll();
    process.exit(143);
});

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(origin, timeoutMs = 90_000) {
    const deadline = Date.now() + timeoutMs;
    let lastError = 'no attempt';
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${origin}/api/health`);
            if (res.ok) {
                const body = await res.text();
                console.log(`[agent-gate] health OK: ${body.slice(0, 120)}`);
                return true;
            }
            lastError = `HTTP ${res.status}`;
        } catch (err) {
            lastError = err.message;
        }
        await sleep(500);
    }
    fail(`The stack never became healthy (${origin}/api/health — ${lastError})`);
}

// ---------------------------------------------------------------- the gate

const ready = await waitForHealth(HOST_ORIGIN);
if (!ready) fail('The stack never became healthy.');

// Prove this is the **production** backend and not the development one. In
// development the demo-user directory answers 200; in production it answers
// 403. A 200 here would mean the gate ran against the wrong mode.
try {
    const res = await fetch(`${HOST_ORIGIN}/api/auth/demo-users`);
    const body = await res.text();
    if (res.status !== 403) {
        fail(
            `Expected 403 from /api/auth/demo-users in production mode, got ${res.status}. ` +
                `The backend is not running in production mode — the gate would prove nothing.`
        );
    }
    console.log(`[agent-gate] production mode confirmed: demo-users -> ${res.status} ${body.slice(0, 80)}`);
} catch (err) {
    fail(`Could not check the production-mode marker: ${err.message}`);
}

const pwArgs = [
    PLAYWRIGHT_CLI,
    'test',
    'tests/agents',
    'tests/web-auth-ui.spec.ts',
    '--output=test-results/browser-' + args.project.replace(/[^a-z0-9_-]/gi, '_'),
    `--project=${args.project}`,
    '--reporter=line',
    `--retries=${args.retries}`,
];
if (args.grep) pwArgs.push(`--grep=${args.grep}`);

console.log(`[agent-gate] running: node ${pwArgs.join(' ')}`);

const gate = spawn(process.execPath, pwArgs, {
    cwd: REPO_ROOT,
    env: {
        ...process.env,
        PW_BASE_URL: HOST_ORIGIN,
        PW_API_URL: API_ORIGIN,
    },
    stdio: 'inherit',
});
children.push(gate);

const exitCode = await new Promise((resolve) => {
    gate.on('exit', (code, signal) => resolve(signal ? 1 : (code ?? 1)));
});

killAll();
await sleep(500);

try {
    fs.rmSync(workDir, { recursive: true, force: true });
} catch {
    /* the OS will clean the temp dir eventually */
}

console.log(`[agent-gate] done — exit code ${exitCode}`);
process.exit(exitCode);
