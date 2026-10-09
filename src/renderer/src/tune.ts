// 高度な設定: the numbers in force, for the modules that do not hold the whole state (dialogs, menus, the journal, the
// undo stack). main.ts `applyTuning` sets them from the preferences; a module reads one when it needs it (no copies:
// a change shows at once). The settings window keeps the defaults.
import { DEFAULT_TUNING, type Tuning } from '@shared/tuning'

export const tune: Tuning = { ...DEFAULT_TUNING }

export function setTune(t: Tuning): void {
  Object.assign(tune, t)
}
