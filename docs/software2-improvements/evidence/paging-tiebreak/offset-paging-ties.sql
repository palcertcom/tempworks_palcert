CREATE TABLE employees (id text PRIMARY KEY, "createdAt" timestamp(3) NOT NULL);
-- 9 synthetic rows: 6 share one timestamp, as when the fixture creates rows within the same millisecond
INSERT INTO employees VALUES
 ('e1','2026-01-01 00:00:00.001'),('e2','2026-01-01 00:00:00.002'),
 ('e3','2026-01-01 00:00:00.003'),('e4','2026-01-01 00:00:00.003'),('e5','2026-01-01 00:00:00.003'),
 ('e6','2026-01-01 00:00:00.003'),('e7','2026-01-01 00:00:00.003'),('e8','2026-01-01 00:00:00.003'),
 ('e9','2026-01-01 00:00:00.004');
ANALYZE employees;
CREATE FUNCTION pages(tiebreak boolean) RETURNS TABLE(distinct_rows bigint, total bigint, sequence text) LANGUAGE plpgsql AS $$
DECLARE k int; r text; seq text[] := '{}';
BEGIN
  FOR k IN 0..8 LOOP
    IF tiebreak THEN EXECUTE format('SELECT id FROM employees ORDER BY "createdAt" ASC, id ASC LIMIT 1 OFFSET %s', k) INTO r;
    ELSE EXECUTE format('SELECT id FROM employees ORDER BY "createdAt" ASC LIMIT 1 OFFSET %s', k) INTO r; END IF;
    seq := seq || r;
  END LOOP;
  RETURN QUERY SELECT (SELECT count(DISTINCT x) FROM unnest(seq) x), (SELECT count(*) FROM employees), array_to_string(seq, ',');
END $$;
SELECT 'createdAt only' AS ordering, * FROM pages(false)
UNION ALL SELECT 'createdAt, id', * FROM pages(true);
