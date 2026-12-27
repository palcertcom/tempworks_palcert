# 114 — Software2 local pilot R2

This working tree combines the verification changes in 112 with the local pilot in 113. Those documents describe earlier runs. R2 carries its run-specific evidence outside Git in the private delivery archive. The base commit is cb0e39a5497f419aff7b5bd125cb9848a8ef44fe. No deployment approval or production schema changes are included.

## Boundaries

- The normal server configuration and the default grants are unchanged. The pilot runs only on a freshly generated loopback fixture. Its one extra permission, finance:bulk-create, is limited to the isolated synthetic Finance role. Startup checks its sole account and tenant. Stop destroys this fixture.
- The dashboard now checks logs:read and restricts callers without full log visibility to their own entries. No selected tenant means no activity. The user directory hides the home agency of a member when it belongs to a different tenant. The member remains visible. Personal account and internal mutation checks are unchanged.
- A platform tenant selection, driver filter and search all apply together to the attendance employee list.
- The browser tour checks drawer operation, page width and actual image and PDF content. PDF bytes come from the existing authenticated API. The optional local viewer uses one bounded page and a bundled worker. The pilot uses it initially. The regular application retains the native viewer by default. Authorization changes immediately hide previously fetched bytes.
- A pilot sign-in never goes into the launcher log. Scripts check process ownership before shutdown. Node 22.13+ on the 22.x line is the tested runtime family.
- Use explicit JWT duration units such as 15m and 7d. Unitless strings have millisecond semantics, including for short durations such as 3600. No changes to expiry policy or deployed sessions are made.

## Acceptance

The API matrix expects 200 or 403 by actor and route, checks the switch and requires 401 after sign-out. Invalid requests are separate negative cases. Two employees, two job advertisements, two vehicles, and a reminder, procurement and preview in A anchor the checks. Platform observations do not count as tenant-policy passes. BD-09 remains a separate decision.

The bulk browser test creates two synthetic records. Run it only on a fresh disposable pilot with the matching Node / Playwright setup, from the backend directory, with a writable output directory. Stop the pilot and discard its data afterwards. No financial operation is performed by the optional general check script.

```bash
SECFIX_PORT=39125 node test/browser/pilot-bulk.mjs /tmp/tw-pilot-evidence
```

Use the delivered Arabic guide for setup and shutdown. Never use a real database URL, restored dump, delivery service or customer file with the pilot.

## Pending decisions

The Tier S compatibility refusal is intentional. See AGENTS.md and documents 101–102 for the separate approval boundary. Do not bypass readiness checks, enable the alternate report engine or apply release migrations to an existing schema. Security and internal notifications keep the approved BD-36 exceptions. Historical KLC attribution cannot be established by a synthetic reproduction. Neither approval for general workflow reversal nor a retention period or real role grants can be inferred from these tests.
