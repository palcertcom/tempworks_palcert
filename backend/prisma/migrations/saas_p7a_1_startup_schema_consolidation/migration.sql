-- =============================================================================
-- saas_p7a_1_startup_schema_consolidation — Phase 7A (L-1 / P7-MIG-01)
-- =============================================================================
-- Moves EVERY schema statement the application used to execute at start-up
-- (src/main.ts runStartupMigrations, PrismaService dropPolymorphicFkConstraints
-- and healAdditiveDrift — 211 statements, captured verbatim from revision
-- HEAD by scripts/release/lib/capture-startup-ddl.mjs) into one controlled
-- migration. From this release the application performs no DDL at start-up;
-- it only checks, read-only, that the schema is ready (src/schema/).
--
-- Order: runs FIRST among the release migrations — the later ones
-- (saas_sec35 … saas_twp6_5) were written for databases on which these
-- start-up statements had already run.
--
-- Idempotent: every statement is IF NOT EXISTS / guarded, so on a database
-- that already booted an earlier release it changes nothing; on a database
-- that never did (a fresh install from the baseline) it creates the objects.
--
-- Each block carries the ids of the captured statements it accounts for:
--   KEEP      copied byte-for-byte
--   REPLACE   same effect, set-based / guarded form (seeds keep the existing
--             values exactly; "updatedAt" is given explicitly — FIX-01)
--   EXCLUDED  not carried over (the destructive "phantom profile-photo"
--             DELETE; historical data is preserved)
-- Traceability table: docs/software2-improvements/69-*.md.
--
-- No down migration: removing these objects would drop columns that hold
-- data. Recovery is forward-only (doc 69) or a restore.
-- =============================================================================
BEGIN;

-- [S001, S002] REPLACE — applicants.email must not be unique (same effect as the start-up lookup + per-row DROP)
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT con.conname FROM pg_constraint con
             JOIN pg_class rel ON rel.oid = con.conrelid
             JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
            WHERE rel.relname = 'applicants' AND rel.relnamespace = current_schema()::regnamespace
              AND att.attname = 'email' AND con.contype = 'u' LOOP
    EXECUTE format('ALTER TABLE "applicants" DROP CONSTRAINT %I', r.conname);
  END LOOP;
  FOR r IN SELECT i.relname AS indexname FROM pg_index ix
             JOIN pg_class t ON t.oid = ix.indrelid
             JOIN pg_class i ON i.oid = ix.indexrelid
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
            WHERE t.relname = 'applicants' AND t.relnamespace = current_schema()::regnamespace
              AND a.attname = 'email' AND ix.indisunique LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', r.indexname);
  END LOOP;
END $$;

-- [S003] KEEP — main.ts runStartupMigrations
CREATE TABLE IF NOT EXISTS "application_drafts" (
        "id"          text PRIMARY KEY,
        "createdById" text NOT NULL UNIQUE,
        "jobAdId"     text,
        "formData"    jsonb NOT NULL DEFAULT '{}'::jsonb,
        "createdAt"   timestamptz NOT NULL DEFAULT now(),
        "updatedAt"   timestamptz NOT NULL DEFAULT now()
      );

-- [S004] KEEP — main.ts runStartupMigrations
ALTER TABLE "application_drafts"
        ADD COLUMN IF NOT EXISTS "photoUrl"  text;

-- [S005] KEEP — main.ts runStartupMigrations
ALTER TABLE "application_drafts"
        ADD COLUMN IF NOT EXISTS "documents" jsonb NOT NULL DEFAULT '[]'::jsonb;

-- [S006] KEEP — main.ts runStartupMigrations
ALTER TABLE "applicants"
        ADD COLUMN IF NOT EXISTS "createdById" text,
        ADD COLUMN IF NOT EXISTS "source"      text NOT NULL DEFAULT 'STAFF_CREATED';

-- [S007] KEEP — main.ts runStartupMigrations
ALTER TABLE "employees"
        ADD COLUMN IF NOT EXISTS "createdById" text,
        ADD COLUMN IF NOT EXISTS "source"      text NOT NULL DEFAULT 'STAFF_CREATED';

-- [S008] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'applicants_createdById_fkey') THEN
          ALTER TABLE "applicants"
            ADD CONSTRAINT "applicants_createdById_fkey"
            FOREIGN KEY ("createdById") REFERENCES "users"(id) ON DELETE SET NULL;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employees_createdById_fkey') THEN
          ALTER TABLE "employees"
            ADD CONSTRAINT "employees_createdById_fkey"
            FOREIGN KEY ("createdById") REFERENCES "users"(id) ON DELETE SET NULL;
        END IF;
      END $$;

-- [S009] KEEP — main.ts runStartupMigrations
ALTER TABLE "employees"
        ADD COLUMN IF NOT EXISTS "applicationData" jsonb;

-- [S010] KEEP — main.ts runStartupMigrations
CREATE TABLE IF NOT EXISTS "financial_record_deductions" (
        "id"                text PRIMARY KEY,
        "financialRecordId" text NOT NULL,
        "amount"            numeric(10,2) NOT NULL,
        "deductionDate"     timestamptz NOT NULL,
        "payrollReference"  text,
        "notes"             text,
        "createdById"       text,
        "createdAt"         timestamptz NOT NULL DEFAULT now()
      );

-- [S011] KEEP — main.ts runStartupMigrations
CREATE INDEX IF NOT EXISTS "financial_record_deductions_financialRecordId_idx"
        ON "financial_record_deductions"("financialRecordId");

-- [S012] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_record_deductions_financialRecordId_fkey') THEN
          ALTER TABLE "financial_record_deductions"
            ADD CONSTRAINT "financial_record_deductions_financialRecordId_fkey"
            FOREIGN KEY ("financialRecordId") REFERENCES "financial_records"(id) ON DELETE CASCADE;
        END IF;
      END $$;

-- [S013] KEEP — main.ts runStartupMigrations
INSERT INTO "financial_record_deductions" (id, "financialRecordId", amount, "deductionDate", "payrollReference")
      SELECT gen_random_uuid()::text, id, "deductionAmount", COALESCE("deductionDate", "updatedAt"), "payrollReference"
      FROM "financial_records" r
      WHERE "deductionAmount" IS NOT NULL
        AND "deductionAmount" > 0
        AND NOT EXISTS (
          SELECT 1 FROM "financial_record_deductions" d WHERE d."financialRecordId" = r.id
        );

-- [S014] KEEP — main.ts runStartupMigrations
CREATE TABLE IF NOT EXISTS "finance_transaction_types" (
        "id"        text PRIMARY KEY,
        "name"      text NOT NULL UNIQUE,
        "isActive"  boolean NOT NULL DEFAULT true,
        "sortOrder" integer NOT NULL DEFAULT 100,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      );

-- [S015, S016, S017, S018, S019, S020, S021, S022, S023, S024, S025, S026, S027] REPLACE — seed the existing defaults once, only when the table is empty; "updatedAt" given explicitly (FIX-01)
INSERT INTO "finance_transaction_types" (id, name, "sortOrder", "updatedAt")
SELECT gen_random_uuid()::text, v.name, v.sortOrder, now()
  FROM (VALUES
    ('Cash Advance', 0),
    ('Visa Fee', 10),
    ('Work Permit Fee', 20),
    ('Accommodation Cost', 30),
    ('Translation Fees', 40),
    ('Other Official Documents Fees', 50),
    ('Insurance Fees', 60),
    ('Medical Report Fees', 70),
    ('Transport Cost', 80),
    ('Fine/Penalty', 90),
    ('Equipment', 100),
    ('Other', 110)
  ) AS v(name, sortOrder)
 WHERE NOT EXISTS (SELECT 1 FROM "finance_transaction_types")
ON CONFLICT (name) DO NOTHING;

-- [S028] KEEP — main.ts runStartupMigrations
ALTER TABLE "attendance_records"
        ADD COLUMN IF NOT EXISTS "breakIn"  text,
        ADD COLUMN IF NOT EXISTS "breakOut" text;

-- [S029] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_enum e
            JOIN pg_type t ON e.enumtypid = t.oid
            WHERE t.typname = 'AttendanceStatus' AND e.enumlabel = 'OFF'
          ) THEN
            EXECUTE 'ALTER TYPE "AttendanceStatus" ADD VALUE ''OFF'' ';
          END IF;
        END $$;

-- [S030] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_enum e
            JOIN pg_type t ON e.enumtypid = t.oid
            WHERE t.typname = 'AttendanceStatus' AND e.enumlabel = 'VACATION'
          ) THEN
            EXECUTE 'ALTER TYPE "AttendanceStatus" ADD VALUE ''VACATION'' ';
          END IF;
        END $$;

-- [S031] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_enum e
            JOIN pg_type t ON e.enumtypid = t.oid
            WHERE t.typname = 'AttendanceStatus' AND e.enumlabel = 'SICK'
          ) THEN
            EXECUTE 'ALTER TYPE "AttendanceStatus" ADD VALUE ''SICK'' ';
          END IF;
        END $$;

-- [S032] KEEP — main.ts runStartupMigrations
CREATE TABLE IF NOT EXISTS "attendance_locked_periods" (
        "id"         text PRIMARY KEY,
        "year"       integer NOT NULL,
        "month"      integer NOT NULL,
        "lockedById" text,
        "lockedAt"   timestamptz NOT NULL DEFAULT now(),
        "reason"     text
      );

-- [S033] KEEP — main.ts runStartupMigrations
CREATE INDEX IF NOT EXISTS "attendance_locked_periods_year_month_idx"
        ON "attendance_locked_periods"("year", "month");

-- [S034] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_locked_periods_lockedById_fkey') THEN
          ALTER TABLE "attendance_locked_periods"
            ADD CONSTRAINT "attendance_locked_periods_lockedById_fkey"
            FOREIGN KEY ("lockedById") REFERENCES "users"(id) ON DELETE SET NULL;
        END IF;
      END $$;

-- [S035] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'WorkHistoryEventType') THEN
          CREATE TYPE "WorkHistoryEventType" AS ENUM (
            'NEW_CONTRACT', 'PROBATION_START', 'PROBATION_END',
            'END_OF_CONTRACT', 'UNPAID_LEAVE_START', 'UNPAID_LEAVE_END',
            'TERMINATED'
          );
        END IF;
      END $$;

-- [S036] KEEP — main.ts runStartupMigrations
CREATE TABLE IF NOT EXISTS "employee_work_history" (
        "id"           text PRIMARY KEY,
        "employeeId"   text NOT NULL,
        "date"         date NOT NULL,
        "eventType"    "WorkHistoryEventType" NOT NULL,
        "description"  text,
        "createdById"  text,
        "approvedById" text,
        "createdAt"    timestamptz NOT NULL DEFAULT now(),
        "updatedAt"    timestamptz NOT NULL DEFAULT now(),
        "deletedAt"    timestamptz,
        "deletedBy"    text
      );

-- [S037] KEEP — main.ts runStartupMigrations
CREATE INDEX IF NOT EXISTS "employee_work_history_employeeId_date_idx"
        ON "employee_work_history"("employeeId", "date");

-- [S038] KEEP — main.ts runStartupMigrations
CREATE INDEX IF NOT EXISTS "employee_work_history_eventType_idx"
        ON "employee_work_history"("eventType");

-- [S039] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_work_history_employeeId_fkey') THEN
          ALTER TABLE "employee_work_history"
            ADD CONSTRAINT "employee_work_history_employeeId_fkey"
            FOREIGN KEY ("employeeId") REFERENCES "employees"(id) ON DELETE CASCADE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_work_history_createdById_fkey') THEN
          ALTER TABLE "employee_work_history"
            ADD CONSTRAINT "employee_work_history_createdById_fkey"
            FOREIGN KEY ("createdById") REFERENCES "users"(id) ON DELETE SET NULL;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_work_history_approvedById_fkey') THEN
          ALTER TABLE "employee_work_history"
            ADD CONSTRAINT "employee_work_history_approvedById_fkey"
            FOREIGN KEY ("approvedById") REFERENCES "users"(id) ON DELETE SET NULL;
        END IF;
      END $$;

-- [S040] KEEP — main.ts runStartupMigrations
CREATE TABLE IF NOT EXISTS "employee_work_history_attachments" (
        "id"            text PRIMARY KEY,
        "workHistoryId" text NOT NULL,
        "name"          text NOT NULL,
        "fileUrl"       text NOT NULL,
        "mimeType"      text,
        "fileSize"      integer,
        "uploadedById"  text,
        "createdAt"     timestamptz NOT NULL DEFAULT now(),
        "deletedAt"     timestamptz
      );

-- [S041] KEEP — main.ts runStartupMigrations
CREATE INDEX IF NOT EXISTS "employee_work_history_attachments_workHistoryId_idx"
        ON "employee_work_history_attachments"("workHistoryId");

-- [S042] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_work_history_attachments_workHistoryId_fkey') THEN
          ALTER TABLE "employee_work_history_attachments"
            ADD CONSTRAINT "employee_work_history_attachments_workHistoryId_fkey"
            FOREIGN KEY ("workHistoryId") REFERENCES "employee_work_history"(id) ON DELETE CASCADE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_work_history_attachments_uploadedById_fkey') THEN
          ALTER TABLE "employee_work_history_attachments"
            ADD CONSTRAINT "employee_work_history_attachments_uploadedById_fkey"
            FOREIGN KEY ("uploadedById") REFERENCES "users"(id) ON DELETE SET NULL;
        END IF;
      END $$;

-- [S043] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_enum e
          JOIN pg_type t ON e.enumtypid = t.oid
          WHERE t.typname = 'CandidateProgressStatus' AND e.enumlabel = 'IN_PROGRESS'
        ) THEN
          EXECUTE 'ALTER TYPE "CandidateProgressStatus" ADD VALUE ''IN_PROGRESS'' ';
        END IF;
      END $$;

-- [S044] KEEP — main.ts runStartupMigrations
ALTER TABLE "workflow_stages"
        ADD COLUMN IF NOT EXISTS "responsibleAny" boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS "minApprovals"   integer NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS "approvalMode"   text    NOT NULL DEFAULT 'ANY';

-- [S045] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'employee_work_history'
            AND column_name = 'eventType'
            AND data_type = 'USER-DEFINED'
        ) THEN
          ALTER TABLE "employee_work_history"
            ALTER COLUMN "eventType" TYPE text USING "eventType"::text;
        END IF;
      END $$;

-- [S046] KEEP — main.ts runStartupMigrations
CREATE TABLE IF NOT EXISTS "work_history_event_types" (
        "id"        text PRIMARY KEY,
        "value"     text NOT NULL UNIQUE,
        "label"     text NOT NULL,
        "isActive"  boolean NOT NULL DEFAULT true,
        "sortOrder" integer NOT NULL DEFAULT 100,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      );

-- [S047, S048, S049, S050, S051, S052, S053, S054] REPLACE — seed the existing defaults once, only when the table is empty; "updatedAt" given explicitly (FIX-01)
INSERT INTO "work_history_event_types" (id, value, label, "sortOrder", "updatedAt")
SELECT gen_random_uuid()::text, v.value, v.label, v.sortOrder, now()
  FROM (VALUES
    ('NEW_CONTRACT', 'New Contract', 0),
    ('PROBATION_START', 'Probation Period Start', 10),
    ('PROBATION_END', 'Probation Period End', 20),
    ('END_OF_CONTRACT', 'End of Contract', 30),
    ('UNPAID_LEAVE_START', 'Unpaid Leave Start', 40),
    ('UNPAID_LEAVE_END', 'Unpaid Leave End', 50),
    ('TERMINATED', 'Terminated', 60)
  ) AS v(value, label, sortOrder)
 WHERE NOT EXISTS (SELECT 1 FROM "work_history_event_types")
ON CONFLICT (value) DO NOTHING;

-- [S055] KEEP — main.ts runStartupMigrations
DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'vehicles' AND column_name = 'status' AND udt_name = 'VehicleStatus'
        ) THEN
          ALTER TABLE "vehicles" ALTER COLUMN "status" DROP DEFAULT;
          ALTER TABLE "vehicles" ALTER COLUMN "status" TYPE text USING "status"::text;
          ALTER TABLE "vehicles" ALTER COLUMN "status" SET DEFAULT 'ACTIVE';
        END IF;
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'vehicles' AND column_name = 'fuelType' AND udt_name = 'FuelType'
        ) THEN
          ALTER TABLE "vehicles" ALTER COLUMN "fuelType" TYPE text USING "fuelType"::text;
        END IF;
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'vehicles' AND column_name = 'type' AND udt_name = 'VehicleType'
        ) THEN
          ALTER TABLE "vehicles" ALTER COLUMN "type" TYPE text USING "type"::text;
          ALTER TABLE "vehicles" ALTER COLUMN "type" SET DEFAULT 'Truck';
          -- Convert legacy SCREAMING_SNAKE_CASE codes to the human-friendly
          -- labels that match the seeded vehicle.vehicleTypes lookup, so
          -- existing rows render correctly in the new dropdowns.
          UPDATE "vehicles" SET "type" = CASE "type"
            WHEN 'TRUCK'                THEN 'Truck'
            WHEN 'CAR'                  THEN 'Car'
            WHEN 'VAN'                  THEN 'Van'
            WHEN 'TANKER'               THEN 'Tanker'
            WHEN 'TRAILER'              THEN 'Trailer'
            WHEN 'REFRIGERATED_TRAILER' THEN 'Refrigerated Trailer'
            WHEN 'SPECIALTY'            THEN 'Specialty'
            ELSE "type"
          END;
        END IF;
      END $$;

-- [S056] KEEP — main.ts runStartupMigrations
ALTER TABLE "vehicles"
        ADD COLUMN IF NOT EXISTS "licensePlate"               text,
        ADD COLUMN IF NOT EXISTS "fuelCapacity"               double precision,
        ADD COLUMN IF NOT EXISTS "registrationExpiryDate"     date,
        ADD COLUMN IF NOT EXISTS "purchaseOrder"              text,
        ADD COLUMN IF NOT EXISTS "purchaseDate"               date,
        ADD COLUMN IF NOT EXISTS "purchaseCost"               double precision,
        ADD COLUMN IF NOT EXISTS "purchaseContract"           text,
        ADD COLUMN IF NOT EXISTS "vendorName"                 text,
        ADD COLUMN IF NOT EXISTS "vendorAddress"              text,
        ADD COLUMN IF NOT EXISTS "insurancePolicyNumber"      text,
        ADD COLUMN IF NOT EXISTS "insuranceCompany"           text,
        ADD COLUMN IF NOT EXISTS "insuranceType"              text,
        ADD COLUMN IF NOT EXISTS "insuranceStartDate"         date,
        ADD COLUMN IF NOT EXISTS "tareWeight"                 double precision,
        ADD COLUMN IF NOT EXISTS "bodyType"                   text,
        ADD COLUMN IF NOT EXISTS "hitchType"                  text,
        ADD COLUMN IF NOT EXISTS "lengthM"                    double precision,
        ADD COLUMN IF NOT EXISTS "widthM"                     double precision,
        ADD COLUMN IF NOT EXISTS "heightM"                    double precision,
        ADD COLUMN IF NOT EXISTS "euroEmissionClass"          text,
        ADD COLUMN IF NOT EXISTS "tachographSerial"           text,
        ADD COLUMN IF NOT EXISTS "tachographCalibrationExpiry" date,
        ADD COLUMN IF NOT EXISTS "seatingCapacity"            integer,
        ADD COLUMN IF NOT EXISTS "loadVolume"                 double precision,
        ADD COLUMN IF NOT EXISTS "partitionFitted"            boolean,
        ADD COLUMN IF NOT EXISTS "vinSubType"                 text,
        ADD COLUMN IF NOT EXISTS "insuranceGroup"             text,
        ADD COLUMN IF NOT EXISTS "tankMaterial"               text,
        ADD COLUMN IF NOT EXISTS "adrClass"                   text,
        ADD COLUMN IF NOT EXISTS "unNumbers"                  text,
        ADD COLUMN IF NOT EXISTS "lastPressureTestDate"       date,
        ADD COLUMN IF NOT EXISTS "nextPressureTestDate"       date,
        ADD COLUMN IF NOT EXISTS "refrigerationModel"         text,
        ADD COLUMN IF NOT EXISTS "tempMin"                    double precision,
        ADD COLUMN IF NOT EXISTS "tempMax"                    double precision,
        ADD COLUMN IF NOT EXISTS "atpCertificateNumber"       text,
        ADD COLUMN IF NOT EXISTS "atpCertificateExpiry"       date,
        ADD COLUMN IF NOT EXISTS "equipmentDescription"       text,
        ADD COLUMN IF NOT EXISTS "customAttributes"           jsonb;

-- [S057, S058] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.vehicleTypes', '["Truck","Car","Van","Tanker","Trailer","Refrigerated Trailer","Specialty"]', 'vehicle', 'Vehicle Management — vehicleTypes lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.vehicleTypes');

-- [S059, S060] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.statuses', '["Active","Inactive","In Maintenance","Rented","Reserved","Awaiting Parts","Scrapped"]', 'vehicle', 'Vehicle Management — statuses lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.statuses');

-- [S061, S062] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.fuelTypes', '["Diesel","Petrol","Electric","Hybrid","CNG","LPG","Hydrogen","Other"]', 'vehicle', 'Vehicle Management — fuelTypes lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.fuelTypes');

-- [S063, S064] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.bodyTypes', '["Flatbed","Curtainsider","Box","Tipper","Skeletal","Low-loader","Walking Floor"]', 'vehicle', 'Vehicle Management — bodyTypes lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.bodyTypes');

-- [S065, S066] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.hitchTypes', '["5th Wheel","Drawbar","Pintle","Ball","Goose Neck"]', 'vehicle', 'Vehicle Management — hitchTypes lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.hitchTypes');

-- [S067, S068] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.tankMaterials', '["Stainless Steel","Aluminium","Carbon Steel","Mild Steel","GRP / Composite"]', 'vehicle', 'Vehicle Management — tankMaterials lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.tankMaterials');

-- [S069, S070] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.adrClasses', '["1 Explosives","2 Gases","3 Flammable Liquids","4 Flammable Solids","5 Oxidising","6 Toxic","7 Radioactive","8 Corrosive","9 Misc"]', 'vehicle', 'Vehicle Management — adrClasses lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.adrClasses');

-- [S071, S072] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.vinSubTypes', '["Saloon","Hatchback","Estate","Coupe","Convertible","SUV","MPV"]', 'vehicle', 'Vehicle Management — vinSubTypes lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.vinSubTypes');

-- [S073, S074] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.insuranceGroups', '["1","2","3","4","5","10","20","30","40","50"]', 'vehicle', 'Vehicle Management — insuranceGroups lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.insuranceGroups');

-- [S075, S076] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.insuranceTypes', '["Comprehensive","Third Party","Third Party Fire & Theft","Goods in Transit","Hazardous Goods","Fleet Policy"]', 'vehicle', 'Vehicle Management — insuranceTypes lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.insuranceTypes');

-- [S077, S078] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.documentTypes', '["Inspection","Emission Test","Permit","Registration","MOT Certificate","Insurance Certificate","Tachograph Calibration","ATP Certificate","ADR Certificate"]', 'vehicle', 'Vehicle Management — documentTypes lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.documentTypes');

-- [S079, S080] REPLACE — insert the existing default only when the key is missing
INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, 'vehicle.euroEmissionClasses', '["Euro I","Euro II","Euro III","Euro IV","Euro V","Euro VI"]', 'vehicle', 'Vehicle Management — euroEmissionClasses lookup', false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = 'vehicle.euroEmissionClasses');

-- [S081] EXCLUDED — the former start-up DELETE of "phantom profile-photo" document rows is NOT
--   carried over: historical data is preserved (Phase 7A). See doc 69.

-- [S082] KEEP — main.ts runStartupMigrations
ALTER TABLE "document_types"  ADD COLUMN IF NOT EXISTS "translations" JSONB;

-- [S083] KEEP — main.ts runStartupMigrations
ALTER TABLE "job_types"       ADD COLUMN IF NOT EXISTS "translations" JSONB;

-- [S084] KEEP — main.ts runStartupMigrations
ALTER TABLE "workflow_stages" ADD COLUMN IF NOT EXISTS "translations" JSONB;

-- [S085] KEEP — prisma.service.ts dropPolymorphicFkConstraints
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "document_employee_fk";

-- [S086] KEEP — prisma.service.ts dropPolymorphicFkConstraints
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "document_applicant_fk";

-- [S087] KEEP — prisma.service.ts dropPolymorphicFkConstraints
ALTER TABLE "visas" DROP CONSTRAINT IF EXISTS "visa_employee_fk";

-- [S088] KEEP — prisma.service.ts dropPolymorphicFkConstraints
ALTER TABLE "visas" DROP CONSTRAINT IF EXISTS "visa_applicant_fk";

-- [S089] KEEP — prisma.service.ts dropPolymorphicFkConstraints
ALTER TABLE "compliance_alerts" DROP CONSTRAINT IF EXISTS "alert_employee_fk";

-- [S090] KEEP — prisma.service.ts dropPolymorphicFkConstraints
ALTER TABLE "compliance_alerts" DROP CONSTRAINT IF EXISTS "alert_applicant_fk";

-- [S091] REPLACE — applicants.email must not be unique (same effect as the start-up lookup + per-row DROP)
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT con.conname FROM pg_constraint con
             JOIN pg_class rel ON rel.oid = con.conrelid
             JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
            WHERE rel.relname = 'applicants' AND rel.relnamespace = current_schema()::regnamespace
              AND att.attname = 'email' AND con.contype = 'u' LOOP
    EXECUTE format('ALTER TABLE "applicants" DROP CONSTRAINT %I', r.conname);
  END LOOP;
  FOR r IN SELECT i.relname AS indexname FROM pg_index ix
             JOIN pg_class t ON t.oid = ix.indrelid
             JOIN pg_class i ON i.oid = ix.indexrelid
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
            WHERE t.relname = 'applicants' AND t.relnamespace = current_schema()::regnamespace
              AND a.attname = 'email' AND ix.indisunique LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', r.indexname);
  END LOOP;
END $$;

-- [S092] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S093] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "agencies_tenantId_idx" ON "agencies"("tenantId");

-- [S094] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "applicants" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S095] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "applicants_tenantId_idx" ON "applicants"("tenantId");

-- [S096] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S097] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employees_tenantId_idx" ON "employees"("tenantId");

-- [S098] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S099] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "documents_tenantId_idx" ON "documents"("tenantId");

-- [S100] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S101] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "audit_logs_tenantId_idx" ON "audit_logs"("tenantId");

-- [S102] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S103] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "notifications_tenantId_idx" ON "notifications"("tenantId");

-- [S104] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "financial_records" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S105] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "financial_records_tenantId_idx" ON "financial_records"("tenantId");

-- [S106] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "financial_record_attachments" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S107] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "financial_record_attachments_tenantId_idx" ON "financial_record_attachments"("tenantId");

-- [S108] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "financial_record_deductions" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S109] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "financial_record_deductions_tenantId_idx" ON "financial_record_deductions"("tenantId");

-- [S110] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S111] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "vehicles_tenantId_idx" ON "vehicles"("tenantId");

-- [S112] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "vehicle_documents" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S113] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "vehicle_documents_tenantId_idx" ON "vehicle_documents"("tenantId");

-- [S114] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "maintenance_records" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S115] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "maintenance_records_tenantId_idx" ON "maintenance_records"("tenantId");

-- [S116] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "visas" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S117] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "visas_tenantId_idx" ON "visas"("tenantId");

-- [S118] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "work_permits" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S119] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "work_permits_tenantId_idx" ON "work_permits"("tenantId");

-- [S120] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "compliance_alerts" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S121] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "compliance_alerts_tenantId_idx" ON "compliance_alerts"("tenantId");

-- [S122] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "attendance_records" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S123] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "attendance_records_tenantId_idx" ON "attendance_records"("tenantId");

-- [S124] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "attendance_locked_periods" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S125] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "attendance_locked_periods_tenantId_idx" ON "attendance_locked_periods"("tenantId");

-- [S126] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employee_work_history" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S127] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employee_work_history_tenantId_idx" ON "employee_work_history"("tenantId");

-- [S128] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employee_work_history_attachments" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S129] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employee_work_history_attachments_tenantId_idx" ON "employee_work_history_attachments"("tenantId");

-- [S130] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "job_ads" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S131] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "job_ads_tenantId_idx" ON "job_ads"("tenantId");

-- [S132] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "workflows" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S133] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "workflows_tenantId_idx" ON "workflows"("tenantId");

-- [S134] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "workflow_stages" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S135] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "workflow_stages_tenantId_idx" ON "workflow_stages"("tenantId");

-- [S136] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "candidate_workflow_assignments" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S137] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "candidate_workflow_assignments_tenantId_idx" ON "candidate_workflow_assignments"("tenantId");

-- [S138] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employee_workflow_assignments" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S139] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employee_workflow_assignments_tenantId_idx" ON "employee_workflow_assignments"("tenantId");

-- [S140] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "platform_audit_logs" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S141] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "platform_audit_logs_tenantId_idx" ON "platform_audit_logs"("tenantId");

-- [S142] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "saas_phase1_seq_snapshot" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S143] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "saas_phase1_seq_snapshot_tenantId_idx" ON "saas_phase1_seq_snapshot"("tenantId");

-- [S144] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "workshops" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S145] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "workshops_tenantId_idx" ON "workshops"("tenantId");

-- [S146] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "job_ads_tenantId_slug_idx" ON "job_ads"("tenantId","slug");

-- [S147] KEEP — prisma.service.ts healAdditiveDrift
DO $$ BEGIN CREATE TYPE "IntervalMode" AS ENUM ('DAYS', 'KM', 'BOTH'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- [S148] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "maintenance_types" ADD COLUMN IF NOT EXISTS "intervalMode" "IntervalMode" DEFAULT 'KM';

-- [S149] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "job_types"     ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);

-- [S150] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "job_types"     ADD COLUMN IF NOT EXISTS "deletedBy" TEXT;

-- [S151] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "job_types"     ADD COLUMN IF NOT EXISTS "deletionReason" TEXT;

-- [S152] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "job_types_deletedAt_idx" ON "job_types"("deletedAt");

-- [S153] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "attendance_records" ADD COLUMN IF NOT EXISTS "interruptionIn" TEXT;

-- [S154] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "attendance_records" ADD COLUMN IF NOT EXISTS "interruptionOut" TEXT;

-- [S155] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "attendance_records" ADD COLUMN IF NOT EXISTS "interruptionStatus" "AttendanceStatus";

-- [S156] KEEP — prisma.service.ts healAdditiveDrift
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'UNPAID_LEAVE';

-- [S157] KEEP — prisma.service.ts healAdditiveDrift
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'PAID_LEAVE';

-- [S158] KEEP — prisma.service.ts healAdditiveDrift
ALTER TYPE "EntityType" ADD VALUE IF NOT EXISTS 'ATTENDANCE';

-- [S159] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "attendance_locked_periods" ADD COLUMN IF NOT EXISTS "employeeId" TEXT;

-- [S160] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "attendance_locked_periods_employeeId_idx" ON "attendance_locked_periods"("employeeId");

-- [S161] KEEP — prisma.service.ts healAdditiveDrift
CREATE TABLE IF NOT EXISTS "company_export_profiles" (
          "id"                 TEXT PRIMARY KEY,
          "name"               TEXT NOT NULL,
          "legalName"          TEXT,
          "addressLine1"       TEXT,
          "addressLine2"       TEXT,
          "city"               TEXT,
          "postalCode"         TEXT,
          "country"            TEXT,
          "phone"              TEXT,
          "email"              TEXT,
          "vatNumber"          TEXT,
          "registrationNumber" TEXT,
          "logoUrl"            TEXT,
          "footer"             TEXT,
          "isDefault"          BOOLEAN NOT NULL DEFAULT false,
          "deletedAt"          TIMESTAMP(3),
          "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "tenantId"           TEXT
        );

-- [S162] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "company_export_profiles_tenantId_idx" ON "company_export_profiles"("tenantId");

-- [S163] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "company_export_profiles_deletedAt_idx" ON "company_export_profiles"("deletedAt");

-- [S164] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;

-- [S165] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "reports_tenantId_idx" ON "reports"("tenantId");

-- [S166] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "reports_createdById_idx" ON "reports"("createdById");

-- [S167] KEEP — prisma.service.ts healAdditiveDrift
DO $$ BEGIN CREATE TYPE "ReportVisibility" AS ENUM ('PRIVATE','SHARED','PUBLIC_IN_TENANT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- [S168] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "visibility" "ReportVisibility" NOT NULL DEFAULT 'PRIVATE';

-- [S169] KEEP — prisma.service.ts healAdditiveDrift
DO $$ BEGIN CREATE TYPE "ReportSharePermission" AS ENUM ('VIEW','RUN','EDIT','SHARE'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- [S170] KEEP — prisma.service.ts healAdditiveDrift
CREATE TABLE IF NOT EXISTS "report_shares" (
          "reportId"    TEXT NOT NULL,
          "userId"      TEXT NOT NULL,
          "permission"  "ReportSharePermission" NOT NULL DEFAULT 'VIEW',
          "grantedById" TEXT,
          "grantedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "report_shares_pkey" PRIMARY KEY ("reportId","userId"),
          CONSTRAINT "report_shares_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "reports"("id") ON DELETE CASCADE
        );

-- [S171] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "report_shares_userId_idx" ON "report_shares"("userId");

-- [S172] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "reports" DROP CONSTRAINT IF EXISTS "reports_name_key";

-- [S173] KEEP — prisma.service.ts healAdditiveDrift
DROP INDEX IF EXISTS "reports_name_key";

-- [S174] KEEP — prisma.service.ts healAdditiveDrift
DROP INDEX IF EXISTS "reports_name_owner_unique";

-- [S175] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "preferences" JSONB;

-- [S176] KEEP — prisma.service.ts healAdditiveDrift
CREATE TABLE IF NOT EXISTS "notification_email_outbox" (
                "id"               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                "tenantId"         TEXT,
                "userId"           TEXT NOT NULL,
                "email"            TEXT NOT NULL,
                "name"             TEXT,
                "eventType"        TEXT NOT NULL,
                "title"            TEXT NOT NULL,
                "message"          TEXT NOT NULL,
                "locale"           TEXT,
                "relatedEntity"    TEXT,
                "relatedEntityId"  TEXT,
                "params"           JSONB,
                "status"           TEXT NOT NULL DEFAULT 'PENDING',
                "attemptCount"     INT  NOT NULL DEFAULT 0,
                "lastAttemptAt"    TIMESTAMP(3),
                "lastError"        TEXT,
                "sentAt"           TIMESTAMP(3),
                "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT NOW()
              );

-- [S177] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "notification_email_outbox_status_createdAt_idx"
                ON "notification_email_outbox"("status", "createdAt");

-- [S178] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "notification_email_outbox_tenantId_idx"
                ON "notification_email_outbox"("tenantId");

-- [S179] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "roles" ADD COLUMN IF NOT EXISTS "notificationDefaults" JSONB;

-- [S180] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "priority" INTEGER NOT NULL DEFAULT 3;

-- [S181] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "notifications_priority_createdAt_idx"
                ON "notifications"("priority", "createdAt" DESC);

-- [S182] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "digestedAt" TIMESTAMP(3);

-- [S183] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "notifications_digestedAt_eventType_idx"
                ON "notifications"("eventType", "createdAt") WHERE "digestedAt" IS NULL;

-- [S184] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "applicants" ADD COLUMN IF NOT EXISTS "ownerUserId" TEXT;

-- [S185] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "applicants_ownerUserId_idx"
                ON "applicants"("ownerUserId");

-- [S186] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "profileLocked" BOOLEAN NOT NULL DEFAULT false;

-- [S187] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "profileLockedAt" TIMESTAMP(3);

-- [S188] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "profileLockedBy" TEXT;

-- [S189] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "contractStartDate" TIMESTAMP(3);

-- [S190] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "contractEndDate" TIMESTAMP(3);

-- [S191] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employees_contractEndDate_idx"
                ON "employees"("contractEndDate") WHERE "contractEndDate" IS NOT NULL;

-- [S192] KEEP — prisma.service.ts healAdditiveDrift
CREATE TABLE IF NOT EXISTS "employment_contracts" (
                "id"           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                "employeeId"   TEXT NOT NULL,
                "startDate"    TIMESTAMP(3) NOT NULL,
                "endDate"      TIMESTAMP(3),
                "contractType" TEXT NOT NULL DEFAULT 'Full-time',
                "status"       TEXT NOT NULL DEFAULT 'ACTIVE',
                "documentId"   TEXT,
                "notes"        TEXT,
                "source"       TEXT NOT NULL DEFAULT 'MANUAL',
                "tenantId"     TEXT,
                "createdById"  TEXT,
                "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT NOW(),
                "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT NOW(),
                "deletedAt"    TIMESTAMP(3),
                "deletedBy"    TEXT
              );

-- [S193] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employment_contracts_employeeId_idx"
                ON "employment_contracts"("employeeId");

-- [S194] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employment_contracts_tenantId_idx"
                ON "employment_contracts"("tenantId");

-- [S195] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "employment_contracts_documentId_idx"
                ON "employment_contracts"("documentId");

-- [S196] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "employee_work_history" ADD COLUMN IF NOT EXISTS "effectiveDate" DATE;

-- [S197] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

-- [S198] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "archivedBy" TEXT;

-- [S199] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "documents_archivedAt_idx"
                ON "documents"("archivedAt") WHERE "archivedAt" IS NULL;

-- [S200] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "kind" TEXT;

-- [S201] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "checksum" TEXT;

-- [S202] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "verifyResult" TEXT;

-- [S203] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3);

-- [S204] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "restoreTestedAt" TIMESTAMP(3);

-- [S205] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "offsiteStatus" TEXT;

-- [S206] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "offsiteLocation" TEXT;

-- [S207] KEEP — prisma.service.ts healAdditiveDrift
ALTER TABLE "system_backups" ADD COLUMN IF NOT EXISTS "fileMissing" BOOLEAN NOT NULL DEFAULT false;

-- [S208] KEEP — prisma.service.ts healAdditiveDrift
CREATE TABLE IF NOT EXISTS "storage_purge_queue" (
                "id"          TEXT PRIMARY KEY,
                "objectKey"   TEXT NOT NULL,
                "originalRef" TEXT,
                "driver"      TEXT NOT NULL,
                "legacyLocal" BOOLEAN NOT NULL DEFAULT false,
                "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                "attempts"    INTEGER NOT NULL DEFAULT 0,
                "lastError"   TEXT
              );

-- [S209] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "storage_purge_queue_requestedAt_idx" ON "storage_purge_queue"("requestedAt");

-- [S210] KEEP — prisma.service.ts healAdditiveDrift
CREATE TABLE IF NOT EXISTS "backup_schedule_claims" (
                "occurrence" TEXT PRIMARY KEY,
                "instance"   TEXT NOT NULL,
                "claimedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
              );

-- [S211] KEEP — prisma.service.ts healAdditiveDrift
CREATE INDEX IF NOT EXISTS "system_backups_kind_idx" ON "system_backups"("kind");

COMMIT;
