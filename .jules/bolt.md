# Bolt's Journal

## 2026-07-30 - [Performance vs Safety: Deep Cloning with structuredClone]
**Learning:** In single-threaded Express servers, synchronous Disk I/O (`fs.readFileSync` and `fs.writeFileSync`) on every database read blocks the main thread. While caching in-memory is essential, returning direct references causes cache state pollution/leaks. Using `structuredClone` is standard for safety across complex objects, but has serialization/CPU overhead that scales with object depth and array size. For highly serialized data paths, caching raw string data and doing a standard `JSON.parse` on read can be up to 2x faster than `structuredClone` while still preventing cache pollution.
**Action:** Use in-memory caching to eliminate blocking Disk I/O. For standard usage, use `structuredClone` for deep copying. For extreme hot paths or larger simple JSON datasets, consider raw string parsing in-memory to bypass both disk I/O and clone overhead.
