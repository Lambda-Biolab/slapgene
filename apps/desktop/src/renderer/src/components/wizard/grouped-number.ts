/** `7,235` for the user; no locale dependency so labels and tests are stable. */
export function grouped(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}
