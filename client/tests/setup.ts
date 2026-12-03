import { beforeEach } from 'vitest';

// React 18 only allows `act()` outside a DOM test framework when this flag is
// set; without it every act() call warns and updates are not flushed.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node >= 22 defines an experimental global `localStorage` that is only
// populated when `--localstorage-file` is passed. It is `undefined` without
// that flag, and it shadows the jsdom storage the client code expects, so
// `src/services/api.ts` throws "Cannot read properties of undefined (reading
// 'getItem')" while it is being imported — two of the three vitest files
// failed at collection for that reason alone.
//
// Pin the global to jsdom's own Storage. The in-memory fallback is only
// reached if jsdom ever stops shipping one; it implements the Storage
// contract the client uses (get/set/remove/clear/key/length).
function createMemoryStorage(): Storage {
    const data = new Map<string, string>();
    return {
        get length() {
            return data.size;
        },
        clear: () => data.clear(),
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        key: (index: number) => Array.from(data.keys())[index] ?? null,
        removeItem: (key: string) => {
            data.delete(key);
        },
        setItem: (key: string, value: string) => {
            data.set(key, String(value));
        },
    } as Storage;
}

const jsdomWindow = (globalThis as unknown as { window?: Window }).window;
const browserStorage = jsdomWindow?.localStorage ?? createMemoryStorage();

Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: browserStorage,
});

// jsdom ships no IndexedDB, but the realtime hook transitively imports the
// offline storage service (client/src/services/storage.ts) and the Signal
// protocol store. Both resolve their database lazily inside methods, so the
// CORE-07/CORE-08 paths never need it.
//
// The stub below therefore does NOT implement IndexedDB. It only records
// accesses and throws a descriptive error if `open()` is ever reached, so an
// accidental database dependency fails loudly instead of hanging on an
// unimplemented browser API. `coreRealtime.test.ts` asserts the recorded list
// stays empty, which is what keeps the stub honest.
//
// The list lives on globalThis so every module instance of this file (the
// setup file and the test file that imports it) observes the same records.
const ACCESSES_KEY = '__coreRealtimeIndexedDbAccesses';

export const indexedDbAccesses: string[] =
    ((globalThis as unknown as Record<string, string[]>)[ACCESSES_KEY] ??= []);

if (typeof globalThis.indexedDB === 'undefined') {
    Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: {
            open(name: string) {
                indexedDbAccesses.push(`open:${name}`);
                throw new Error(`indexedDB.open("${name}") was reached by a code path that is supposed to be database-free`);
            }
        }
    });
}

// jsdom implements neither `scrollIntoView` nor `scrollTo`, and both are
// called by the chat pane when it renders or when it restores the viewport
// after an older page of history is prepended. Without the stub the effect
// throws and the check fails for a reason that has nothing to do with the
// behaviour under test.
if (typeof Element !== 'undefined') {
    if (!Element.prototype.scrollIntoView) {
        Element.prototype.scrollIntoView = function scrollIntoView() {
            // The viewport does not exist in jsdom; there is nothing to move.
        };
    }
    if (!Element.prototype.scrollTo) {
        Element.prototype.scrollTo = function scrollTo() {
            // As above.
        };
    }
}

// The hook keeps a typing-expiry interval alive between checks; reset the
// document between tests so one check cannot leak listeners into the next.
beforeEach(() => {
    document.body.innerHTML = '';
});
