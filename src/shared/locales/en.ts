// English UI text, keyed by the Japanese original (see ../i18n.ts), split by area so each file stays reviewable.
// `npm run i18n` lists keys used in the code that are missing here, and entries nothing uses any more.
import type { Phrase } from '../i18n'
import { common } from './en/common'
import { features } from './en/features'
import { main } from './en/main'
import { page } from './en/page'
import { pane } from './en/pane'
import { renderer } from './en/renderer'
import { settings } from './en/settings'
import { v014 } from './en/v014'
import { v015 } from './en/v015'
import { v016 } from './en/v016'
import { v017 } from './en/v017'
import { v018 } from './en/v018'
import { v019 } from './en/v019'
import { v020 } from './en/v020'

export const en: Record<string, Phrase> = { ...common, ...pane, ...renderer, ...page, ...main, ...features, ...settings, ...v014, ...v015, ...v016, ...v017, ...v018, ...v019, ...v020 }
