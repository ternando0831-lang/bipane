// Files whose preview is facts rather than content: a program's version and who signed it, a certificate, where a
// shortcut goes. Nothing here runs the file; a shortcut's target is only ever selected in the list.
import { t } from '@shared/i18n'
import { api } from '../api'
import { formatDate } from '../format'
import { iconEl } from '../icons'
import { button, el, type ViewCtx } from './ctx'

/** The file's own icon, big, where a picture would be. */
function bigIcon(ctx: ViewCtx): void {
  const box = el('div', 'pv-bigicon')
  box.append(iconEl(ctx.e, 96))
  ctx.stage.append(box)
}

const SIGNATURE: Record<string, () => string> = {
  valid: () => t('有効な署名'),
  none: () => t('署名なし'),
  untrusted: () => t('信頼されていない署名'),
  expired: () => t('期限切れの証明書による署名'),
  revoked: () => t('失効した証明書による署名'),
  bad: () => t('署名が壊れているか、署名の後に書き換えられています')
}

export async function exe(ctx: ViewCtx): Promise<void> {
  bigIcon(ctx)
  const info = await api.inspect.exe({ key: ctx.key('exe'), path: ctx.e.path })
  if (!ctx.alive() || !info) return
  const v = info.version
  if (v?.description) ctx.row(t('説明'), v.description, 'System.FileDescription')
  if (v?.product) ctx.row(t('製品名'), v.product, 'System.Software.ProductName')
  if (v?.company) ctx.row(t('会社'), v.company, 'System.Company')
  if (v?.fileVersion) ctx.row(t('ファイル バージョン'), v.fileVersion, 'System.FileVersion')
  if (v?.productVersion && v.productVersion !== v.fileVersion) ctx.row(t('製品バージョン'), v.productVersion, 'System.Software.ProductVersion')
  if (v?.copyright) ctx.row(t('著作権'), v.copyright, 'System.Copyright')
  if (v?.originalName) ctx.row(t('元のファイル名'), v.originalName, 'System.OriginalFileName')
  if (info.pe) {
    const kind = info.pe.dotnet ? '.NET' : info.pe.subsystem === 'console' ? t('コンソール') : info.pe.subsystem === 'gui' ? 'GUI' : info.pe.subsystem === 'efi' ? 'EFI' : info.pe.subsystem === 'native' ? t('ドライバー / ネイティブ') : ''
    ctx.row(t('CPU'), kind ? `${info.pe.machine} (${kind})` : info.pe.machine)
  }
  const s = info.signature
  // not checked on purpose: verifying reads the whole file (a 1 GB installer, or one on a server, each time it is
  // selected) — Windows still checks it when it is run
  const skipped =
    s.status === 'skipped' ? (s.reason === 'network' ? t('確認していません（ネットワーク上の大きなファイル）') : t('確認していません（大きなファイル）')) : null
  const status = skipped ?? SIGNATURE[s.status]?.() ?? t('署名を確認できませんでした（{code}）', { code: s.status.replace(/^error:/, '') })
  const who = s.signer ? t('{status}: {signer}', { status, signer: s.signer }) : status
  ctx.row(t('デジタル署名'), s.via === 'catalog' ? t('{text}（Windows のカタログ）', { text: who }) : who)
  const badge = el('div', 'pv-sig ' + (s.status === 'valid' ? 'ok' : s.status === 'none' || skipped ? 'none' : 'warn'), who)
  ctx.stage.firstElementChild?.append(badge)
}

export async function cert(ctx: ViewCtx): Promise<boolean> {
  const r = await api.inspect.certs({ key: ctx.key('certs'), path: ctx.e.path })
  if (!ctx.alive()) return true
  if (!r || !r.certs.length) return false // not a certificate after all (a .pem with only a key): shown as text
  const page = el('div', 'pv-doc pv-page pv-certs')
  const now = Date.now()
  for (const c of r.certs) {
    const card = el('section', 'pv-cert')
    card.append(el('h4', '', c.subject || c.subjectFull))
    const rows = el('div', 'pv-rows')
    const add = (k: string, v: string): void => void rows.append(el('div', 'pv-k', k), el('div', 'pv-v', v))
    add(t('発行先'), c.subjectFull)
    add(t('発行者'), c.issuerFull)
    const state = now > c.notAfter ? t('（期限切れ）') : now < c.notBefore ? t('（まだ有効ではありません）') : ''
    add(t('有効期間'), `${formatDate(c.notBefore)} – ${formatDate(c.notAfter)}${state}`)
    add(t('署名アルゴリズム'), c.algorithm)
    add(t('拇印 (SHA-1)'), c.thumbprint)
    add(t('シリアル番号'), c.serial)
    card.append(rows)
    page.append(card)
  }
  if (r.count > r.certs.length) page.append(el('div', 'pv-more', t('…他 {n} 件', { n: r.count - r.certs.length })))
  ctx.row(t('証明書'), t('{n} 件', { n: r.count }))
  ctx.stage.append(page)
  return true
}

export async function shortcut(ctx: ViewCtx): Promise<void> {
  bigIcon(ctx)
  const s = await api.inspect.shortcut(ctx.e.path)
  if (!ctx.alive() || !s) return
  ctx.row(t('リンク先'), s.target, 'System.Link.TargetParsingPath')
  if (s.args) ctx.row(t('引数'), s.args, 'System.Link.Arguments')
  const box = ctx.stage.firstElementChild
  // (null: a network target, not looked at — revealing it is the user's own step)
  if (s.exists === false) box?.append(el('div', 'pv-sig warn', t('リンク先が見つかりません')))
  else box?.append(button(t('リンク先を表示'), () => ctx.reveal(s.target)))
}

/** An Internet shortcut (.url): an INI file whose URL= line is the address. Only web addresses open. */
export async function internetShortcut(ctx: ViewCtx): Promise<void> {
  bigIcon(ctx)
  let url = ''
  try {
    const r = await api.fs.readHead(ctx.e.path, 64 * 1024)
    // line by line: `^\s*URL\s*=\s*(.+?)\s*$` over the whole text split long runs of spaces every way (quadratic)
    for (const line of r.text.split(/\r?\n/)) {
      const m = /^\s*URL\s*=/i.exec(line)
      if (m) {
        url = line.slice(m[0].length).trim()
        break
      }
    }
  } catch {
    /* unreadable */
  }
  if (!ctx.alive() || !url) return
  ctx.row('URL', url, 'System.Link.TargetUrl')
  if (/^https?:\/\//i.test(url)) ctx.stage.firstElementChild?.append(button(t('ブラウザーで開く'), () => window.open(url)))
}
