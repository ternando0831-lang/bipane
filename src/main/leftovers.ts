// The names of what this app writes beside a destination for a moment (fsops.ts), and how a later run knows them to
// sweep up after one that ended abruptly: hidden staging folders, and the files a replacement is written to before the
// swap. Swept means deleted for good, so the names must not be ones a person would give a file.

/** A replacement's file beside `target`'s folder: process, time and chance in base 36 (unique, a dozen characters). */
export function partName(): string {
  return `~exploreme-${process.pid.toString(36)}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.part`
}

/**
 * Whether a name is one of this app's leftovers. 0.13.0 and earlier named the replacement files "~em" + the same
 * dozen characters: those still go, matched by that length — the bare pattern (~em + any letters) also took a user's
 * own "~emma.part".
 */
export function isLeftover(name: string): boolean {
  return /^~exploreme-[A-Za-z0-9]{6}$/.test(name) || /^~exploreme-[0-9a-z]{9,20}\.part$/.test(name) || /^~em[0-9a-z]{9,16}\.part$/.test(name)
}
