import dayjs from 'dayjs'

/**
 * An instant as a person reads it, in the browser's own zone: `22 Dec 2026,
 * 14:05`. Every date a screen shows goes through a helper here, on dayjs,
 * never a native `Date` method, so one change reaches every screen.
 */
export function formatInstant(iso: string): string {
  return dayjs(iso).format('D MMM YYYY, HH:mm')
}
