# Evidence — Phase 7B operator toolkit (synthetic only)

Everything in this folder comes from **synthetic, local** runs: a throwaway PostgreSQL 16 cluster with synthetic data, synthetic
provider exports and an in-memory fake bucket. **No production system, provider, bucket or credential was contacted or used.**
None of it is operational evidence, and it does not complete Phase 7B. Phase 7B remains **PHASE_7B_BLOCKED** (doc `89`).

| File | Content |
|---|---|
| `phase7b-toolkit-tests.log.txt` | `node --test scripts/operations/phase7b-readonly/test/phase7b-toolkit.test.mjs` on the toolkit commit: 14 / 14 pass |
| `launchers-e2e.log.txt` | `phase7b.ps1` (PowerShell 7.4 on Linux) and `phase7b.sh`, driven through a pseudo-terminal against a synthetic cluster. Hidden prompts show `*` or nothing. |
| `sample-sanitized-bundle/` | the sanitized bundle produced by test T07. Evidence class `SYNTHETIC_LOCAL`, determination `PHASE_7B_BLOCKED`. It validates with `validate-bundle.mjs`, and its `manifest.json` checksums are intact (byte-identical copy). |

Temporary paths in the logs are replaced by `<tmp>`. The synthetic passwords were random per run, and the tests verify that
they appear in no output.
