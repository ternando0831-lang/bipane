// Windows' code pages for what is not Unicode: the system locale's (設定 → 時刻と言語 → 言語と地域 → 管理用の言語の設定 →
// 「Unicode 対応ではないプログラムの言語」), which is neither the display language nor the regional format. A PC can have
// its formats in English and that locale Japanese (the one this was written on does: app.getSystemLocale() said en-US
// there, and a zip's Shift_JIS names came out as CP437): Explorer reads a zip's names without the UTF-8 flag in the OEM
// code page, and Notepad a text file without UTF-8 in the ANSI one — both the system locale's.
import { execFile } from 'node:child_process'
import { app } from 'electron'
import { system32 } from './winpaths'

const read = { oem: 0, ansi: 0 }

/** Read OEMCP and ACP once at start-up (a few milliseconds); until then the display locale stands in. */
export function loadCodePages(): Promise<void> {
  return new Promise((resolve) => {
    execFile(system32('reg.exe'), ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage'], { windowsHide: true, timeout: 5000, maxBuffer: 1 << 20 }, (err, out) => {
      if (!err) {
        const value = (name: string): number => Number(new RegExp(`^\\s*${name}\\s+REG_SZ\\s+(\\d+)\\s*$`, 'm').exec(String(out))?.[1] ?? 0)
        read.oem = value('OEMCP')
        read.ansi = value('ACP')
      }
      resolve()
    })
  })
}

/** The code page the display locale would have (before the registry was read, or when it could not be). */
function byLocale(oem: boolean): number {
  const loc = (app.getSystemLocale?.() || app.getLocale()).toLowerCase()
  const lang = loc.split('-')[0]
  if (lang === 'ja') return 932
  if (lang === 'zh') return /tw|hk|mo|hant/.test(loc) ? 950 : 936
  if (lang === 'ko') return 949
  if (oem) return 437
  const cp: Record<string, number> = {
    ru: 1251, uk: 1251, bg: 1251, sr: 1251, be: 1251, mk: 1251,
    pl: 1250, cs: 1250, sk: 1250, hu: 1250, ro: 1250, hr: 1250, sl: 1250,
    el: 1253, tr: 1254, he: 1255, ar: 1256, fa: 1256, lt: 1257, lv: 1257, et: 1257, vi: 1258, th: 874
  }
  return cp[lang] ?? 1252
}

/** The OEM code page: what a zip's names without the UTF-8 flag are in (932 on a Japanese system). */
export const oemCodePage = (): number => read.oem || byLocale(true)
/** The ANSI code page: what a text file without UTF-8 in it is in (932 on a Japanese system, 1252 on a Western one). */
export const ansiCodePage = (): number => read.ansi || byLocale(false)

const LABELS: Record<number, string> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 866: 'ibm866', 874: 'windows-874' }
const NAMES: Record<number, string> = { 932: 'Shift_JIS', 936: 'GBK', 949: 'EUC-KR', 950: 'Big5', 866: 'IBM866' }

/** The decoder for a code page (TextDecoder's label), or null when it has none (437, 850 — the DOS pages). */
export function decoderLabel(cp: number): string | null {
  if (LABELS[cp]) return LABELS[cp]
  return cp >= 1250 && cp <= 1258 ? `windows-${cp}` : null
}
/** The code page's name as a person knows it ("Shift_JIS", "Windows-1252"). */
export const codePageName = (cp: number): string => NAMES[cp] ?? `Windows-${cp}`
