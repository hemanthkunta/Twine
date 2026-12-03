/**
 * Shared route-contract helpers.
 *
 * These helpers answer one question: does every REST endpoint a client asks
 * for actually exist in the backend?
 *
 *   - `extractRegisteredRoutes()` reads the Express route table (the router in
 *     `backend/src/http/routes.ts` plus anything registered directly on the
 *     app in `backend/src/server.ts`).
 *   - `extractClientEndpoints()` reads a client's API service and finds the
 *     REST calls it makes. Both client styles are understood:
 *       * browser  — `this.request('<path>', { method: 'POST', ... })`
 *       * mobile   — `this.request<T>('POST', '<path>', body)`
 *   - `findMissingEndpoints()` reports every client call that no route answers.
 *
 * The comparison is deliberately literal: a client call only counts as alive
 * when a route with the same HTTP method and the same path shape exists. A
 * WebSocket frame is not a REST route, so a call that is only served over the
 * socket is reported as missing — that is the point of the guard.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Repository root (the folder that holds `backend/`, `client/` and `mobile/`). */
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..', '..');

/** The backend package root (`backend/`). */
export const BACKEND_ROOT = path.resolve(HERE, '..', '..', '..');

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);

/**
 * Sentinel that stands for a runtime value inside a path expression. It never
 * contains a slash, so it always occupies exactly one path segment.
 */
const PARAM = '\u0000param\u0000';

export interface RouteRegistration {
    method: string;
    /** Canonical path: every `:name` segment becomes `:param`. */
    path: string;
    /** The path exactly as it was written in the source. */
    rawPath: string;
    /** File the route was registered in, relative to the repository root. */
    file: string;
    line: number;
}

export interface ClientEndpoint {
    method: string;
    /** Canonical path of the first candidate (`:param` for interpolated segments). */
    path: string;
    /** Every canonical path this call can resolve to (a ternary expands to several). */
    candidates: string[];
    /** The path expression as written in the source. */
    expression: string;
    /** File the call was found in, relative to the repository root. */
    file: string;
    line: number;
}

export interface MissingEndpoint {
    method: string;
    /** Canonical path of the call (`:param` for interpolated segments). */
    path: string;
    /** The path expression as written in the source. */
    expression: string;
    file: string;
    line: number;
}

/** A path relative to the repository root, with POSIX separators. */
export function relativeToRepo(file: string): string {
    return path.relative(REPO_ROOT, file).split(path.sep).join('/');
}

/** 1-based line number of `index` inside `source`. */
export function lineOf(source: string, index: number): number {
    let line = 1;
    for (let i = 0; i < index && i < source.length; i++) {
        if (source[i] === '\n') line++;
    }
    return line;
}

/**
 * Canonicalise a path so two spellings of the same route compare equal.
 *
 * The query string is dropped, `:name` segments become `:param`, an Express
 * wildcard becomes `:param` and every interpolated value becomes `:param` too.
 */
export function canonicalisePath(rawPath: string): string {
    const withoutQuery = rawPath.split('?')[0].split('#')[0];
    const segments = withoutQuery.split('/').filter((segment) => segment.length > 0);
    return '/' + segments.map(canonicaliseSegment).join('/');
}

function canonicaliseSegment(segment: string): string {
    if (segment === '*') return ':param';
    if (segment.includes(PARAM)) return ':param';
    if (/^:[A-Za-z0-9_]+$/.test(segment)) return ':param';
    return segment;
}

/** The files the backend registers its routes in. */
export function defaultRouteFiles(): string[] {
    return [
        path.join(BACKEND_ROOT, 'src', 'http', 'routes.ts'),
        path.join(BACKEND_ROOT, 'src', 'server.ts'),
    ];
}

/**
 * Read the registered routes out of the backend's Express route table.
 *
 * Every `router.get/post/put/delete/patch('<path>')` registration is collected
 * from `backend/src/http/routes.ts`, and every `app.get/post/put/delete/patch`
 * registration from `backend/src/server.ts`.
 */
export function extractRegisteredRoutes(files: string[] = defaultRouteFiles()): RouteRegistration[] {
    const routes: RouteRegistration[] = [];
    for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        const pattern = /\b(?:router|app)\s*\.\s*(get|post|put|delete|patch)\s*\(\s*(['"`])([^'"`]*)\2/g;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(source)) !== null) {
            routes.push({
                method: match[1].toUpperCase(),
                path: canonicalisePath(match[3]),
                rawPath: match[3],
                file: relativeToRepo(file),
                line: lineOf(source, match.index),
            });
        }
    }
    return routes;
}

export interface ExtractOptions {
    /**
     * `auto` (the default) detects the mobile (method-first) style from the
     * call itself; `client` and `mobile` force one style.
     */
    style?: 'auto' | 'client' | 'mobile';
}

/** The result of scanning one client file. */
export interface ClientScanResult {
    /** The calls whose path could be read. */
    endpoints: ClientEndpoint[];
    /**
     * The calls whose path could NOT be read — a bare variable, for example.
     *
     * They are not checked, so they are counted: a client file that quietly
     * stops being scanned would otherwise look clean. They are listed as
     * well, so the report says **which** calls went unchecked.
     */
    unresolved: number;
    /** Where the unchecked calls are. */
    unresolvedCalls: UnresolvedCall[];
}

/** A client call whose path the scanner could not read. */
export interface UnresolvedCall {
    /** The path expression as written in the source. */
    expression: string;
    /** File the call was found in, relative to the repository root. */
    file: string;
    /** 1-based line number of the call. */
    line: number;
}

/**
 * Extract every REST endpoint a client service calls.
 *
 * Calls whose path is not a string literal or a template literal (a variable,
 * for instance) cannot be resolved statically and are counted as unresolved.
 */
export function scanClientEndpoints(file: string, options: ExtractOptions = {}): ClientScanResult {
    const source = fs.readFileSync(file, 'utf8');
    return scanClientSource(source, file, options);
}

/**
 * Scan a source string for client REST calls.
 *
 * The file path is used for the report only — it says where the call was
 * found. Scanning a string (rather than a file) is what lets the guard test
 * its own behaviour on a snippet.
 */
export function scanClientSource(
    source: string,
    file: string,
    options: ExtractOptions = {},
): ClientScanResult {
    const style = options.style ?? 'auto';
    const endpoints: ClientEndpoint[] = [];
    const unresolvedCalls: UnresolvedCall[] = [];
    const context: ScanContext = {
        declarations: collectLocalDeclarations(source),
        blocks: findBlockRanges(source),
    };

    for (const call of findRequestCalls(source)) {
        const parsed = parseRequestCall(call.args, style);
        if (!parsed) {
            unresolvedCalls.push({
                expression: call.args.map((arg) => arg.trim()).join(', '),
                file: relativeToRepo(file),
                line: call.line,
            });
            continue;
        }

        const resolved = evaluatePathExpression(parsed.pathExpression, context, call.index);
        if (!resolved || resolved.length === 0) {
            unresolvedCalls.push({
                expression: parsed.pathExpression.trim(),
                file: relativeToRepo(file),
                line: call.line,
            });
            continue;
        }

        const candidates = resolved.map(canonicalisePath);
        endpoints.push({
            method: parsed.method,
            path: candidates[0],
            candidates,
            expression: parsed.pathExpression.trim(),
            file: relativeToRepo(file),
            line: call.line,
        });
    }

    return {
        endpoints,
        unresolved: unresolvedCalls.length,
        unresolvedCalls,
    };
}

/**
 * Extract every REST endpoint a client service calls.
 *
 * Calls whose path is not a string literal or a template literal (a variable,
 * for instance) cannot be resolved statically and are skipped.
 */
export function extractClientEndpoints(file: string, options: ExtractOptions = {}): ClientEndpoint[] {
    return scanClientEndpoints(file, options).endpoints;
}

/**
 * Scan every TypeScript file in a directory.
 *
 * The browser keeps its API calls in one file (`client/src/services/api.ts`),
 * so the guard could scan that file and be done. The **phone** does not: each
 * feature has its own service module (`mobile/src/services/poll.service.ts`,
 * `groupAdmin.service.ts`, `otp.service.ts`, …) and they all talk to the
 * public `api.call(...)` seam.
 *
 * Scanning only `mobile/src/services/api.ts` therefore left every one of the
 * phone's feature endpoints **unchecked** — a route the backend had dropped
 * would have been noticed in the browser and not on the phone. This scans
 * the whole directory, so both clients are covered.
 */
export function scanClientDirectory(dir: string, options: ExtractOptions = {}): ClientScanResult {
    const files = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.ts'))
        .map((name) => path.join(dir, name));

    const endpoints: ClientEndpoint[] = [];
    const unresolvedCalls: UnresolvedCall[] = [];

    for (const file of files) {
        const scan = scanClientEndpoints(file, options);
        endpoints.push(...scan.endpoints);
        unresolvedCalls.push(...scan.unresolvedCalls);
    }

    return {
        endpoints,
        unresolved: unresolvedCalls.length,
        unresolvedCalls,
    };
}

/**
 * Report every client endpoint that no registered route answers.
 *
 * A route only answers a call when the HTTP method is the same and every path
 * segment lines up: a route parameter (`:param`) accepts any client segment,
 * but a client parameter only matches a route parameter — a client `:param`
 * never matches a route's literal segment, so a typo cannot hide behind it.
 */
export function findMissingEndpoints(
    routes: RouteRegistration[],
    endpoints: ClientEndpoint[]
): MissingEndpoint[] {
    const missing: MissingEndpoint[] = [];

    for (const endpoint of endpoints) {
        const answered = routes.some(
            (route) =>
                route.method === endpoint.method &&
                endpoint.candidates.some((candidate) => routeMatches(route.path, candidate))
        );
        if (!answered) {
            missing.push({
                method: endpoint.method,
                path: endpoint.path,
                expression: endpoint.expression,
                file: endpoint.file,
                line: endpoint.line,
            });
        }
    }

    return missing;
}

/** Does a canonical route path answer a canonical client path? */
export function routeMatches(routePath: string, clientPath: string): boolean {
    const route = routePath.split('/').filter((segment) => segment.length > 0);
    const client = clientPath.split('/').filter((segment) => segment.length > 0);
    if (route.length !== client.length) return false;

    for (let i = 0; i < route.length; i++) {
        if (route[i] === ':param') continue; // a route parameter accepts anything
        if (client[i] === ':param') return false; // a client parameter needs a route parameter
        if (route[i] !== client[i]) return false;
    }
    return true;
}

// ---------------------------------------------------------------------------
// Source scanning
// ---------------------------------------------------------------------------

interface RequestCall {
    args: string[];
    line: number;
    /** Index of the call in the source — it decides which declaration a name refers to. */
    index: number;
}

/** Find every `this.request(...)` / `api.call(...)` call in a source file. */
function findRequestCalls(source: string): RequestCall[] {
    const calls: RequestCall[] = [];
    // Two callee forms:
    //   * `this.request(...)` — the call inside the API client itself.
    //   * `api.call(...)`     — the public seam the mobile's feature services
    //                          use (`poll.service.ts`, `groupAdmin.service.ts`,
    //                          `otp.service.ts`, …).
    //
    // Both are method-first or path-first depending on the client, so the
    // call is parsed, not assumed.
    const pattern = /\b(?:this\s*\.\s*request|api\s*\.\s*call)\b/g;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(source)) !== null) {
        let index = match.index + match[0].length;

        // Skip an optional generic parameter list: `request<T>(...)`.
        if (source[index] === '<') {
            const end = skipGeneric(source, index);
            if (end < 0) continue;
            index = end;
        }

        while (index < source.length && /\s/.test(source[index])) index++;
        if (source[index] !== '(') continue;

        const close = matchBracket(source, index);
        if (close < 0) continue;

        calls.push({
            args: splitArguments(source.slice(index + 1, close)),
            line: lineOf(source, match.index),
            index: match.index,
        });
        pattern.lastIndex = close;
    }

    return calls;
}

/** Skip `<...>` (a generic parameter list) starting at `start`. */
function skipGeneric(source: string, start: number): number {
    let depth = 0;
    // A generic type may span several lines and contain semicolons, so only a
    // runaway scan is treated as "not a generic".
    const limit = Math.min(source.length, start + 2000);
    for (let i = start; i < limit; i++) {
        const ch = source[i];
        if (ch === '<') {
            depth++;
        } else if (ch === '>' && source[i - 1] !== '=') {
            depth--;
            if (depth === 0) return i + 1;
        }
    }
    return -1;
}

/**
 * Find the index of the bracket that closes the one at `openIndex`.
 * Strings, template literals and comments are skipped.
 */
function matchBracket(source: string, openIndex: number): number {
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
    const stack: string[] = [];
    let i = openIndex;

    while (i < source.length) {
        const ch = source[i];

        if (ch === '/' && source[i + 1] === '/') {
            const newline = source.indexOf('\n', i);
            i = newline === -1 ? source.length : newline;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const end = source.indexOf('*/', i + 2);
            i = end === -1 ? source.length : end + 2;
            continue;
        }
        if (ch === '"' || ch === "'") {
            i = skipQuoted(source, i);
            continue;
        }
        if (ch === '`') {
            i = skipTemplate(source, i);
            continue;
        }
        if (pairs[ch]) {
            stack.push(pairs[ch]);
            i++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            const expected = stack.pop();
            if (expected !== ch) return -1;
            if (stack.length === 0) return i;
            i++;
            continue;
        }
        i++;
    }

    return -1;
}

/** Skip a quoted string starting at `start`; returns the index after it. */
function skipQuoted(source: string, start: number): number {
    const quote = source[start];
    let i = start + 1;
    while (i < source.length) {
        if (source[i] === '\\') {
            i += 2;
            continue;
        }
        if (source[i] === quote) return i + 1;
        i++;
    }
    return source.length;
}

/** Skip a template literal starting at `start`; returns the index after it. */
function skipTemplate(source: string, start: number): number {
    let i = start + 1;
    while (i < source.length) {
        if (source[i] === '\\') {
            i += 2;
            continue;
        }
        if (source[i] === '`') return i + 1;
        if (source[i] === '$' && source[i + 1] === '{') {
            const end = matchBracket(source, i + 1);
            if (end < 0) return source.length;
            i = end + 1;
            continue;
        }
        i++;
    }
    return source.length;
}

/** Split an argument list on its top-level commas. */
function splitArguments(text: string): string[] {
    const args: string[] = [];
    let depth = 0;
    let current = '';
    let i = 0;

    while (i < text.length) {
        const ch = text[i];

        if (ch === '"' || ch === "'") {
            const end = skipQuoted(text, i);
            current += text.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '`') {
            const end = skipTemplate(text, i);
            current += text.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '/' && text[i + 1] === '/') {
            const newline = text.indexOf('\n', i);
            const end = newline === -1 ? text.length : newline;
            current += text.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
            const close = text.indexOf('*/', i + 2);
            const end = close === -1 ? text.length : close + 2;
            current += text.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            current += ch;
            i++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            current += ch;
            i++;
            continue;
        }
        if (ch === ',' && depth === 0) {
            args.push(current);
            current = '';
            i++;
            continue;
        }
        current += ch;
        i++;
    }

    if (current.trim().length > 0) args.push(current);
    return args;
}

/**
 * Read the method and the path expression out of a `this.request(...)` call.
 *
 * The mobile helper is method-first (`this.request<T>('POST', path, body)`),
 * the browser helper is path-first (`this.request(path, { method: 'POST' })`).
 */
function parseRequestCall(
    args: string[],
    style: 'auto' | 'client' | 'mobile'
): { method: string; pathExpression: string } | null {
    if (args.length === 0) return null;

    const first = args[0].trim();
    const literal = readStringLiteral(first);
    const looksMobile = literal !== null && HTTP_METHODS.has(literal.value.toUpperCase());
    const useMobile = style === 'mobile' || (style === 'auto' && looksMobile);

    if (useMobile) {
        if (args.length < 2 || literal === null) return null;
        const method = literal.value.toUpperCase();
        if (!HTTP_METHODS.has(method)) return null;
        return { method, pathExpression: args[1].trim() };
    }

    const options = args[1] ?? '';
    return { method: readMethodOption(options) ?? 'GET', pathExpression: first };
}

/** Read a complete string literal; returns null when the text is not one. */
function readStringLiteral(text: string): { value: string } | null {
    const trimmed = text.trim();
    if (trimmed.length < 2) return null;
    const quote = trimmed[0];
    if (quote !== "'" && quote !== '"' && quote !== '`') return null;

    let value = '';
    for (let i = 1; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '\\') {
            const next = trimmed[i + 1];
            value +=
                next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next ?? '';
            i++;
            continue;
        }
        if (ch === quote) {
            // The closing quote has to be the one that closes the opening
            // quote AND end the expression. Without the second test
            // `'/a/' + id + '/b'` would read as one literal, because its
            // first and last characters are both quotes.
            if (trimmed.slice(i + 1).trim().length > 0) return null;
            return { value };
        }
        value += ch;
    }
    return null;
}

/** Read `method: 'POST'` out of an options object; null when there is none. */
function readMethodOption(options: string): string | null {
    const match = /\bmethod\s*:\s*(['"`])([A-Za-z]+)\1/.exec(options);
    if (!match) return null;
    const method = match[2].toUpperCase();
    return HTTP_METHODS.has(method) ? method : null;
}

/**
 * Collect the local declarations that could hold a path expression.
 *
 * The clients build a path in a variable when it has two spellings — a cursor
 * or no cursor, a device id or none:
 *
 *     const url = deviceId
 *       ? `/keys/bundle/${userId}/${deviceId}`
 *       : `/keys/bundle/${userId}`;
 *     return this.request(url);
 *
 * A bare `url` cannot be read as a path, so the call used to go **unchecked**:
 * a route the backend had dropped would have gone unnoticed. The declaration
 * is resolved instead.
 *
 * A **`let`/`var` is never resolved**: it can hold something else by the time
 * the call is made (`path += '&cursor=…'`), so the guard would check a path
 * the client never sends.
 */
function collectLocalDeclarations(source: string): LocalDeclaration[] {
    const declarations: LocalDeclaration[] = [];
    const pattern = /\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(source)) !== null) {
        const kind = match[1];
        const name = match[2];
        const start = match.index + match[0].length;
        const index = match.index;

        if (kind !== 'const') {
            declarations.push({ name, expression: null, index, mutable: true });
            continue;
        }

        const expression = readInitializer(source, start);
        declarations.push({
            name,
            expression: expression && isResolvableInitializer(expression) ? expression : null,
            index,
            mutable: false,
        });
    }

    return declarations;
}

/** A local declaration that could hold a path. */
interface LocalDeclaration {
    name: string;
    /** The initialiser, or null when it cannot be read as a path. */
    expression: string | null;
    /** Where the declaration is in the source. */
    index: number;
    /** A `let`/`var` — never resolved. */
    mutable: boolean;
}

/** A `{ … }` block in the source. */
interface BlockRange {
    /** Index of the opening brace. */
    open: number;
    /** Index of the closing brace. */
    close: number;
}

/**
 * The brace ranges of a source file.
 *
 * The bindings are resolved **lexically**: a declaration is only visible to
 * the code inside the block that declares it. Without this, a `const path`
 * in one method would answer for a `let path` in another — the guard would
 * check a route the client never calls.
 */
function findBlockRanges(source: string): BlockRange[] {
    const ranges: BlockRange[] = [];
    const stack: number[] = [];
    let i = 0;

    while (i < source.length) {
        const ch = source[i];

        if (ch === '"' || ch === "'") {
            i = skipQuoted(source, i);
            continue;
        }
        if (ch === '`') {
            i = skipTemplate(source, i);
            continue;
        }
        if (ch === '/' && source[i + 1] === '/') {
            const newline = source.indexOf('\n', i);
            i = newline === -1 ? source.length : newline;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            i = close === -1 ? source.length : close + 2;
            continue;
        }
        if (ch === '{') {
            stack.push(i);
            i++;
            continue;
        }
        if (ch === '}') {
            const open = stack.pop();
            if (open !== undefined) ranges.push({ open, close: i });
            i++;
            continue;
        }
        i++;
    }

    return ranges;
}

/**
 * The blocks a piece of code sits in, innermost first.
 *
 * The file itself is the outermost block, so a file-level declaration is
 * visible to everything.
 */
function enclosingBlocks(index: number, blocks: BlockRange[]): BlockRange[] {
    const chain = blocks
        .filter((block) => block.open < index && index < block.close)
        .sort((a, b) => b.open - a.open);
    return chain;
}

/**
 * Find the declaration a name refers to at a point in the source.
 *
 * The nearest declaration in the innermost block wins; a block with no
 * declaration of that name defers to the block around it.
 */
function findDeclaration(
    name: string,
    index: number,
    context: ScanContext,
): LocalDeclaration | undefined {
    for (const block of enclosingBlocks(index, context.blocks)) {
        let best: LocalDeclaration | undefined;
        for (const declaration of context.declarations) {
            if (declaration.name !== name) continue;
            if (declaration.index < block.open || declaration.index >= block.close) continue;
            if (declaration.index >= index) continue;
            if (!best || declaration.index > best.index) best = declaration;
        }
        if (best) return best;
    }
    return undefined;
}

/** Everything the path resolver needs to read a source file. */
interface ScanContext {
    declarations: LocalDeclaration[];
    blocks: BlockRange[];
}

/** Read the initialiser of a `const` declaration. */
function readInitializer(source: string, start: number): string | null {
    let i = start;
    while (i < source.length && /\s/.test(source[i])) i++;

    if (i >= source.length) return null;

    // Anything else: read to the end of the statement. A literal is read the
    // same way, because it is usually only the first part of the expression
    // (`'/chats/' + chatId + '/members'`).
    let depth = 0;
    let text = '';
    while (i < source.length) {
        const ch = source[i];

        if (ch === '"' || ch === "'") {
            const end = skipQuoted(source, i);
            text += source.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '`') {
            const end = skipTemplate(source, i);
            text += source.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            text += ch;
            i++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            text += ch;
            i++;
            continue;
        }
        if (ch === ';' && depth === 0) break;

        text += ch;
        i++;

        // A newline ends the declaration when the expression is already
        // complete (TypeScript's automatic semicolon insertion) **and** the
        // next line does not continue it — a ternary or a concatenation split
        // over several lines continues the expression.
        if (
            ch === '\n' &&
            depth === 0 &&
            endsAnExpression(text) &&
            !continuesOnNextLine(source, i)
        ) {
            break;
        }
    }

    const trimmed = text.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Does the expression continue on the next line?
 *
 * A ternary split over several lines (`const path = deviceId\n  ? '/a'\n  :
 * '/b';`) and a concatenation split over several lines both continue it.
 */
function continuesOnNextLine(source: string, index: number): boolean {
    let i = index;

    while (i < source.length) {
        const ch = source[i];

        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        // A line comment ends the line; the declaration is over.
        if (ch === '/' && source[i + 1] === '/') return false;
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            if (close < 0) return false;
            return continuesOnNextLine(source, close + 2);
        }

        return '?:+&|.,='.includes(ch);
    }

    return false;
}

/** Does the text so far end a complete expression? */
function endsAnExpression(text: string): boolean {
    const trimmed = text.trimEnd();
    if (trimmed.length === 0) return false;
    // An operator at the end means the expression continues on the next line.
    if (/[+\-*/%&|?:,=<>!,.]$/.test(trimmed)) return false;
    return /[A-Za-z_$0-9'"`)\]}]$/.test(trimmed);
}

/**
 * Can this initialiser be read as a path expression?
 *
 * A function body, an `await`, a `new` or a class expression cannot: their
 * value is not a path, and guessing would be worse than leaving the call
 * unresolved.
 */
function isResolvableInitializer(expression: string): boolean {
    // The checks run on the code with the literals blanked out: a template
    // literal's own `${…}` braces are part of the path, not a code block.
    const code = stripLiterals(expression);

    if (/=>/.test(code)) return false;
    if (/\b(?:function|await|new|class|import|export)\b/.test(code)) return false;
    if (/[;{}]/.test(code)) return false;

    // A literal path, or a concatenation/ternary built from literals.
    if (/['"`]/.test(expression)) return true;

    // A plain identifier, a member access or a call — a runtime value, which
    // stands for one path parameter.
    return /^[A-Za-z_$][\w$]*(\s*\??\.\s*[A-Za-z_$][\w$]*)*\s*(\([^()]*\))?$/.test(expression);
}

/** Blank out the contents of every string and template literal. */
function stripLiterals(expression: string): string {
    let out = '';
    let i = 0;

    while (i < expression.length) {
        const ch = expression[i];

        if (ch === '"' || ch === "'") {
            const end = skipQuoted(expression, i);
            out += '""';
            i = end;
            continue;
        }
        if (ch === '`') {
            const end = skipTemplate(expression, i);
            out += '``';
            i = end;
            continue;
        }
        out += ch;
        i++;
    }

    return out;
}

/** How deep a chain of local constants may be followed. */
const MAX_BINDING_DEPTH = 5;

/**
 * Resolve a path expression into the candidate paths it can produce.
 *
 * A string literal resolves to itself, a template literal resolves to one
 * candidate per interpolation, and an interpolation without string literals
 * (`${chatId}`, `${encodeURIComponent(userId)}`) becomes one path parameter.
 * An interpolation that chooses between string literals (a ternary such as
 * `${muted ? 'mute' : 'unmute'}`) resolves to one candidate per literal.
 *
 * A **local constant** resolves through its declaration, and a top-level
 * ternary resolves to one candidate per branch.
 *
 * `atIndex` is where in the source the expression sits — it decides which
 * declaration a name refers to.
 */
function evaluatePathExpression(
    expression: string,
    context: ScanContext,
    atIndex: number,
    depth = 0,
): string[] | null {
    const trimmed = expression.trim();
    if (trimmed.length === 0) return null;

    // A local constant: read it through its declaration.
    if (depth < MAX_BINDING_DEPTH && /^[A-Za-z_$][\w$]*$/.test(trimmed)) {
        const declaration = findDeclaration(trimmed, atIndex, context);
        if (declaration && !declaration.mutable && declaration.expression !== null) {
            return evaluatePathExpression(
                declaration.expression,
                context,
                declaration.index,
                depth + 1,
            );
        }
    }

    // A ternary: both spellings are candidates.
    const ternary = splitTernary(trimmed);
    if (ternary) {
        const whenTrue = evaluatePathExpression(
            ternary.whenTrue,
            context,
            atIndex,
            depth + 1,
        );
        const whenFalse = evaluatePathExpression(
            ternary.whenFalse,
            context,
            atIndex,
            depth + 1,
        );
        if (!whenTrue || !whenFalse) return null;
        return [...whenTrue, ...whenFalse];
    }

    if (trimmed.startsWith('`')) return evaluateTemplate(trimmed);

    const literal = readStringLiteral(trimmed);
    if (literal) return [literal.value];

    const operands = splitConcatenation(trimmed);
    if (operands.length < 2) return null;

    const perOperand: string[][] = [];
    for (const operand of operands) {
        const resolved = evaluateOperand(operand);
        if (resolved === null) return null;
        perOperand.push(resolved);
    }

    let combinations: string[][] = [[]];
    for (const options of perOperand) {
        const next: string[][] = [];
        for (const combination of combinations) {
            for (const option of options) next.push([...combination, option]);
        }
        combinations = next;
    }

    return combinations.map((parts) => parts.join(''));
}

/**
 * Split a top-level ternary into its two branches.
 *
 * Only a ternary at the **top level** is split: one inside brackets belongs
 * to a larger expression and is handled there.
 */
function splitTernary(
    expression: string,
): { condition: string; whenTrue: string; whenFalse: string } | null {
    let depth = 0;
    let question = -1;

    for (let i = 0; i < expression.length; i++) {
        const ch = expression[i];

        if (ch === '"' || ch === "'") {
            i = skipQuoted(expression, i) - 1;
            continue;
        }
        if (ch === '`') {
            i = skipTemplate(expression, i) - 1;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            continue;
        }
        if (ch === '?' && depth === 0) {
            // `?.` is optional chaining, `??` is nullish coalescing.
            if (expression[i + 1] === '.' || expression[i + 1] === '?') continue;
            if (expression[i - 1] === '?') continue;
            question = i;
            break;
        }
    }

    if (question < 0) return null;

    // The colon that ends the "when true" branch.
    depth = 0;
    let colon = -1;
    for (let i = question + 1; i < expression.length; i++) {
        const ch = expression[i];

        if (ch === '"' || ch === "'") {
            i = skipQuoted(expression, i) - 1;
            continue;
        }
        if (ch === '`') {
            i = skipTemplate(expression, i) - 1;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            continue;
        }
        if (ch === ':' && depth === 0) {
            colon = i;
            break;
        }
    }

    if (colon < 0) return null;

    return {
        condition: expression.slice(0, question).trim(),
        whenTrue: expression.slice(question + 1, colon).trim(),
        whenFalse: expression.slice(colon + 1).trim(),
    };
}

/** Resolve one operand of a `+` concatenation. */
function evaluateOperand(operand: string): string[] | null {
    const trimmed = operand.trim();
    if (trimmed.startsWith('`')) return evaluateTemplate(trimmed);

    const literal = readStringLiteral(trimmed);
    if (literal) return [literal.value];

    // An identifier, a member access or a call is a runtime value: one path
    // parameter.
    if (/^[A-Za-z_$][\w$]*(\s*\??\.\s*[A-Za-z_$][\w$]*)*\s*(\(.*\))?$/.test(trimmed)) {
        return [PARAM];
    }

    return null;
}

/** Split a `+` concatenation into its operands. */
function splitConcatenation(expression: string): string[] {
    const operands: string[] = [];
    let depth = 0;
    let current = '';
    let i = 0;

    while (i < expression.length) {
        const ch = expression[i];

        if (ch === '"' || ch === "'") {
            const end = skipQuoted(expression, i);
            current += expression.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '`') {
            const end = skipTemplate(expression, i);
            current += expression.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            current += ch;
            i++;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            current += ch;
            i++;
            continue;
        }
        if (ch === '+' && depth === 0) {
            operands.push(current);
            current = '';
            i++;
            continue;
        }
        current += ch;
        i++;
    }

    operands.push(current);
    return operands;
}

/** Resolve a template literal into the candidate paths it can produce. */
function evaluateTemplate(template: string): string[] | null {
    const parts: Array<{ literal: string } | { alts: string[] }> = [];
    let buffer = '';
    let i = 1;

    while (i < template.length) {
        const ch = template[i];

        if (ch === '\\') {
            buffer += template[i + 1] ?? '';
            i += 2;
            continue;
        }
        if (ch === '`') {
            i++;
            break;
        }
        if (ch === '$' && template[i + 1] === '{') {
            if (buffer.length > 0) {
                parts.push({ literal: buffer });
                buffer = '';
            }
            const end = matchBracket(template, i + 1);
            if (end < 0) return null;
            parts.push({ alts: interpolationAlternatives(template.slice(i + 2, end)) });
            i = end + 1;
            continue;
        }
        buffer += ch;
        i++;
    }

    if (buffer.length > 0) parts.push({ literal: buffer });

    let combinations: string[][] = [[]];
    for (const part of parts) {
        const options = 'literal' in part ? [part.literal] : part.alts;
        const next: string[][] = [];
        for (const combination of combinations) {
            for (const option of options) next.push([...combination, option]);
        }
        combinations = next;
    }

    return combinations.map((pieces) => pieces.join(''));
}

/**
 * The values an interpolation can produce.
 *
 * `${chatId}` and `${encodeURIComponent(userId)}` are runtime values and
 * become one path parameter. `${muted ? 'mute' : 'unmute'}` chooses between
 * literal path segments, so it resolves to both.
 */
function interpolationAlternatives(expression: string): string[] {
    const literals = extractStringLiterals(expression);
    const distinct = Array.from(new Set(literals));
    if (distinct.length > 0 && expression.includes('?')) return distinct;
    return [PARAM];
}

/** Every string literal inside an expression. */
function extractStringLiterals(expression: string): string[] {
    const literals: string[] = [];
    let i = 0;

    while (i < expression.length) {
        const ch = expression[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            const end = ch === '`' ? skipTemplate(expression, i) : skipQuoted(expression, i);
            const raw = expression.slice(i + 1, Math.max(i + 1, end - 1));
            literals.push(raw.replace(/\\(['"`\\])/g, '$1'));
            i = end;
            continue;
        }
        i++;
    }

    return literals;
}
