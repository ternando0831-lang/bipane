// Vite's `?raw` imports: a file's text as a string (the license texts shown in 設定 → バージョン情報).
declare module '*.txt?raw' {
  const text: string
  export default text
}
