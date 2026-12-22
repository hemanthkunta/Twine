// Verifies the deployment configuration without Docker.
//
// Docker is not available on every machine, so the facts that decide whether a
// cloud deployment is safe are checked here instead — by parsing the Compose
// files and by reading the Dockerfile / .dockerignore:
//
//   1. No file named `docker-compose.override.yml` exists. Compose auto-loads
//      that name, so an override that pins a development TURN secret would
//      silently become part of every production stack.
//   2. The production Compose file requires JWT_SECRET, TURN_SHARED_SECRET and
//      TURN_URLS, and forwards the optional variables.
//   3. The optional coturn file shares the backend's TURN_SHARED_SECRET and
//      carries no literal secret of its own.
//   4. `.dockerignore` excludes `.env` at every depth, so a local environment
//      file cannot be baked into the image.
//
//   node scripts/verify-deploy-config.mjs
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const root = process.cwd();
const failures = [];
const checks = [];

const check = (name, ok, detail = '') => {
    checks.push({ name, ok, detail });
    if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    return ok;
};

const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));

// ── 1. No auto-loaded override file ────────────────────────────────────────
check(
    'docker-compose.override.yml does not exist (Compose would auto-load it)',
    !exists('docker-compose.override.yml'),
    'rename it to docker-compose.coturn.yml and include it explicitly'
);

// ── 2. The production Compose file ─────────────────────────────────────────
const base = parse(read('docker-compose.yml'));
const baseEnv = base?.services?.['aether-app']?.environment ?? [];
check('docker-compose.yml parses', Array.isArray(baseEnv) && baseEnv.length > 0);
check('docker-compose.yml defines no coturn service', !base?.services?.coturn);

const envMap = (list) => {
    const out = {};
    for (const entry of list) {
        const i = String(entry).indexOf('=');
        out[String(entry).slice(0, i)] = String(entry).slice(i + 1);
    }
    return out;
};
const baseVars = envMap(baseEnv);

for (const required of ['JWT_SECRET', 'TURN_SHARED_SECRET', 'TURN_URLS']) {
    const value = baseVars[required] ?? '';
    check(
        `${required} is required by docker-compose.yml`,
        value.includes(':?'),
        `got "${value}"`
    );
}
check('NODE_ENV is production in the image', baseVars.NODE_ENV === 'production', baseVars.NODE_ENV);
check(
    'SEED_DEMO_USERS is forwarded and defaults to false',
    (baseVars.SEED_DEMO_USERS ?? '').includes('${SEED_DEMO_USERS:-false}'),
    baseVars.SEED_DEMO_USERS
);
for (const optional of [
    'EMAIL_PROVIDER',
    'EMAIL_SMTP_HOST',
    'EMAIL_SMTP_PORT',
    'EMAIL_SMTP_USER',
    'EMAIL_SMTP_PASSWORD',
    'EMAIL_SMTP_FROM',
    'SMS_PROVIDER',
    'TWILIO_ACCOUNT_SID',
    'VONAGE_API_KEY',
    'VAPID_PUBLIC_KEY',
    'VAPID_PRIVATE_KEY',
    'REDIS_PASSWORD',
    'LOG_LEVEL',
    'METERED_API_KEY',
    'MEDIA_BACKEND',
    'MEDIA_S3_ENDPOINT',
    'MEDIA_S3_BUCKET',
    'MEDIA_S3_ACCESS_KEY_ID',
    'MEDIA_S3_SECRET_ACCESS_KEY',
    'MEDIA_PUBLIC_BASE_URL',
]) {
    check(`${optional} is forwarded to the container`, optional in baseVars);
}

// The free defaults have to stay free: email delivers the one-time code
// without a per-message gateway, and local disk holds the media without an
// egress bill. A paid provider is allowed — it is just not the default.
check(
    'the one-time code is delivered by email by default (no paid SMS gateway)',
    (baseVars.EMAIL_PROVIDER ?? '').includes('${EMAIL_PROVIDER:-'),
    baseVars.EMAIL_PROVIDER
);
check(
    'media lives on local disk by default',
    (baseVars.MEDIA_BACKEND ?? '').includes('${MEDIA_BACKEND:-local}'),
    baseVars.MEDIA_BACKEND
);
check('the database lives on a named volume', JSON.stringify(base?.volumes ?? {}).includes('aether_data'));
check('the uploads live on a named volume', JSON.stringify(base?.volumes ?? {}).includes('aether_uploads'));

// ── 3. The optional coturn file ────────────────────────────────────────────
const coturnPath = 'docker-compose.coturn.yml';
if (check('docker-compose.coturn.yml exists', exists(coturnPath))) {
    const raw = read(coturnPath);
    const coturn = parse(raw);
    const coturnEnv = envMap(coturn?.services?.coturn?.environment ?? []);
    const appEnv = envMap(coturn?.services?.['aether-app']?.environment ?? []);

    check('coturn parses and defines the coturn service', !!coturn?.services?.coturn);
    check(
        'coturn takes the TURN secret from the environment',
        (coturnEnv.TURN_SHARED_SECRET ?? '').includes('${TURN_SHARED_SECRET:?'),
        coturnEnv.TURN_SHARED_SECRET
    );
    check(
        'the coturn static-auth-secret is the same environment variable',
        String(coturn?.services?.coturn?.command ?? '').includes('--static-auth-secret=${TURN_SHARED_SECRET:?')
    );
    check(
        'the backend and coturn share one TURN secret',
        coturnEnv.TURN_SHARED_SECRET === appEnv.TURN_SHARED_SECRET
    );
    check(
        'the coturn file does not override TURN_URLS',
        !('TURN_URLS' in appEnv),
        'TURN_URLS is handed to the browser, so it must name a public address'
    );
    check(
        'coturn carries no literal secret',
        !/dev-turn|static-auth-secret=[a-z0-9]{8,}/i.test(raw),
        'a literal TURN secret would ship to production'
    );
    check('the coturn realm is configurable', (coturnEnv.REALM ?? '').includes('${TURN_REALM:-'));
}

// ── 4. The build context excludes local environment files ──────────────────
const dockerignore = read('.dockerignore')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
check('.dockerignore excludes **/.env', dockerignore.includes('**/.env'));
check('.dockerignore excludes **/.env.local', dockerignore.includes('**/.env.local'));
check('.dockerignore excludes the root .env', dockerignore.includes('.env'));

// ── 5. The image serves the client and the API from one process ────────────
const dockerfile = read('Dockerfile');
check('the Dockerfile copies the client build into the runner', dockerfile.includes('/app/client/dist ./public'));
check('the Dockerfile runs as the unprivileged node user', /USER\s+node/.test(dockerfile));
check('the Dockerfile has a health check', dockerfile.includes('/api/health'));

// The deployment job must wait for recovery to succeed before publishing.
const workflow = parse(read('.github/workflows/main_twine-app.yml'));
const browserWorkflow = parse(read('.github/workflows/main_agent-e2e.yml'));
check('Azure requires the browser replay and delayed history checks',
    workflow.jobs.deploy.needs.includes('browser-tests') &&
    workflow.jobs['browser-tests'].uses === './.github/workflows/main_agent-e2e.yml' &&
    Object.values(browserWorkflow.jobs).some(job => job.steps?.some(step =>
        step.run === 'node backend/scripts/browser-replay.mjs' && !step['continue-on-error'] && !step.if)));
const build = workflow.jobs.build;
const recoveryIndex = build.steps.findIndex(step => /(?:^|\n)\s*npm run test:recovery\s*$/m.test(step.run ?? ''));
const uploadIndex = build.steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'));
check('Azure deployment requires a successful build', workflow.jobs.deploy.needs.includes('build') &&
    !build['continue-on-error'] &&
    workflow.jobs.deploy.if === "github.ref == 'refs/heads/main' && github.event_name != 'pull_request'");
check('Both mobile exports and tests gate deployment',workflow.jobs.deploy.needs.includes('mobile') &&
    !workflow.jobs.mobile.if && !workflow.jobs.mobile['continue-on-error'] &&
    workflow.jobs.mobile.steps.some(s=>s.run==='npm test -- --runInBand' && !s.if && !s['continue-on-error']) &&
    workflow.jobs.mobile.steps.some(s=>s.run?.includes('for platform in android ios') && !s.if && !s['continue-on-error']));
check('encrypted recovery runs before artifact upload', recoveryIndex >= 0 && recoveryIndex < uploadIndex &&
    !build.steps[recoveryIndex].if && !build.steps[recoveryIndex]['continue-on-error']);
const assembly = build.steps.find(step => step.run?.includes('cp -R backend/dist'))?.run ?? '';
check('Azure package includes the recovery CLI and its imports',
    ['scripts/sqlite-snapshot.mjs','scripts/recovery.mjs','tools/postgres-rehearsal/integrity.mjs']
        .every(file => assembly.includes(file) && fs.existsSync(path.join(root,file))));

// ── report ─────────────────────────────────────────────────────────────────
for (const c of checks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.ok || !c.detail ? '' : ` — ${c.detail}`}`);
}
console.log(`\nTotal checks: ${checks.length} | Failed: ${failures.length}`);
if (failures.length > 0) {
    console.error('\nDeployment configuration problems:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
}
console.log('All deployment-configuration checks passed.');
