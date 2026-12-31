// Worksheet titles are case-insensitive and limited to 31 UTF-16 units.
// Allocate them within one workbook. Keep the employee's name in the cells.
export function attendanceSheetNames(summary: string) {
  const used = new Set(['history', summary.toLowerCase()]);
  const next = new Map<string, number>();
  return (name: string): string => {
    const clean = name.replace(/[\x00-\x1f\x7f*?:\\/\[\]]/g, ' ').replace(/^[\s']+|[\s']+$/g, '') || 'Timesheet';
    const key = clean.slice(0, 31).toLowerCase();
    let serial = next.get(key) ?? 1;
    for (;;) {
      const suffix = serial === 1 ? '' : ' (' + serial + ')';
      const stem = clean.slice(0, 31 - suffix.length).replace(/[\uD800-\uDBFF]$/, '').replace(/[\s']+$/g, '');
      const title = (stem || 'Timesheet') + suffix;
      serial++;
      if (!used.has(title.toLowerCase())) {
        used.add(title.toLowerCase());
        next.set(key, serial);
        return title;
      }
    }
  };
}
