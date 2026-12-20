# Earlier negative-control runs (kept as failed / partial run evidence)

These runs are **not** the final result (that is `../nc-final.json`). They are kept because Phase 7A keeps the evidence of failed and partial runs. All times are UTC, 2026-12-06.

| File | Run | What it shows |
|---|---|---|
| `nc-probe.json`, `nc-probe.log` | 06:52, `--only=NC-03B,NC-04` | First probe on disposable copies: both CAUGHT |
| `nc-sigterm.json`, `nc-sigterm.log` | 06:54 | Interruption test: SIGTERM to the runner disposes the copies and reports nothing as caught |
| `nc-full.json`, `nc-full.log`, `nc-run1-invalid-inprocess.log` | 06:55 – 07:04, full run, **stopped, INVALID** | NC-01 – NC-07B were CAUGHT. NC-08, NC-09 and NC-10 were reported NOT_CAUGHT **without the mutation being executed**: ten test files loaded the application in-process from a hard-coded `backend/dist`, so under a control they tested the untouched build while the server ran the mutated copy. That is defect S1 (`68` §2). The run was stopped (SIGTERM to the node process; copies disposed, `.work/nc` removed, `main.js` hash unchanged) and is not counted |
| `nc-probe2.json`, `nc-probe2.log` | 07:05, `--only=NC-08,NC-09,NC-10`, after the fix `e2661b0` | The three controls CAUGHT on assertions once the tests run the disposable copy (`SECFIX_DIST_DIR`) |
