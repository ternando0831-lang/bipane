// 中身が同じファイルを探す (F6, 0.14): ask where and how small, run it (main dupes.ts) with a progress toast that can stop
// it, then the groups in a dialog — each file with a box; 「古いものを残して選ぶ」 picks all but the oldest of each group —
// and what is ticked goes to the recycle bin (with its undo) through the pane's own delete.
import type { DupeGroup, DupeResult } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { alert, infoToast, modal, ProgressToast } from './dialog'
import { baseName, formatDate, formatSize, parentOf, uid } from './format'
import { timeOrder } from '@shared/compare'
import type { PaneView } from './pane'
import { settings } from './state'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

const MIN_SIZES: Array<[number, () => string]> = [
  [1, () => t('すべて')],
  [100 * 1024, () => t('100 KB 以上')],
  [1024 * 1024, () => t('1 MB 以上')],
  [10 * 1024 * 1024, () => t('10 MB 以上')]
]
/** groups shown at most (the biggest first); the rest are counted */
const SHOW_MAX = 500

export async function findDuplicates(pane: PaneView): Promise<void> {
  if (pane.isPage || pane.inArchive || pane.inMtp) return
  const root = pane.tab.path
  // ---- where and how small ----
  const sub = el('input')
  sub.type = 'checkbox'
  sub.checked = true
  const size = el('select', 'input')
  for (const [v, label] of MIN_SIZES) {
    const o = el('option', '', label())
    o.value = String(v)
    size.append(o)
  }
  size.value = String(100 * 1024)
  const go = await modal({
    title: t('中身が同じファイルを探す'),
    body: (c) => {
      const where = el('p', 'dialog-note', root)
      const subRow = el('label', 'rn-check')
      subRow.append(sub, el('span', '', t('サブフォルダーも探す')))
      const sizeRow = el('label', 'rn-field')
      sizeRow.append(el('span', 'rn-label', t('対象の大きさ')), size)
      c.append(where, subRow, sizeRow, el('p', 'dialog-note', t('大きさが同じファイルだけを読み、中身を比べます。OneDrive のクラウドのみのファイルは読みません（ダウンロードされるため）。')))
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('探す'), value: 'ok', primary: true }
    ]
  })
  if (go !== 'ok') return
  // ---- run ----
  const id = uid()
  const toast = new ProgressToast(t('中身が同じファイルを探しています'), () => void api.fs.cancel(id))
  const off = api.fs.onDupesProgress((p) => {
    if (p.id !== id) return
    if (p.phase === 'walk') toast.status(t('{n} 個のファイルを見つけました', { n: p.done.toLocaleString() }), root)
    else if (p.phase === 'head') toast.status(t('先頭を比べています'), `${formatSize(p.done)} / ${formatSize(p.total)}`, p.total ? p.done / p.total / 2 : 0)
    else if (p.phase === 'full') toast.status(t('中身を比べています'), `${formatSize(p.done)} / ${formatSize(p.total)}`, 0.5 + (p.total ? p.done / p.total / 2 : 0))
  })
  let r: DupeResult
  try {
    r = await api.fs.findDuplicates({ id, root, recursive: sub.checked, includeHidden: settings.showHidden, minSize: Number(size.value) })
  } catch (err) {
    toast.finish(t('探せませんでした'), true)
    await alert(t('探せませんでした'), (err as Error).message)
    return
  } finally {
    off()
  }
  if (r.cancelled) return toast.finish(t('中止しました'))
  toast.finish(r.groups.length ? t('{n} 組見つかりました', { n: r.groups.length }) : t('中身が同じファイルはありませんでした'))
  if (!r.groups.length) {
    const said = [
      ...(r.cloudSkipped ? [t('クラウドのみのファイル {n} 個は比べていません', { n: r.cloudSkipped })] : []),
      ...(r.unread ? [t('読み取れなかったファイル {n} 個は比べていません', { n: r.unread })] : [])
    ]
    if (said.length) infoToast(said.join('　'), 4000)
    return
  }
  await showGroups(pane, root, r)
}

async function showGroups(pane: PaneView, root: string, r: DupeResult): Promise<void> {
  const groups = r.groups.slice(0, SHOW_MAX)
  const boxes: Array<{ box: HTMLInputElement; path: string; group: DupeGroup; i: number }> = []
  const count = el('span', 'dup-count')
  const recount = (): void => {
    const picked = boxes.filter((b) => b.box.checked)
    const bytes = picked.reduce((s, b) => s + b.group.size, 0)
    count.textContent = picked.length ? t('{n} 個を選択（{size}）', { n: picked.length, size: formatSize(bytes) }) : ''
    if (trashBtn) trashBtn.disabled = !picked.length
  }
  let trashBtn: HTMLButtonElement | null = null
  /** in each group, all but the one to keep: the oldest (by modified time) or the newest. Times the same (within FAT's
   *  2 s): the one with the shorter name — the original, mostly, beside "(2)" and "- コピー"; by index the first was
   *  kept, and the two buttons picked the same file without a word (R5) */
  const keep = (which: 'old' | 'new'): void => {
    for (const g of groups) {
      const times = g.mtimes
      let k = 0
      for (let i = 1; i < times.length; i++) {
        const by = timeOrder(times[i], times[k])
        if ((which === 'old' ? by < 0 : by > 0) || (by === 0 && baseName(g.paths[i]).length < baseName(g.paths[k]).length)) k = i
      }
      for (const b of boxes) if (b.group === g) b.box.checked = b.i !== k
    }
    recount()
  }
  // (directly in the folder searched: its name — it said ".")
  const rel = (p: string): string => {
    const d = parentOf(p) ?? ''
    return d.toLowerCase().startsWith(root.toLowerCase()) ? d.slice(root.length).replace(/^\\/, '') || baseName(root) || root : d
  }
  const wasted = r.groups.reduce((s, g) => s + g.size * (g.paths.length - 1), 0)
  const v = await modal({
    title: t('中身が同じファイル'),
    wide: true,
    className: 'dupes',
    body: (c) => {
      const head = el('div', 'dup-head')
      head.append(
        el('span', '', t('{n} 組・重複している分 {size}', { n: r.groups.length, size: formatSize(wasted) })),
        (() => {
          const b = el('button', 'btn', t('古いものを残して選ぶ'))
          b.type = 'button'
          b.addEventListener('click', () => keep('old'))
          return b
        })(),
        (() => {
          const b = el('button', 'btn', t('新しいものを残して選ぶ'))
          b.type = 'button'
          b.addEventListener('click', () => keep('new'))
          return b
        })(),
        count
      )
      const list = el('div', 'dup-list')
      for (const g of groups) {
        const box = el('div', 'dup-group')
        const sameTime = g.mtimes.every((m) => timeOrder(m, g.mtimes[0]) === 0)
        box.append(
          el(
            'div',
            'dup-group-head',
            t('{size}・{n} 個', { size: formatSize(g.size), n: g.paths.length }) + (sameTime && g.paths.length > 1 ? t('・日時も同じ（名前の短いものを残します）') : '')
          )
        )
        g.paths.forEach((p, i) => {
          const row = el('label', 'dup-row')
          const cb = el('input')
          cb.type = 'checkbox'
          cb.addEventListener('change', recount)
          boxes.push({ box: cb, path: p, group: g, i })
          // (opened to look at it before choosing: there was no way from here — the two clicks leave its box as it was)
          row.addEventListener('dblclick', () => void api.shell.open(p).then((err) => err && infoToast(err, 4000)))
          row.title = p + '\n' + t('ダブルクリックで開く')
          row.append(cb, el('span', 'dup-name', baseName(p)), el('span', 'dup-dir', rel(p)), el('span', 'dup-date', formatDate(g.mtimes[i])))
          box.append(row)
        })
        list.append(box)
      }
      const notes: string[] = []
      if (r.groups.length > SHOW_MAX) notes.push(t('大きい順に {n} 組を表示しています', { n: SHOW_MAX }))
      if (r.cloudSkipped) notes.push(t('クラウドのみのファイル {n} 個は比べていません', { n: r.cloudSkipped }))
      if (r.unread) notes.push(t('読み取れなかったファイル {n} 個は比べていません', { n: r.unread }))
      if (r.truncated) notes.push(t('ファイルが多いため、途中までで比べました'))
      c.append(head, list, ...(notes.length ? [el('p', 'dialog-note', notes.join('　'))] : []))
      setTimeout(() => {
        trashBtn = c.closest('.dialog')?.querySelector<HTMLButtonElement>('.btn.danger') ?? null
        recount()
      }, 0)
    },
    buttons: [
      { label: t('一覧をコピー'), value: 'copy' },
      { label: t('閉じる'), value: 'cancel' },
      { label: t('選んだ項目をごみ箱へ'), value: 'trash', danger: true }
    ],
    isDisabled: (value) => value === 'trash' && !boxes.some((b) => b.box.checked),
    // the keyboard starts on 閉じる: on the first button (一覧をコピー) an Enter or a Space closed the results of a long
    // search, which then had to be run again
    initialFocus: () => [...document.querySelectorAll<HTMLButtonElement>('.dialog.dupes .dialog-buttons .btn')].find((b) => b.dataset['value'] === 'cancel') ?? null,
    // 一覧をコピー copies and leaves the results up (as the copy-failure report's 一覧をコピー does)
    beforeClose: async (value) => {
      if (value !== 'copy') return true
      const text = r.groups.map((g) => [`# ${formatSize(g.size)}`, ...g.paths].join('\r\n')).join('\r\n\r\n')
      await api.shell.copyText(text)
      infoToast(t('一覧をコピーしました'))
      return false
    }
  })
  if (v !== 'trash') return
  const paths = boxes.filter((b) => b.box.checked).map((b) => b.path)
  // (every file of a group ticked: nothing of it would be left — asked first)
  const whole = groups.filter((g) => boxes.filter((b) => b.group === g).every((b) => b.box.checked)).length
  if (whole && !(await confirmWhole(whole))) return
  if (await pane.removeItems(paths, false)) await pane.refresh()
}

async function confirmWhole(n: number): Promise<boolean> {
  const v = await modal({
    title: t('すべて選ばれている組があります'),
    body: (c) => c.append(el('p', '', t('{n} 組は、すべてのファイルが選ばれています。ごみ箱へ移すと、その中身はどこにも残りません。続けますか？', { n }))),
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('ごみ箱へ'), value: 'ok', danger: true }
    ]
  })
  return v === 'ok'
}
