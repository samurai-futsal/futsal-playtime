# Project notes for Claude

- Owner: 谷本俊介 (futsal coach). Always reply in Japanese, plain words, no jargon.
- Spec (source of truth, since 2026-10-17): Claude Docs 7fd57c7b-928f-4f1d-97f7-0973ac9bb4ff (tab body node 7ec5be4e-3584),
  「フットサル出場時間管理アプリ 仕様書（最新版）」. The older spec da78d761-6d3f-4a14-ae1d-539ab067cb99 is kept as the history of decisions. Demo canvas: https://claude.ai/artifact/TdaVUfdqkXdrqRvAkRe1tC
- Working style: propose first, change the spec/app only after the owner decides. Build in the order
  agreed: 接続確認 → ①準備画面 → ②MATCH PLAY+自動テスト → ③レビュー1-3+修正 → ④イベント入力 → ⑤分析 → ⑥書き出し → ⑦仕上げ.
- Hosting: GitHub Pages from `main` / (root). No build step: plain HTML/CSS/ES modules.
  (npm registry and CDNs are blocked from the Claude workspace, so no bundler.)
- Firebase project: futsal-playtime-207ea (Spark plan). SDK loaded at runtime from
  https://www.gstatic.com/firebasejs/10.12.2/ and precached by sw.js for offline use.
  One shared team account (email/password). Firestore rules restrict access to that account's UID.
- Releasing: bump APP_VERSION in app.js AND VERSION in sw.js together. Updates apply only when the
  user presses 「更新する」 (no skipWaiting on install).
  Owner decided (2026-10-16): release any time, match days included; no separate test environment —
  test on the real app and keep updating. Still run all tests before every push.
- MATCH PLAY: js/engine.js is a pure replay of an append-only op log (teams/{t}/matches/{m}/ops).
  Undo/reset are new ops. Tests: `node test/scenarios.test.mjs` (spec cases) and
  `node test/engine.test.mjs [seed] [runs]` (random-operation invariants, spec 10章) and
  `node test/events.test.mjs` (event rules) and `node test/running.test.mjs` (running time) and `node test/analysis.test.mjs` (analysis) and `node test/scimport.test.mjs` (Sportscode import) and `node test/datasheet.test.mjs` (Excel data sheet) and `node test/setplay.test.mjs` (set-play timer, random) and `node test/restore.test.mjs` (backup restore plan) and `node test/release.test.mjs` (version + offline file lists) and `node test/readplan.test.mjs` (when to re-read match records) and `node test/vsync.test.mjs` (video ⇔ match clock) and `node test/scplay.test.mjs` (match record from a Sportscode XML) and `node test/bulkplayers.test.mjs` (pasted roster → players) and `node test/manual.test.mjs` (periods recorded by hand from 記録の修正). Run all before pushing.
- UI testing in the workspace: serve the repo with `python3 -m http.server` and drive it with Playwright,
  routing the three gstatic Firebase URLs to in-memory fakes (Firebase itself is unreachable from here).
