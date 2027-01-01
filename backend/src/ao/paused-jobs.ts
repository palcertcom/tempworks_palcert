// AO-1 suspends the legacy schedulers (r2-application.ts). These are the effects
// a user can notice; src/app/components/ao/paused-jobs.ts shows the same list
// and test/ao/paused-jobs-http.mjs checks that the two agree (FX5, option A).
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

// GET /backup/schedule must not report a schedule that never runs here.
export function pausedSchedule(status: () => Promise<any>) {
  return async () => ({
    ...(await status()),
    active: false,
    nextRun: null,
    pausedInRelease: true,
    pausedJobs: ['scheduledBackups', 'backupStaleAlert'],
  });
}
