-- Report-engine paging reproduction (doc 104). Synthetic data only; throwaway local cluster.
-- Each query below is the SQL shape the engine emits today (reports.service.ts executeReport,
-- saas/reports/runtime/compose-sql.ts), followed by the shape proposed in doc 104.
\set ON_ERROR_STOP 1
\pset footer off
SET client_min_messages = warning;
SELECT version();

CREATE TABLE employees (
  id text PRIMARY KEY, "tenantId" text NOT NULL, "firstName" text, "lastName" text,
  status text, "createdAt" timestamp(3) NOT NULL, "deletedAt" timestamp(3));
CREATE TABLE documents (
  id text PRIMARY KEY, "tenantId" text NOT NULL, "entityId" text, "entityType" text,
  name text, "createdAt" timestamp(3) NOT NULL, "deletedAt" timestamp(3));
-- 9 employees; 6 share one createdAt millisecond (as rows created by one import or one fixture run).
INSERT INTO employees VALUES
 ('e1','t1','A','Adams','ACTIVE',  '2026-01-01 00:00:00.001',NULL),
 ('e2','t1','B','Brown','ACTIVE',  '2026-01-01 00:00:00.002',NULL),
 ('e3','t1','C','Smith','ACTIVE',  '2026-01-01 00:00:00.003',NULL),
 ('e4','t1','D','Smith','INACTIVE','2026-01-01 00:00:00.003',NULL),
 ('e5','t1','E','Smith','ACTIVE',  '2026-01-01 00:00:00.003',NULL),
 ('e6','t1','F','Smith','INACTIVE','2026-01-01 00:00:00.003',NULL),
 ('e7','t1','G','Smith','ACTIVE',  '2026-01-01 00:00:00.003',NULL),
 ('e8','t1','H','Smith',NULL,      '2026-01-01 00:00:00.003',NULL),
 ('e9','t1','I','Young','INACTIVE','2026-01-01 00:00:00.004',NULL);
-- documents: e3 has 3, e4 has 2, e5..e9 none, e1 and e2 one each
INSERT INTO documents VALUES
 ('d1','t1','e3','EMPLOYEE','passport','2026-02-01',NULL),('d2','t1','e3','EMPLOYEE','visa','2026-02-01',NULL),
 ('d3','t1','e3','EMPLOYEE','contract','2026-02-01',NULL),('d4','t1','e4','EMPLOYEE','passport','2026-02-01',NULL),
 ('d5','t1','e4','EMPLOYEE','visa','2026-02-01',NULL),('d6','t1','e1','EMPLOYEE','passport','2026-02-01',NULL),
 ('d7','t1','e2','EMPLOYEE','passport','2026-02-01',NULL);
ANALYZE employees; ANALYZE documents;

-- Walk every page of a query (as an API client paging until `total` is covered) and report
-- how many rows were returned, how many distinct row keys, and how many rows exist.
CREATE FUNCTION walk(q text, keyexpr text, pagesize int, npages int)
RETURNS TABLE(returned bigint, distinct_keys bigint, sequence text) LANGUAGE plpgsql AS $$
DECLARE k int; seq text[] := '{}'; r record;
BEGIN
  FOR k IN 0..npages-1 LOOP
    FOR r IN EXECUTE format('SELECT %s AS key FROM (%s LIMIT %s OFFSET %s) p', keyexpr, q, pagesize, k*pagesize) LOOP
      seq := seq || r.key;
    END LOOP;
  END LOOP;
  RETURN QUERY SELECT cardinality(seq)::bigint, (SELECT count(DISTINCT x) FROM unnest(seq) x), array_to_string(seq, ',');
END $$;

\echo
\echo '=== R1 legacy engine, single-table source, no report sort: fallback ORDER BY createdAt DESC (9 rows, 6 tied)'
SELECT 'today: createdAt DESC' AS ordering, ps AS page_size, w.*
FROM generate_series(1,4) ps,
LATERAL walk($q$SELECT e.id FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL ORDER BY e."createdAt" DESC$q$, 'id', ps, ceil(9.0/ps)::int) w
UNION ALL
SELECT 'proposed: createdAt DESC, id DESC', ps, w.*
FROM generate_series(1,4) ps,
LATERAL walk($q$SELECT e.id FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL ORDER BY e."createdAt" DESC, e."id" DESC$q$, 'id', ps, ceil(9.0/ps)::int) w;

\echo
\echo '=== R1b the same fallback ORDER BY swept over 5..30 rows, 3..n tied rows, page sizes 1..6'
\echo '    (a combination fails when walking all pages returns some row twice, and so misses another)'
CREATE TABLE sweep_rows (id text PRIMARY KEY, "createdAt" timestamp(3) NOT NULL, "deletedAt" timestamp(3));
CREATE TABLE r1b (ordering text, n int, tied int, ps int, returned int, dist int);
DO $$
DECLARE n int; t int; ps int; k int; seq text[]; r text; o text;
BEGIN
  FOR n IN 5..30 LOOP
    FOR t IN 3..n LOOP
      TRUNCATE sweep_rows;
      INSERT INTO sweep_rows SELECT 'e'||lpad(i::text,2,'0'),
        CASE WHEN i <= t THEN timestamp '2026-01-01 00:00:00.003' ELSE timestamp '2026-01-01' + (i||' second')::interval END, NULL
      FROM generate_series(1,n) i;
      FOREACH o IN ARRAY ARRAY['e."createdAt" DESC', 'e."createdAt" DESC, e."id" DESC'] LOOP
        FOR ps IN 1..6 LOOP
          seq := '{}';
          FOR k IN 0..ceil(n::numeric/ps)-1 LOOP
            FOR r IN EXECUTE format('SELECT e.id FROM sweep_rows AS e WHERE e."deletedAt" IS NULL ORDER BY %s LIMIT %s OFFSET %s', o, ps, k*ps) LOOP seq := seq || r; END LOOP;
          END LOOP;
          INSERT INTO r1b VALUES (o, n, t, ps, cardinality(seq), (SELECT count(DISTINCT x) FROM unnest(seq) x));
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
END $$;
SELECT CASE WHEN ordering LIKE '%id%' THEN 'proposed: ' ELSE 'today: ' END || ordering AS ordering,
  count(*) AS combinations, count(*) FILTER (WHERE dist < returned) AS with_a_repeated_row
FROM r1b GROUP BY ordering ORDER BY ordering DESC;
\echo '    first failing combinations (today):'
SELECT n AS rows_total, tied, ps AS page_size, returned, dist AS distinct_rows FROM r1b
WHERE ordering NOT LIKE '%id%' AND dist < returned ORDER BY n, tied, ps LIMIT 5;

\echo
\echo '=== R2 legacy engine, joined source employees_documents (LEFT JOIN, one-to-many), report sort lastName ASC'
\echo '    total today = COUNT(DISTINCT e.id); a client pages until that total is covered'
SELECT
  (SELECT COUNT(DISTINCT e."id") FROM "employees" AS e LEFT JOIN "documents" AS d ON e.id = d."entityId" AND d."entityType" = 'EMPLOYEE' AND d."deletedAt" IS NULL
     WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL) AS total_reported_today,
  (SELECT COUNT(*) FROM "employees" AS e LEFT JOIN "documents" AS d ON e.id = d."entityId" AND d."entityType" = 'EMPLOYEE' AND d."deletedAt" IS NULL
     WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL) AS rows_the_data_query_returns;
SELECT 'today: lastName ASC, pages by distinct total' AS ordering, 3 AS page_size, w.*
FROM walk($q$SELECT e.id || '/' || coalesce(d.id,'-') AS k FROM "employees" AS e LEFT JOIN "documents" AS d ON e.id = d."entityId" AND d."entityType" = 'EMPLOYEE' AND d."deletedAt" IS NULL
  WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL ORDER BY e."lastName" ASC$q$, 'k', 3, ceil(9/3.0)::int) w
UNION ALL
SELECT 'proposed: lastName, e.id, d.id; pages by COUNT(*)', 3, w.*
FROM walk($q$SELECT e.id || '/' || coalesce(d.id,'-') AS k FROM "employees" AS e LEFT JOIN "documents" AS d ON e.id = d."entityId" AND d."entityType" = 'EMPLOYEE' AND d."deletedAt" IS NULL
  WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL ORDER BY e."lastName" ASC, e."id" ASC, d."id" ASC$q$, 'k', 3, ceil(14/3.0)::int) w;

\echo
\echo '=== R3 legacy engine, grouped and aggregated reports (the builder offers both check boxes)'
CREATE TABLE r3 (shape text, outcome text);
DO $$
DECLARE shapes text[][] := ARRAY[
  ['today: GROUP BY status, no report sort (fallback ORDER BY createdAt DESC)',
   $q$SELECT e."status" AS "status", COUNT(e."id") AS "id" FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL GROUP BY e."status" ORDER BY e."createdAt" DESC LIMIT 100 OFFSET 0$q$],
  ['today: COUNT only, no grouping, no report sort',
   $q$SELECT COUNT(e."id") AS "id" FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL ORDER BY e."createdAt" DESC LIMIT 100 OFFSET 0$q$],
  ['today: GROUP BY status, report sort on the aggregated column (raw column emitted)',
   $q$SELECT e."status" AS "status", COUNT(e."id") AS "id" FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL GROUP BY e."status" ORDER BY e."id" ASC LIMIT 100 OFFSET 0$q$],
  ['proposed: GROUP BY status, ORDER BY grouped columns',
   $q$SELECT e."status" AS "status", COUNT(e."id") AS "id" FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL GROUP BY e."status" ORDER BY e."status" ASC LIMIT 100 OFFSET 0$q$],
  ['proposed: COUNT only, no ORDER BY (one row)',
   $q$SELECT COUNT(e."id") AS "id" FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL LIMIT 100 OFFSET 0$q$],
  ['proposed: sort on the aggregate expression, then grouped columns',
   $q$SELECT e."status" AS "status", COUNT(e."id") AS "id" FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL GROUP BY e."status" ORDER BY COUNT(e."id") ASC, e."status" ASC LIMIT 100 OFFSET 0$q$]
]; i int; n int;
BEGIN
  FOR i IN 1..array_length(shapes,1) LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM (%s) x', shapes[i][2]) INTO n;
      INSERT INTO r3 VALUES (shapes[i][1], format('OK, %s row(s)', n));
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO r3 VALUES (shapes[i][1], format('ERROR %s: %s', SQLSTATE, SQLERRM));
    END;
  END LOOP;
END $$;
SELECT * FROM r3;
\echo '    grouped total today = rows on the page; with limit 1 the API reports total 1:'
SELECT 1 AS total_reported_today_with_limit_1,
  (SELECT count(*) FROM (SELECT 1 FROM "employees" AS e WHERE e."tenantId" = 't1' AND e."deletedAt" IS NULL GROUP BY e."status") g) AS groups_that_exist;

\echo
\echo '=== R4 tenant-safe runtime, single-table source: composer emits no ORDER BY at all'
\echo '    page 1 is read, then a user edits a non-sort column of one row on page 1, then pages 2-3 are read'
CREATE TABLE r4 (ordering text, page1 text, pages2_3 text, all_pages text, distinct_keys int);
DO $$
DECLARE q text; o text; p1 text; p23 text; all_ text[];
BEGIN
  FOREACH o IN ARRAY ARRAY['', ' ORDER BY e."createdAt" DESC, e."id" DESC'] LOOP
    q := 'SELECT e.id FROM "employees" e WHERE e."tenantId" = ''t1'' AND e."deletedAt" IS NULL' || o;
    EXECUTE format('SELECT string_agg(id, '','') FROM (%s LIMIT 3 OFFSET 0) p', q) INTO p1;
    -- an ordinary edit between two page requests (status unchanged in value; a new row version is written)
    EXECUTE format('UPDATE employees SET "firstName" = "firstName" WHERE id = (SELECT id FROM (%s LIMIT 1) p)', q);
    EXECUTE format('SELECT string_agg(id, '','') FROM (%s LIMIT 6 OFFSET 3) p', q) INTO p23;
    all_ := string_to_array(p1 || ',' || p23, ',');
    INSERT INTO r4 VALUES (CASE WHEN o = '' THEN 'today: no ORDER BY' ELSE 'proposed: createdAt DESC, id DESC' END,
      p1, p23, array_to_string(all_, ','), (SELECT count(DISTINCT x) FROM unnest(all_) x));
  END LOOP;
END $$;
SELECT * FROM r4;
