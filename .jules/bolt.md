# Bolt's Journal - Performance Optimizations

This journal contains CRITICAL learnings discovered during performance optimizations.

## 2026-07-30 - Database In-Memory Cache Optimization
**Learning:** In local JSON-based databases, performing synchronous disk reads (`fs.readFileSync`) and JSON parsing on every single request blocks the Node.js event loop, severely degrading API response times and throughput. Additionally, direct cache reference sharing can lead to unintended mutations (state mutation and cache pollution) across different requests if returned objects are mutated. Using an in-memory cache (`dbCache`) with `structuredClone` resolves both problems by eliminating redundant I/O and ensuring complete state isolation.
**Action:** Always implement a cloned in-memory cache layer when dealing with local file-based data storage. Ensure all reads and writes use `structuredClone` to keep the cache clean and prevent memory reference leaks.
