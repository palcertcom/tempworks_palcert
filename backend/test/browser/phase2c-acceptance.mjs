// Additional Phase 2C checks share the same real SPA/API and cleanup as 2B.
process.argv[3] = '^P2CBR-';
await import('./phase2b-acceptance.mjs');
