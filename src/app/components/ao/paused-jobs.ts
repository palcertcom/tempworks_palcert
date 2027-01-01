// AO-1 keeps the legacy schedulers suspended (FX5, option A). These are the
// effects a user can notice. backend/src/ao/paused-jobs.ts holds the same list,
// and the AO runtime suite checks that the two agree.
export const pausedJobs = [
  'scheduledBackups',
  'backupStaleAlert',
  'stuckBackupRepair',
  'storagePurge',
  'contractAutoEnd',
  'contractReminders',
  'noteReminders',
  'appointmentReminders',
  'pipelineDeadlines',
  'vehicleReminders',
  'complianceAlerts',
  'birthdayReminders',
  'versionAnnouncement',
] as const;
export type PausedJob = (typeof pausedJobs)[number];
