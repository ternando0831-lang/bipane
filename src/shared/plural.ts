/** English plural helper for the locale tables: plural(3, 'item') → "3 items", plural(1, 'item') → "1 item". */
export function plural(n: string | number, one: string, many = one + 's'): string {
  return `${n} ${Number(String(n).replace(/[^\d.-]/g, '')) === 1 ? one : many}`
}
