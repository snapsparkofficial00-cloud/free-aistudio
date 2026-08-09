# Bolt's Performance Journal ⚡

This journal contains critical learnings on performance optimization in this codebase.

## 2026-06-20 - Synchronous local JSON database operations
**Learning:** The application uses `fs.readFileSync` and `fs.writeFileSync` in its `readDB` and `writeDB` helper functions to implement a local JSON file database. In Node.js, these synchronous file-system operations are extremely blocking. On cold paths or low load this is not noticeable, but on hot paths (e.g., generating scripts, images, audio, video assembly, or tracking analytics with many concurrent calls) it completely blocks the single-threaded event loop, degrading API response times and preventing concurrent request handling.
**Action:** Implement an in-memory `dbCache` with `structuredClone` to serve read requests instantaneously without disk I/O, and leverage an asynchronous, non-blocking coalescing background write queue with `fs.promises.writeFile`. Ensure process/signal listeners (SIGINT, SIGTERM, SIGHUP, exit) flush the queue synchronously to prevent any data loss.
