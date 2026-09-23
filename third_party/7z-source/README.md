# 7-Zip の対応するソースコード（LGPL）

Explore Me は書庫の展開に 7-Zip の WebAssembly 版（7z-wasm 1.2.0 = 7-Zip 24.09）を `resources\7z` に同梱している。
LGPL 2.1 はこのライブラリのソースを配布物と同じ場所で提供することを求めるので、**リリースのたびに下の 2 つを GitHub Releases に添付する**。

| ファイル | 中身 | 入手元（2026-09-23） | SHA-256 |
| --- | --- | --- | --- |
| `7z2409-src.7z` | 7-Zip 24.09 のソース | 7-Zip 公式の GitHub `ip7z/7zip` の Release 24.09（7-zip.org の `a/7z2409-src.7z` は既に 404）。7z-wasm の Dockerfile が使うのと同じファイル | `a33569eed0ce628fb9ceb9f46ac257d3f36b3966471667e65ba01878673c9faa` |
| `7z-wasm-1.2.0-source.zip` | 7z-wasm v1.2.0 のソース（emscripten 向けパッチ `7zz-emcc.patch`・Dockerfile・ビルド手順） | `https://github.com/use-strict/7z-wasm/archive/refs/tags/v1.2.0.zip` | `e33b246474d5714bfdecf4501ad0bff15fa8c81d81a9999d3ebd16ccfd20007f` |

同梱している `7zz.wasm` は、このタグに含まれるビルド済みのものとバイト単位で同じ（SHA-256 `e16c6997…a285`）。`7zz.umd.js` も改行コードを除いて同じ。
7z-wasm を上げたら、この 2 つも対応する版に入れ替える。
