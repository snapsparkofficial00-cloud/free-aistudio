# Bolt's Journal - Performance Optimizations

This journal contains CRITICAL learnings discovered during performance optimizations.

## 2026-07-30 - Database In-Memory Cache Optimization
**Learning:** In local JSON-based databases, performing synchronous disk reads (`fs.readFileSync`) and JSON parsing on every single request blocks the Node.js event loop, severely degrading API response times and throughput. Additionally, direct cache reference sharing can lead to unintended mutations (state mutation and cache pollution) across different requests if returned objects are mutated. Using an in-memory cache (`dbCache`) with `structuredClone` resolves both problems by eliminating redundant I/O and ensuring complete state isolation.
**Action:** Always implement a cloned in-memory cache layer when dealing with local file-based data storage. Ensure all reads and writes use `structuredClone` to keep the cache clean and prevent memory reference leaks.

## 2026-08-01 - Asynchronous Coalesced Database Writes
**Learning:** While in-memory caching speeds up reads, synchronous file writes (`fs.writeFileSync`) still block the Node.js event loop. Offloading writes to `fs.promises.writeFile` removes this block. Furthermore, using a coalescing queue ensures that rapid back-to-back writes do not flood disk I/O; instead, intermediate stale states are discarded, and only the latest absolute state is persisted in a sequential/non-blocking manner.
**Action:** When persisting in-memory cached state to disk, implement a non-blocking queue that coalesces concurrent/rapid writes and serializes filesystem access per file.

## 2026-08-03 - Redundant Array Scans & Constant Memory Allocation Overhead
**Learning:** Performing multiple sequential array scans (`.filter()`) to compute counts of different categories (like sentiment categories) is a common computational bottleneck. It scales poorly with data size. Doing a single O(N) pass to aggregate metrics in one go dramatically reduces CPU cycles. Additionally, defining keyword lists (like sentiment dictionaries) within function scope triggers re-allocation and garbage collection on every invocation. Scoping these as module-level constants resolves the GC pressure.
**Action:** Always aggregate multiple sub-metrics in a single loop traversal and hoist immutable objects/arrays to module/file-level scope.

## 2026-08-04 - Non-blocking Selective File Reader for Validation
**Learning:** Performing synchronous, full-file reads (`fs.readFileSync`) on multi-megabyte media assets (like video frames or images) merely to check their metadata or magic headers blocks the Node.js event loop and triggers massive, unnecessary memory allocations. This degrades system throughput and causes severe garbage collection pauses. Transitioning validation checks to asynchronous parallel operations (`Promise.all` with `fs.promises.open`) and performing a bounded partial read (reading only the first few bytes) avoids blocking the main thread entirely and keeps the memory footprint virtually zero.
**Action:** When validating file headers, format patterns, or metadata of large files, use asynchronous handles to read only the minimal necessary byte chunk instead of reading full file buffers into memory.
