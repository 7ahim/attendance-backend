import { isEarlyLeave, isLateCheckIn, ShiftConfig } from '../src/utils/attendanceRules';
import { isRealDate, localParts, timeToMinutes } from '../src/utils/time';

const shift: ShiftConfig = { startMinutes: 9 * 60, endMinutes: 17 * 60, graceMinutes: 10 };

describe('isLateCheckIn (shift 09:00, grace 10)', () => {
  it.each([
    ['08:00', 8 * 60, false],
    ['09:00', 9 * 60, false],
    ['09:10 (exactly on the limit)', 9 * 60 + 10, false],
    ['09:11', 9 * 60 + 11, true],
    ['12:00', 12 * 60, true],
  ])('%s -> late: %s', (_label, minutes, expected) => {
    expect(isLateCheckIn(minutes, shift)).toBe(expected);
  });
});

describe('isEarlyLeave (shift ends 17:00, grace 10)', () => {
  it.each([
    ['15:00', 15 * 60, true],
    ['16:49', 16 * 60 + 49, true],
    ['16:50 (exactly on the limit)', 16 * 60 + 50, false],
    ['17:00', 17 * 60, false],
    ['19:30', 19 * 60 + 30, false],
  ])('%s -> early: %s', (_label, minutes, expected) => {
    expect(isEarlyLeave(minutes, shift)).toBe(expected);
  });
});

describe('time helpers', () => {
  it('timeToMinutes converts HH:MM', () => {
    expect(timeToMinutes('00:00')).toBe(0);
    expect(timeToMinutes('09:30')).toBe(570);
    expect(timeToMinutes('23:59')).toBe(1439);
  });

  it('localParts converts to the office time zone', () => {
    // 03:45 UTC is 09:15 in India (UTC+5:30)
    expect(localParts(new Date('2026-03-02T03:45:00Z'), 'Asia/Kolkata')).toEqual({
      date: '2026-03-02',
      minutes: 9 * 60 + 15,
    });
  });

  it('localParts moves to the next calendar day when the zone is ahead', () => {
    // 20:00 UTC is 01:30 the next day in India
    expect(localParts(new Date('2026-03-02T20:00:00Z'), 'Asia/Kolkata')).toEqual({
      date: '2026-03-03',
      minutes: 90,
    });
  });

  it('localParts treats midnight as 00:00, not 24:00', () => {
    expect(localParts(new Date('2026-03-02T00:00:00Z'), 'UTC')).toEqual({
      date: '2026-03-02',
      minutes: 0,
    });
  });

  it('isRealDate accepts real dates only', () => {
    expect(isRealDate('2026-03-02')).toBe(true);
    expect(isRealDate('2026-02-29')).toBe(false); // 2026 is not a leap year
    expect(isRealDate('2026-13-01')).toBe(false);
    expect(isRealDate('02-03-2026')).toBe(false);
    expect(isRealDate("2026-03-02'; DROP TABLE users;--")).toBe(false);
  });
});
