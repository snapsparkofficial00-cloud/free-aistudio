# Bolt's Journal - Critical Learnings Only

## 2026-08-07 - [Initial Setup]
**Learning:** Found the backend structure in `server.js` which relies on filesystem JSON databases. Reads and writes are synchronous which could block the event loop on busy endpoints.
**Action:** Identify and optimize synchronous file/DB accesses or other bottlenecks safely.
