import { ShiftConfig } from '../utils/attendanceRules';
import { timeToMinutes } from '../utils/time';
import { env } from './env';

export const shiftConfig: ShiftConfig = {
  startMinutes: timeToMinutes(env.SHIFT_START),
  endMinutes: timeToMinutes(env.SHIFT_END),
  graceMinutes: env.GRACE_MINUTES,
};
