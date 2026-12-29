-- Each command must run outside a transaction.
CREATE INDEX CONCURRENTLY "documents_notificationsMutedAt_idx" ON documents ("notificationsMutedAt");
CREATE INDEX CONCURRENTLY "financial_records_batchId_idx" ON financial_records ("batchId");
CREATE INDEX CONCURRENTLY "profile_notes_originalOwnerType_originalOwnerId_idx" ON profile_notes ("originalOwnerType","originalOwnerId");
CREATE UNIQUE INDEX CONCURRENTLY "profile_notes_sourceStageNoteId_key" ON profile_notes ("sourceStageNoteId");
CREATE INDEX CONCURRENTLY "profile_notes_workflowProgressId_idx" ON profile_notes ("workflowProgressId");
