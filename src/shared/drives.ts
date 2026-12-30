/** True for a bare drive root such as C: or C:\ (also with /). Never matches a path inside a drive. */
export function isDriveRoot(p: string): boolean {
  const s = p.trim()
  if (s.length < 2 || s.length > 3) return false
  if (s[1] !== ':' || !/[A-Za-z]/.test(s[0])) return false
  if (s.length === 2) return true
  const c = s.charCodeAt(2)
  return c === 92 || c === 47
}
