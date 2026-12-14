import type { Schedule } from "@/lib/automation/contracts";

const minute = 60_000;
const day = 24 * 60 * minute;

export function canonicalTimeZone(value: string) {
  if (!/^(?:UTC|[A-Za-z][A-Za-z0-9_+\-]*(?:\/[A-Za-z0-9_+\-]+)+)$/.test(value)) return null;
  try { return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone; }
  catch { return null; }
}

function wallClock(timeZone: string) {
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return (time: number | Date) => format.format(time);
}

export function localDate(at: Date, timeZone: string) {
  return wallClock(timeZone)(at).slice(0, 10);
}

export function overdueCutoff(date: string, daysOverdue: number) {
  return new Date(Date.parse(date + "T00:00:00Z") - (daysOverdue - 1) * day);
}

export function nextOccurrence(after: Date, schedule: Schedule, timeZone: string) {
  const format = wallClock(timeZone);
  const base = Date.parse(format(after).slice(0, 10) + "T00:00:00Z");
  for (let offset = 0; offset < 8; offset++) {
    const date = new Date(base + offset * day);
    if (schedule.weekdays && [0, 6].includes(date.getUTCDay())) continue;
    const local = date.toISOString().slice(0, 10) + " " + schedule.time;
    const anchor = Date.parse(local.replace(" ", "T") + ":00Z");
    const candidates = new Set<number>();
    for (const delta of [-day, -day / 2, 0, day / 2, day]) {
      const probe = anchor + delta;
      const shown = Date.parse(format(probe).replace(" ", "T") + ":00Z");
      candidates.add(anchor + probe - shown);
    }
    const ordered = [...candidates].sort((a, b) => a - b);
    let chosen = ordered.find((instant) => format(instant) === local);
    // A spring-forward gap runs at the first valid local minute. The first candidate
    // above already resolves a repeated fall-back time to one occurrence.
    if (chosen === undefined) {
      for (let instant = ordered[0]; instant <= ordered[ordered.length - 1]; instant += minute) {
        const value = format(instant);
        if (value.slice(0, 10) === local.slice(0, 10) && value > local) {
          chosen = instant;
          break;
        }
      }
    }
    if (chosen !== undefined && chosen > after.getTime()) return new Date(chosen);
  }
  throw new Error("No valid schedule occurrence found");
}
