-- AO-1A revision 2 evidence (tier S, synthetic throwaway clusters; no production object).
-- Shows that a FOREIGN KEY installs internal RI triggers on BOTH the referencing and the referenced table.
-- Run: psql -X -f fk-internal-triggers.sql on an empty throwaway database.
\set ON_ERROR_STOP 1
-- synthetic stand-ins for existing tables
CREATE TABLE tenants (id text PRIMARY KEY);
CREATE TABLE financial_records (id text PRIMARY KEY, amount numeric);
-- new table referencing an existing table (the "kept" pattern)
CREATE TABLE appointments (id text PRIMARY KEY, "tenantId" text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE);
-- new column on an existing table referencing a new table (financial_records.batchId pattern)
CREATE TABLE financial_batches (id text PRIMARY KEY);
ALTER TABLE financial_records ADD COLUMN "batchId" text REFERENCES financial_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE;
SELECT tgrelid::regclass AS on_table, tgname, tgisinternal, tgfoid::regproc AS fn, tgconstraint::regclass IS NOT NULL AS from_constraint
FROM pg_trigger WHERE tgrelid IN ('tenants'::regclass,'financial_records'::regclass) ORDER BY 1,2;
SELECT version();
