# Bolt's Journal

## 2026-07-28 - [Synchronous Disk I/O Blockage on Single-Threaded Express Server]
**Learning:** In single-threaded environments like Node.js/Express, synchronous file system operations (`fs.readFileSync` and `fs.writeFileSync`) block the entire event loop. In this codebase, the JSON database was read on almost every route and status check, causing substantial O(n) blocking Disk I/O bottlenecks. Caching database states in-memory completely eliminates redundant reads and speeds up routes to O(1) memory lookup times.
**Action:** Implement memory-cached reads and writes for lightweight JSON file-based databases to avoid blocking the main event loop, while keeping writes synchronous to maintain immediate data persistence.
