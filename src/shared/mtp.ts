// Portable devices (MTP / PTP / WPD) without a drive letter, represented under `mtp:\<deviceId>\<storage>\<relPath>`.
// Pure module shared by main, renderer and unit tests.
import type { DriveInfo } from './types'

export const MTP_PREFIX = 'mtp:\\'

/** True when `p` addresses a portable device or an item inside one (`mtp:\<deviceId>...`). */
export function isMtpPath(p: unknown): boolean {
  return typeof p === 'string' && p.length > MTP_PREFIX.length && p.slice(0, MTP_PREFIX.length).toLowerCase() === MTP_PREFIX
}

/** Normalise an MTP path: forward slashes → backslashes, canonical `mtp:\` prefix, no trailing slash. */
export function normalizeMtpPath(p: string): string {
  const s = p.trim().replace(/\//g, '\\').replace(/"/g, '').replace(/\\+$/, '')
  if (s.length <= MTP_PREFIX.length || s.slice(0, MTP_PREFIX.length).toLowerCase() !== MTP_PREFIX) return s
  const rest = s
    .slice(MTP_PREFIX.length)
    .split('\\')
    .filter(Boolean)
  return rest.length ? MTP_PREFIX + rest.join('\\') : s
}

/** Split `mtp:\<deviceId>\a\b` into `{ deviceId, segments: ['a', 'b'] }`; null if not a valid MTP path. */
export function parseMtpPath(p: string): { deviceId: string; segments: string[] } | null {
  if (!isMtpPath(p)) return null
  const norm = normalizeMtpPath(p)
  const parts = norm.slice(MTP_PREFIX.length).split('\\').filter(Boolean)
  if (!parts.length) return null
  return { deviceId: parts[0], segments: parts.slice(1) }
}

/** `mtp:\<deviceId>` — the root of a portable device (its storages live directly under here). */
export function mtpDeviceRoot(deviceId: string): string {
  return MTP_PREFIX + deviceId
}

/** True for `mtp:\<deviceId>` (the device itself). */
export function mtpIsDeviceRoot(p: string): boolean {
  const parsed = parseMtpPath(p)
  return !!parsed && parsed.segments.length === 0
}

/** True for `mtp:\<deviceId>\<storage>` (a storage root like "内部共有ストレージ" / "SD カード"). */
export function mtpIsStorageRoot(p: string): boolean {
  const parsed = parseMtpPath(p)
  return !!parsed && parsed.segments.length === 1
}

/** True for the device root or a storage root: cannot be deleted, renamed, or copied as a whole drive. */
export function mtpIsProtectedRoot(p: string): boolean {
  const parsed = parseMtpPath(p)
  return !!parsed && parsed.segments.length <= 1
}

/** Parent folder inside an MTP path; null at the device root (`mtp:\<deviceId>`). */
export function mtpParent(p: string): string | null {
  const parsed = parseMtpPath(p)
  if (!parsed || parsed.segments.length === 0) return null
  return parsed.segments.length === 1 ? mtpDeviceRoot(parsed.deviceId) : MTP_PREFIX + parsed.deviceId + '\\' + parsed.segments.slice(0, -1).join('\\')
}

/** Volume identifier for copy/move default decisions (`mtp:\<deviceId>\<storage>` or `mtp:\<deviceId>`). */
export function mtpVolumeOf(p: string): string {
  const parsed = parseMtpPath(p)
  if (!parsed) return p.toLowerCase()
  return (parsed.segments.length ? MTP_PREFIX + parsed.deviceId + '\\' + parsed.segments[0] : mtpDeviceRoot(parsed.deviceId)).toLowerCase()
}

// ---- Device friendly-name registry (populated whenever drives are listed) ----

const deviceNames = new Map<string, string>()

/** Remember friendly names of portable devices from the latest drive list (keeps last-known names if unplugged briefly). */
export function noteMtpDevices(drives: ReadonlyArray<Pick<DriveInfo, 'path' | 'label' | 'kind'>>): void {
  for (const d of drives) {
    if (d.kind !== 'portable') continue
    const parsed = parseMtpPath(d.path)
    if (parsed && d.label) deviceNames.set(parsed.deviceId.toLowerCase(), d.label)
  }
}

/** Friendly name of an MTP device by its deviceId (falls back to deviceId when unknown). */
export function mtpDeviceName(deviceId: string): string {
  return deviceNames.get(deviceId.toLowerCase()) ?? deviceId
}

/** Clear cached device names (tests). */
export function clearMtpDeviceNames(): void {
  deviceNames.clear()
}
