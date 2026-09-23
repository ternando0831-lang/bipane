// Facts about the app that ship with it (both processes read them).

/** Where 設定 → フィードバック sends its mail. It is in the distributed app, so anyone can see it. */
export const FEEDBACK_EMAIL = 'teruarimoto0831@gmail.com'

export type FeedbackKind = 'bug' | 'idea' | 'other'

/** The copyright line (the same in LICENSE, the installer's file properties via package.json, and 設定 → バージョン情報) */
export const COPYRIGHT = 'Copyright (c) 2026 ternando0831-lang'
