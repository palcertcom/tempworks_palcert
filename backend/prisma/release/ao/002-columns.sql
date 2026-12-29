-- Existing relations. Every new attribute is nullable and has no default.
ALTER TABLE document_types ADD COLUMN "expiryReminderDays" integer[];
ALTER TABLE documents ADD COLUMN "notificationsMuteReason" text,
  ADD COLUMN "notificationsMutedAt" timestamp(3), ADD COLUMN "notificationsMutedById" text;
ALTER TABLE financial_records ADD COLUMN "batchId" text;
ALTER TABLE notification_email_outbox ADD COLUMN "claimToken" text,
  ADD COLUMN "claimedAt" timestamp(3), ADD COLUMN "documentId" text, ADD COLUMN "eventClass" text;
ALTER TABLE profile_note_attachments ADD COLUMN "deletedAt" timestamp(3), ADD COLUMN "deletedById" text;
ALTER TABLE profile_notes ADD COLUMN "deletedById" text, ADD COLUMN "originalOwnerId" text,
  ADD COLUMN "originalOwnerType" "ProfileNoteOwner", ADD COLUMN "sourceStageNoteId" text,
  ADD COLUMN "sourceType" text, ADD COLUMN "workflowAssignmentId" text, ADD COLUMN "workflowProgressId" text,
  ADD COLUMN "workflowStageId" text, ADD COLUMN "workflowStageName" text,
  ADD CONSTRAINT profile_notes_original_owner_chk CHECK (("originalOwnerType" IS NULL) = ("originalOwnerId" IS NULL)),
  ADD CONSTRAINT profile_notes_source_type_chk CHECK ("sourceType" IN ('PROFILE','WORKFLOW_STAGE')),
  ADD CONSTRAINT profile_notes_stage_source_chk CHECK ("sourceType" <> 'WORKFLOW_STAGE' OR "workflowProgressId" IS NOT NULL);
ALTER TABLE "document_types" ADD CONSTRAINT "document_types_expiry_reminder_days_chk" CHECK (
      "expiryReminderDays" IS NULL
      OR cardinality("expiryReminderDays") = 0
      OR (array_ndims("expiryReminderDays") = 1
          AND array_lower("expiryReminderDays", 1) = 1
          AND cardinality("expiryReminderDays") <= 6
          AND array_position("expiryReminderDays", NULL) IS NULL
          AND 1 <= ALL ("expiryReminderDays") AND 365 >= ALL ("expiryReminderDays")
          AND (cardinality("expiryReminderDays") < 2 OR "expiryReminderDays"[1] > "expiryReminderDays"[2])
          AND (cardinality("expiryReminderDays") < 3 OR "expiryReminderDays"[2] > "expiryReminderDays"[3])
          AND (cardinality("expiryReminderDays") < 4 OR "expiryReminderDays"[3] > "expiryReminderDays"[4])
          AND (cardinality("expiryReminderDays") < 5 OR "expiryReminderDays"[4] > "expiryReminderDays"[5])
          AND (cardinality("expiryReminderDays") < 6 OR "expiryReminderDays"[5] > "expiryReminderDays"[6])));
ALTER TABLE "documents" ADD CONSTRAINT "documents_notification_mute_chk" CHECK (
      ("notificationsMutedAt" IS NULL AND "notificationsMutedById" IS NULL AND "notificationsMuteReason" IS NULL)
      OR ("notificationsMutedAt" IS NOT NULL AND "notificationsMutedById" IS NOT NULL AND "notificationsMuteReason" IS NOT NULL
          AND char_length(btrim("notificationsMuteReason")) BETWEEN 1 AND 500));
