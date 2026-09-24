import type { NewFileType } from '@shared/types'
import { api } from './api'

/**
 * The kinds of file Windows' own 「新規作成」 offers on this PC (Word, Excel, a bitmap… from their ShellNew
 * registrations), for the new-item menus. Read once at startup; the text document has its own entry already.
 */
let types: NewFileType[] = []
let loading: Promise<void> | null = null

export function loadNewFileTypes(): Promise<void> {
  loading ??= api.fs
    .newFileTypes()
    .then((list) => {
      types = list.filter((x) => x.ext.toLowerCase() !== '.txt')
    })
    .catch(() => undefined)
  return loading
}

export function newFileTypes(): NewFileType[] {
  return types
}
