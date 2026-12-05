import type { ScheduleRecord } from '@usagii/shared';

export function isValidIanaTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function parseScheduleIntervalMs(
  kind: ScheduleRecord['kind'],
  expression: string,
): number | null {
  const trimmed = expression.trim();
  if (kind === 'interval') {
    const match = /^every\s+(\d+)\s*([smhd])$/i.exec(trimmed);
    if (!match) return null;
    const n = Number(match[1]);
    const unit = match[2]?.toLowerCase();
    if (!Number.isFinite(n) || n <= 0) return null;
    if (unit === 's') return n * 1_000;
    if (unit === 'm') return n * 60_000;
    if (unit === 'h') return n * 3_600_000;
    return n * 86_400_000;
  }
  // 5-field cron validation: e.g. "*/15 * * * *" or "0 2 * * *"
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return null;
  if (!fields.every((f) => /^[0-9*,/-]+$/.test(f))) return null;
  const minStepMatch = /^\*\/(\d+)$/.exec(fields[0] ?? '');
  if (minStepMatch) {
    const mins = Number(minStepMatch[1]);
    if (mins > 0) return mins * 60_000;
  }
  if (/^\d+$/.test(fields[0] ?? '') && /^\d+$/.test(fields[1] ?? '')) {
    return 86_400_000;
  }
  return 3_600_000;
}
