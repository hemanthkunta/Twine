# Local 2 GiB transfer rehearsal

From the repository root on Node 26 with at least 3 GiB free on the current drive, run

    node --max-old-space-size=64 tools/large-transfer/drill.mjs

The drill uses only generated data. It creates a private temporary directory under the working directory and removes it on normal exit or assertion failure. A forced stop of the parent can leave a directory named `.twine-transfer-*` behind. Never stage its contents.

The fixture has 256 ordered parts of 8 MiB each. Each repeats a distinct SHA-256 seed. The sender retains the trusted part manifest and whole-file hash in memory. Each process uses separate 8 MiB source and verification buffers. The rehearsal rejects an out-of-range part, a checksum mismatch, and peak resident memory of 192 MiB or more for either individual process. The reported peak is the larger individual peak, not combined memory.

The first worker exits after 64 committed parts and a torn write. The parent corrupts one committed part, discards the torn write, tests duplicate delivery, reuses 63 verified parts and replaces the rest. It hashes the complete ordered file from disk and compares it to the source. A separate cancellation case checks repeated cleanup of a partial session.

This is a filesystem prototype for a single writer. It does not exercise HTTP, the app's base64 transport, object storage, multiple concurrent accounts, an OS power loss or production retention. The existing app limit stays at 50 MiB. Raising that limit requires end-to-end streaming, authenticated persistent upload sessions, quotas and cleanup in the real clients and gateway.
