export interface ShiftConfig {
  startMinutes: number; // e.g. 09:00 -> 540
  endMinutes: number; // e.g. 17:00 -> 1020
  graceMinutes: number;
}

// Late = after shift start + grace. Exactly on the limit is still on time.
export function isLateCheckIn(localMinutes: number, shift: ShiftConfig): boolean {
  return localMinutes > shift.startMinutes + shift.graceMinutes;
}

// Early leave = before shift end - grace. Exactly on the limit is still fine.
export function isEarlyLeave(localMinutes: number, shift: ShiftConfig): boolean {
  return localMinutes < shift.endMinutes - shift.graceMinutes;
}
