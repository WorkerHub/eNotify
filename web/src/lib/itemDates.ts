import { lunarToSolar, solarToLunar } from "@/lib/lunar";
import { localToday } from "@/lib/utils";

export const CURRENCIES = [
  "CNY",
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "HKD",
  "TWD",
  "KRW",
  "CAD",
  "AUD",
  "SGD",
  "TRY",
] as const;

export type PeriodUnit = "day" | "week" | "month" | "year";
export type CalendarMode = "solar" | "lunar" | "both";

export function addPeriod(
  date: string,
  value: number,
  unit: PeriodUnit,
): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (unit === "day") {
    d.setUTCDate(d.getUTCDate() + value);
  } else if (unit === "week") {
    d.setUTCDate(d.getUTCDate() + value * 7);
  } else if (unit === "month") {
    const origDay = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + value);
    if (d.getUTCDate() !== origDay) d.setUTCDate(0);
  } else {
    const origDay = d.getUTCDate();
    d.setUTCFullYear(d.getUTCFullYear() + value);
    if (d.getUTCDate() !== origDay) d.setUTCDate(0);
  }
  return d.toISOString().slice(0, 10);
}

export function addLunarPeriod(
  solarDate: string,
  value: number,
  unit: PeriodUnit,
): string | null {
  if (unit === "day" || unit === "week")
    return addPeriod(solarDate, value, unit);
  const [y, m, d] = solarDate.split("-").map(Number);
  const lunar = solarToLunar(y, m, d);
  if (!lunar) return null;
  let newYear = lunar.lunarYear;
  let newMonth = lunar.month;
  if (unit === "month") {
    newMonth += value;
    while (newMonth > 12) {
      newMonth -= 12;
      newYear++;
    }
  } else {
    newYear += value;
  }
  let solar = lunarToSolar(newYear, newMonth, lunar.day, lunar.isLeap);
  if (!solar) solar = lunarToSolar(newYear, newMonth, lunar.day, false);
  if (!solar && lunar.day === 30) {
    solar = lunarToSolar(newYear, newMonth, 29, lunar.isLeap);
    if (!solar) solar = lunarToSolar(newYear, newMonth, 29, false);
  }
  if (!solar) return null;
  return `${solar.year}-${String(solar.month).padStart(2, "0")}-${String(solar.day).padStart(2, "0")}`;
}

export interface DerivedExpiryResult {
  solar: string;
  lunar: string | null;
  stored: string;
}

const MAX_DERIVE_ITERATIONS = 1000;

/**
 * Computes the next solar / lunar expiry date(s) >= today from `startDate`.
 * Returns null if `startDate` is malformed/out-of-range or `periodValue < 1`.
 */
export function computeDerivedExpiry(
  startDate: string | null | undefined,
  periodValue: number,
  periodUnit: PeriodUnit,
  calendarMode: CalendarMode,
  today = localToday(),
): DerivedExpiryResult | null {
  if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return null;
  const year = Number(startDate.slice(0, 4));
  if (year < 1900 || year > 2100) return null;
  if (!Number.isInteger(periodValue) || periodValue < 1) return null;

  if (calendarMode === "both") {
    let solarDate = addPeriod(startDate, periodValue, periodUnit);
    let sIter = 0;
    while (solarDate < today && sIter < MAX_DERIVE_ITERATIONS) {
      solarDate = addPeriod(solarDate, periodValue, periodUnit);
      sIter++;
    }

    let lunarDate = addLunarPeriod(startDate, periodValue, periodUnit);
    let lIter = 0;
    while (lunarDate && lunarDate < today && lIter < MAX_DERIVE_ITERATIONS) {
      lunarDate =
        addLunarPeriod(lunarDate, periodValue, periodUnit) ??
        addPeriod(lunarDate, periodValue, periodUnit);
      lIter++;
    }

    const stored = lunarDate && lunarDate <= solarDate ? lunarDate : solarDate;
    return { solar: solarDate, lunar: lunarDate, stored };
  }

  if (calendarMode === "lunar") {
    let lunarDate =
      addLunarPeriod(startDate, periodValue, periodUnit) ??
      addPeriod(startDate, periodValue, periodUnit);
    let iter = 0;
    while (lunarDate < today && iter < MAX_DERIVE_ITERATIONS) {
      lunarDate =
        addLunarPeriod(lunarDate, periodValue, periodUnit) ??
        addPeriod(lunarDate, periodValue, periodUnit);
      iter++;
    }
    return { solar: lunarDate, lunar: null, stored: lunarDate };
  }

  let solarDate = addPeriod(startDate, periodValue, periodUnit);
  let iter = 0;
  while (solarDate < today && iter < MAX_DERIVE_ITERATIONS) {
    solarDate = addPeriod(solarDate, periodValue, periodUnit);
    iter++;
  }
  return { solar: solarDate, lunar: null, stored: solarDate };
}
