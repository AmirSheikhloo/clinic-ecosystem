import { shiftTehranYmd, tehranDayBoundsUtc, tehranTodayYmd } from "../../lib/tehran";

/** Inclusive civil days in Tehran; backend receives a half-open UTC range. */
export function financePeriodBounds(lastDay: string, days: 1 | 7 | 30, today = tehranTodayYmd()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay) || lastDay > today || ![1, 7, 30].includes(days)) return null;
  try {
    if (shiftTehranYmd(lastDay, 0) !== lastDay) return null;
    const firstDay = shiftTehranYmd(lastDay, 1 - days);
    return { firstDay, start: tehranDayBoundsUtc(firstDay).start, end: tehranDayBoundsUtc(lastDay).end };
  } catch { return null; }
}

/** At most 31 Tehran calendar days, with an exclusive UTC end. */
export function customFinancePeriodBounds(firstDay: string, lastDay: string, today = tehranTodayYmd()) {
  if (![firstDay,lastDay].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) ||
      firstDay > lastDay || lastDay > today) return null;
  try {
    if (shiftTehranYmd(firstDay, 0) !== firstDay || shiftTehranYmd(lastDay, 0) !== lastDay ||
        firstDay < shiftTehranYmd(lastDay, -30)) return null;
    return {firstDay, start: tehranDayBoundsUtc(firstDay).start, end: tehranDayBoundsUtc(lastDay).end};
  } catch { return null; }
}
