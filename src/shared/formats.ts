// Which viewer the preview uses for a file, by extension (lower-case with the dot, as Entry.ext has it).
// Chromium draws what it can; pictures only Windows can decode go to WIC (the helper's own list of this PC's codecs
// widens `wic` at run time); media Chromium cannot play, and everything unknown, fall back to Windows' thumbnail and
// details. Anything not listed is looked at: text shows as text, the rest gets the fallback.
import { SEVEN_ZIP_EXTS } from './archives'

export type FormatKind =
  | 'image' // Chromium's <img>
  | 'wic' // decoded by the PC's WIC codecs (HEIC, RAW, TIFF…)
  | 'video'
  | 'audio'
  | 'media' // audio / video Chromium cannot play (avi, wmv, wma…): Windows' thumbnail and details
  | 'pdf'
  | 'markdown'
  | 'html'
  | 'font'
  | 'archive'
  | 'office'
  | 'odf'
  | 'epub'
  | 'exe'
  | 'cert'
  | 'shortcut'
  | 'url'
  | 'csv'
  | 'json'
  | 'ipynb'
  | 'rtf'

const set = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean).map((x) => '.' + x))

/** Drawn by Chromium itself. */
export const IMAGE_EXTS = set('png jpg jpeg jpe jfif pjpeg pjp gif webp bmp svg ico cur avif apng')

/** Cameras' raw files (Windows reads them with the Raw Image Extension from the Store). */
export const RAW_EXTS = set('dng 3fr ari arw bay cap cr2 cr3 crw dcs dcr drf eip erf fff iiq k25 kdc mef mos mrw nef nrw orf ori pef ptx pxn raf raw rw2 rwl sr2 srf srw x3f')

/** What WIC decodes on any Windows, plus the codecs Microsoft ships in the Store (HEIF, RAW, JPEG XL). The helper's
 *  answer for this PC replaces the guess (`setWicExts`). */
export const WIC_EXTS_DEFAULT = new Set([...set('tif tiff jxr wdp hdp dds dib rle heic heif hif avci avcs heics heifs avifs jxl'), ...RAW_EXTS])

/** Played by Chromium (measured on Electron 44: H.264 / HEVC / VP9 / AV1 in mp4, mov, webm, mkv, 3gp). Tried first;
 *  when it fails (or shows no picture, like Theora in .ogv) the preview falls back. */
export const VIDEO_EXTS = set('mp4 m4v mov webm mkv mk3d ogv 3gp 3g2')
export const AUDIO_EXTS = set('mp3 wav ogg oga opus flac m4a m4b aac weba mka')
/** Containers and codecs Chromium does not play at all: straight to Windows' thumbnail and details. Not .ts / .mts:
 *  those are TypeScript as often as video, and the content decides (text, or the fallback). */
export const MEDIA_VIDEO_EXTS = set('avi wmv asf flv f4v mpg mpeg mpe m1v m2v vob m2ts m2t tp trp divx rm rmvb dv mxf wtv dvr-ms')
export const MEDIA_AUDIO_EXTS = set('wma aiff aif aifc ape ac3 dts amr awb mid midi kar ra caf au snd wv tta mpc spx dsf dff')

/** Zip inside, shown as their list of items. */
export const ZIP_BASED_EXTS = set('jar war ear apk aab apks xapk whl egg nupkg vsix xpi crx appx msix appxbundle msixbundle ipa cbz kmz')

const TABLE: Record<string, FormatKind> = {}
const put = (kind: FormatKind, exts: Iterable<string>): void => {
  for (const x of exts) TABLE[x] = kind
}
put('image', IMAGE_EXTS)
put('video', VIDEO_EXTS)
put('audio', AUDIO_EXTS)
put('media', MEDIA_VIDEO_EXTS)
put('media', MEDIA_AUDIO_EXTS)
put('pdf', ['.pdf'])
put('markdown', set('md markdown mdown mkd mkdn mdx'))
put('html', set('html htm xhtml shtml'))
put('font', set('ttf otf ttc otc woff woff2'))
put('archive', ['.zip', ...SEVEN_ZIP_EXTS, ...ZIP_BASED_EXTS])
put('office', set('docx docm dotx dotm xlsx xlsm xltx xltm pptx pptm potx potm ppsx ppsm'))
put('odf', set('odt ott ods ots odp otp'))
put('epub', ['.epub'])
put('exe', set('exe dll sys ocx cpl scr efi drv mui msi'))
put('cert', set('cer crt der p7b p7c spc'))
put('shortcut', ['.lnk'])
put('url', ['.url', '.website'])
put('csv', set('csv tsv tab'))
put('json', set('json geojson webmanifest har'))
put('ipynb', ['.ipynb'])
put('rtf', ['.rtf'])

let wic = WIC_EXTS_DEFAULT
/** This PC's WIC codecs (the helper's answer): what they claim that Chromium does not draw itself. */
export function setWicExts(exts: string[]): void {
  wic = new Set(exts.filter((x) => !IMAGE_EXTS.has(x)))
}

/** The viewer for this extension; null = look at the content (text, or Windows' thumbnail). */
export function formatKind(ext: string): FormatKind | null {
  return TABLE[ext] ?? (wic.has(ext) ? 'wic' : null)
}

/** Pictures and videos, whoever draws them: a folder mostly of these opens in the icon view. */
export function isPictureOrVideo(ext: string): boolean {
  return IMAGE_EXTS.has(ext) || wic.has(ext) || VIDEO_EXTS.has(ext) || MEDIA_VIDEO_EXTS.has(ext)
}

/** …and sounds: what Windows' property system may know a 撮影日時, a 寸法 or a 長さ of (the list reads those for these) */
export function isMediaFile(ext: string): boolean {
  return isPictureOrVideo(ext) || AUDIO_EXTS.has(ext) || MEDIA_AUDIO_EXTS.has(ext)
}
