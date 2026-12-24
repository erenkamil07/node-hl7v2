/*
 * HL7 date and time values (DT, DTM, TS, TM):
 *
 *   DT   YYYY[MM[DD]]
 *   DTM  YYYY[MM[DD[HH[MM[SS[.S[S[S[S]]]]]]]]][+/-ZZZZ]
 *   TM   HH[MM[SS[.S[S[S[S]]]]]][+/-ZZZZ]
 *
 * A value read from a message is kept as written - its precision and its
 * time zone offset are part of it - and only checked. A Date is written in
 * local time with its offset (20250102060405.678+0300); without an offset the standard reads a time as the sender's local time.
 */

const DT = /^(\d{4})(?:(\d{2})(?:(\d{2}))?)?$/;
const DTM =
  /^(\d{4})(?:(\d{2})(?:(\d{2})(?:(\d{2})(?:(\d{2})(?:(\d{2})(?:\.(\d{1,4}))?)?)?)?)?)?([+-]\d{4})?$/;
const TM = /^(\d{2})(?:(\d{2})(?:(\d{2})(?:\.(\d{1,4}))?)?)?([+-]\d{4})?$/;

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/* An invalid Date would be written as NaN parts */
function checkDate(date: Date): Date {
  if (isNaN(date.getTime())) throw new TypeError('Invalid Date');
  return date;
}

function offsetOf(date: Date): string {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return sign + pad(Math.floor(abs / 60)) + pad(abs % 60);
}

/* The number of days in a month */
function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function checkParts(
  value: string,
  year?: string,
  month?: string,
  day?: string,
  hour?: string,
  minute?: string,
  second?: string,
  offset?: string,
  what = 'date/time',
) {
  const bad =
    (month && (+month < 1 || +month > 12)) ||
    (day && (+day < 1 || +day > daysInMonth(+year!, +month!))) ||
    (hour && +hour > 23) ||
    (minute && +minute > 59) ||
    (second && +second > 59) ||
    (offset && (+offset.substring(1, 3) > 14 || +offset.substring(3) > 59));
  if (bad) throw new TypeError(`Value "${value}" is not a valid HL7 ${what}`);
}

/**
 * A Date, or an ISO 8601 string (2025-01-02T03:04:05Z) given in code, as a
 * Date; undefined for an HL7 value - and HL7 text read is never taken as ISO
 */
function asDate(value: Date | string, read?: boolean): Date | undefined {
  if (value instanceof Date) return checkDate(value);
  if (!read && /^\d{4}-\d{2}/.test(String(value).trim())) {
    const d = new Date(String(value).trim());
    if (isNaN(d.getTime())) {
      throw new TypeError(`Value "${value}" is not a valid date`);
    }
    return d;
  }
}

/* ------------------------------------------------------------- writing */

/**
 * Formats a `Date` as an HL7 DTM in local time with its offset:
 * `20250102060405.678+0300`. Milliseconds are written only when not 0.
 *
 * @param date - The date to format
 * @param options - `offset: false` leaves the offset out
 * @returns The DTM text
 * @throws TypeError `Invalid Date` for an invalid `Date`
 *
 * @example
 * ```ts
 * // In a +03:00 time zone
 * const date = new Date(2025, 0, 2, 6, 4, 5, 678);
 * formatHL7DateTime(date); // '20250102060405.678+0300'
 * formatHL7DateTime(date, { offset: false }); // '20250102060405.678'
 * ```
 */
export function formatHL7DateTime(
  date: Date,
  options?: { offset?: boolean },
): string {
  checkDate(date);
  const ms = date.getMilliseconds();
  return (
    pad(date.getFullYear(), 4) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds()) +
    (ms ? '.' + pad(ms, 3) : '') +
    (options?.offset === false ? '' : offsetOf(date))
  );
}

/**
 * Formats a `Date` as an HL7 DT, its local date: `20250102`.
 *
 * @param date - The date to format
 * @returns The DT text
 * @throws TypeError `Invalid Date` for an invalid `Date`
 */
export function formatHL7Date(date: Date): string {
  checkDate(date);
  return (
    pad(date.getFullYear(), 4) + pad(date.getMonth() + 1) + pad(date.getDate())
  );
}

/**
 * Formats a `Date`'s time as an HL7 TM in local time with its offset:
 * `060405.678+0300`. Milliseconds are written only when not 0.
 *
 * @param date - The date whose time to format
 * @param options - `offset: false` leaves the offset out
 * @returns The TM text
 * @throws TypeError `Invalid Date` for an invalid `Date`
 */
export function formatHL7Time(
  date: Date,
  options?: { offset?: boolean },
): string {
  checkDate(date);
  const ms = date.getMilliseconds();
  return (
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds()) +
    (ms ? '.' + pad(ms, 3) : '') +
    (options?.offset === false ? '' : offsetOf(date))
  );
}

/* ------------------------------------------------------------- reading */

/**
 * Reads an HL7 DT, DTM or TS value as a `Date`, in its offset, or as local
 * time without one. Missing parts are their lowest: `'2025'` is 2025-01-01
 * 00:00 local time.
 *
 * @param value - The HL7 date/time text
 * @returns The date
 * @throws TypeError `Value "<value>" is not a valid HL7 date/time` when the
 *   value is not in DTM form or a part is out of range (month 13, hour 24)
 *
 * @example
 * ```ts
 * parseHL7DateTime('20250102030405-0500').toISOString();
 * // '2025-01-02T08:04:05.000Z'
 * ```
 */
/* Without an offset the standard means the sender's local time, assumed to
 * be ours. */
export function parseHL7DateTime(value: string): Date {
  const m = DTM.exec(value.trim());
  if (!m) throw new TypeError(`Value "${value}" is not a valid HL7 date/time`);
  const [, y, mo = '01', d = '01', h = '00', mi = '00', s = '00', frac, tz] = m;
  checkParts(value, y, mo, d, h, mi, s, tz);
  const ms = frac ? Math.round(Number('0.' + frac) * 1000) : 0;
  if (!tz) return new Date(+y, +mo - 1, +d, +h, +mi, +s, ms);
  const offset =
    (tz[0] === '-' ? -1 : 1) * (+tz.substring(1, 3) * 60 + +tz.substring(3));
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, ms) - offset * 60000);
}

/* -------------------------------------------- codecs of the dictionary */

/**
 * The value conversion of the DTM type (and of 2.1's primitive TS). An HL7
 * value is checked and returned as written. A `Date`, or (when not `read`) a
 * string starting `YYYY-MM` read as ISO 8601, is formatted with
 * `formatHL7DateTime()`.
 *
 * @param value - An HL7 DTM value, a `Date` or an ISO 8601 string
 * @param read - `true` for a value read from HL7 text, which must be in
 *   HL7's form; `false` or absent for a value given in code, which may also
 *   be a `Date` or an ISO 8601 string
 * @returns The DTM text
 * @throws TypeError `Value "<value>" is not a valid HL7 date/time` for text
 *   not in DTM form or with a part out of range; `Invalid Date` for an invalid
 *   `Date`; `Value "<value>" is not a valid date` for an ISO 8601 string that
 *   does not parse
 *
 * @example
 * ```ts
 * toHL7DateTime('202501020304', true); // '202501020304' - kept as written
 * toHL7DateTime('2025-01-02T03:04:05Z'); // '20250102060405+0300' in +03:00
 * toHL7DateTime('2025-01-02T03:04:05Z', true); // throws: not HL7's form
 * ```
 */
export function toHL7DateTime(value: Date | string, read?: boolean): string {
  const date = asDate(value, read);
  if (date) return formatHL7DateTime(date);
  const v = String(value).trim();
  const m = DTM.exec(v);
  if (!m) throw new TypeError(`Value "${value}" is not a valid HL7 date/time`);
  checkParts(v, m[1], m[2], m[3], m[4], m[5], m[6], m[8]);
  return v;
}

/**
 * The value conversion of the DT type. An HL7 value is checked and returned as
 * written. A `Date`, or (when not `read`) a string starting `YYYY-MM` read as
 * ISO 8601, is formatted with `formatHL7Date()` (its local date).
 *
 * @param value - An HL7 DT value, a `Date` or an ISO 8601 string
 * @param read - `true` for a value read from HL7 text, which must be in
 *   HL7's form; `false` or absent for a value given in code, which may also
 *   be a `Date` or an ISO 8601 string
 * @returns The DT text
 * @throws TypeError `Value "<value>" is not a valid HL7 date` for text not in
 *   DT form or with a part out of range (month 13); `Invalid Date` for an
 *   invalid `Date`; `Value "<value>" is not a valid date` for an ISO 8601
 *   string that does not parse
 */
export function toHL7Date(value: Date | string, read?: boolean): string {
  const date = asDate(value, read);
  if (date) return formatHL7Date(date);
  const v = String(value).trim();
  const m = DT.exec(v);
  if (!m) throw new TypeError(`Value "${value}" is not a valid HL7 date`);
  checkParts(
    v,
    m[1],
    m[2],
    m[3],
    undefined,
    undefined,
    undefined,
    undefined,
    'date',
  );
  return v;
}

/**
 * The value conversion of the TM type. An HL7 value is checked and returned as
 * written. A `Date`'s time is formatted with `formatHL7Time()`. When not
 * `read`, a time written with colons (`06:04:05`) is accepted and returned
 * without them; ISO 8601 date/time strings are not accepted.
 *
 * @param value - An HL7 TM value or a `Date`
 * @param read - `true` for a value read from HL7 text, which must be in HL7's
 *   form; `false` or absent for a value given in code
 * @returns The TM text
 * @throws TypeError `Value "<value>" is not a valid HL7 time` for text not in
 *   TM form or with a part out of range (hour 24); `Invalid Date` for an
 *   invalid `Date`
 *
 * @example
 * ```ts
 * toHL7Time('06:04:05'); // '060405'
 * ```
 */
export function toHL7Time(value: Date | string, read?: boolean): string {
  if (value instanceof Date) return formatHL7Time(value);
  const v = String(value).trim();
  /* 06:04:05 written with colons, given in code; HL7 text read has none */
  const compact = !read && /^\d{2}:\d{2}/.test(v) ? v.replace(/:/g, '') : v;
  const m = TM.exec(compact);
  if (!m) throw new TypeError(`Value "${value}" is not a valid HL7 time`);
  checkParts(
    compact,
    undefined,
    undefined,
    undefined,
    m[1],
    m[2],
    m[3],
    m[5],
    'time',
  );
  return compact;
}
