# Failed gate run 1 (light steps, 2026-12-06): gate-driver defects found and fixed

Run: `GATE_EVIDENCE=<tmp> bash backend/scripts/ci/release-gate.sh <step>` per step, on commit `0610e4c`, while the browser suite held the fixture lock.

| Step | Result | Output (verbatim excerpt) | Cause | Fix |
|---|---|---|---|---|
| 04-frontend-tsc | FAIL exit 2 | `tsconfig.json(18,5): error TS5101: Option 'baseUrl' is deprecated and will stop functioning in TypeScript 7.0. … Visit https://aka.ms/ts6` | The root manifest has no TypeScript; `npx tsc` downloaded the newest major (6.x) instead of the pinned 5.9.3 that E2 used | Use `backend/node_modules/.bin/tsc` (5.9.3), print its version |
| 05-frontend-build | PASS | `✓ built in 14.55s` | — | — |
| 06-static-checks | FAIL exit 127 | `timeout: failed to run command 'static_checks': No such file or directory` | `timeout` executes programs, not shell functions | `export -f static_checks migrations`, run as `bash -c <function>` (same defect fixed for step 11) |
| 07-mutation-body | PASS | `OK` | — | — |
| 08-selftests | FAIL exit 2 (correct refusal) | `SafetyError: [secfix-safety] REFUSED: another fixture process holds the lock (pid …, browser acceptance, …); concurrent builds/runs are not allowed` | The browser suite held the fixture lock: the lock refused a concurrent run, as designed | None needed; re-run after the browser suite |
| 14-private-storage | PASS | `private storage check: 5/5 PASS` | — | — |
| 15-dependency-audit | PASS | `dependency audit gate: OK (no undocumented advisory)` | — | — |

Re-run after the fix: 04-frontend-tsc PASS (`Version 5.9.3`, 0 errors); 06-static-checks PASS (27 / 27).
