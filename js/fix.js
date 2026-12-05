// 記録の修正 (spec 8章). Every change is recorded at once: 「反映」 writes the corrected record to the match
// (match.fix) and adds one history line to fixlog with the state just before it, so 「1つ戻す」 and the
// history's 「ここに戻す」 work on any device (also recorded at once). No draft, no save button. The MATCH PLAY op log is never changed:
// the review and analysis use the saved correction instead of the MATCH PLAY record for that period.
import { S as D, playerById, opts, put, teamPath, addOp, watchOps, watchFixLog, addFixLog, updFixLog, teamSettings, watchEvents } from './store.js';
import { recheckEvents, ensureChecks } from './evinput.js';
import { replay, periodLen, perLen, PERIODS, periodLabel } from './engine.js';
import { replayToFix, seatWalk, fixData, checkFix, periodSig, basisOk, newEvId, matchModel, whyNot, toRunning, playerTable, manualOps, manualPeriods } from './model.js';
import { $, esc, openModal, closeModal, confirmBox, toast, optionTags } from './ui.js';
import { keypadHTML, bindKeypad } from './keypad.js';
import { render, setLeaveGuard } from './views.js';
import { devName } from './matchplay.js';
import { KIND } from './events.js';
import { scFixPeriod, totalsOf } from './scfix.js';

const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const TABS = [['sub', '交代'], ['lineup', 'スタメン'], ['eject', '退場・空席'], ['pp', 'パワープレー'], ['info', '試合情報'], ['log', '履歴']];
const key = (m) => `fpt.fix.${m.id}`;
let ui = { tab: 'sub', period: null };

// ---------- the record ----------
function cfgOf(m) { return { times: m.times || {}, members: m.members || {}, timesFixed: !!m.timesFixed, setplayAuto: teamSettings().setplayAuto || 60 }; }
function dropDraft(m) { try { localStorage.removeItem(key(m)); } catch {} } // 以前の版（保存ボタンがあった版）の下書きを片づける
const clone = (x) => JSON.parse(JSON.stringify(x));
const INFO_KEYS = ['date', 'opponent', 'category', 'kickoff', 'venue', 'memo'];

// いまの記録：修正が有効なピリオドは修正した記録、それ以外はMATCH PLAYの記録
function baseline(m, st, sig) {
  const periods = {};
  for (const p of PERIODS) {
    if (st.periods[p.key].status !== 'done') continue;
    const saved = m.fix?.periods?.[p.key];
    if (saved && basisOk(sig, p.key, saved.basis)) periods[p.key] = { ...clone(saved), basis: sig[p.key] }; // 古い数え方のしるしは今の数え方に直す
    else periods[p.key] = { ...replayToFix(st, p.key), basis: sig[p.key] };
    periods[p.key].len = perLen(st, p.key);
  }
  const info = Object.fromEntries(INFO_KEYS.map((k) => [k, m[k] ?? '']));
  return { periods, info };
}
// 履歴の直し（1件ずつ）。古い順
const savedSteps = (m) => watchFixLog(m.id).list.filter((x) => x.kind === 'step').sort((a, b) => a.seq - b.seq);
const activeSteps = (m) => savedSteps(m).filter((x) => !x.undone);
// 以前の版（0.4.4まで）で保存した直しが、まだ記録に効いているか（MATCH PLAYの記録に戻すまでは効いている）
const legacyInEffect = (m) => { const l = watchFixLog(m.id).list; return !!m.fix && l.some((x) => !x.kind) && !l.some((x) => x.kind === 'note'); };
let ctx = {}; // MATCH PLAYの記録（修正する前）

// 記録を書く（試合の記録に入れる。マッチレビューと分析にすぐ反映）。origin=true はMATCH PLAYの記録に戻す
// infoKeys：書き戻す試合情報の項目（初めは全部）。「1つ戻す」などでは、取り消す「試合情報」の直しが変えた項目だけ戻す
// （ほかの画面や端末で直したメモ・会場などを巻き戻さない）
function writeState(m, state, origin = false, infoKeys = INFO_KEYS) {
  const periods = {};
  // 保存は合わせ書き（merge）なので、なくなった項目は null で消す（XML から作った印 sc、空席から始まる startEmpty。2026-11-11）
  for (const [k, fp] of Object.entries(state.periods)) { const { len, ...rest } = fp; periods[k] = { ...rest, sc: rest.sc || null, startEmpty: rest.startEmpty || null }; }
  const info = {}; for (const f of infoKeys) if ((m[f] ?? '') !== (state.info[f] ?? '')) info[f] = state.info[f];
  const fix = origin ? null : { periods, savedAt: Date.now(), dev: devName() };
  put(teamPath('matches', m.id), { fix, ...info });
  Object.assign(m, { fix, ...info }); // すぐ画面に出す（同期の知らせを待たない）
  // 交代などを直したら、イベントの⚠（要確認）を直した記録で判定し直す（2026-10-16 決定）
  if (ctx.st) { const evC = watchEvents(m.id); if (evC.ready) recheckEvents(m, matchModel(ctx.st, Date.now(), m.fix), evC.list); }
}

// ---------- 手で記録する（2026-12-05）：MATCH PLAY を使わなかったピリオドの記録を作る ----------
// 時刻は「今からピリオドの長さだけ前にキックオフ」にする（記録の時刻が先の時刻にならないように）
// 作れるのは、記録がない（MATCH PLAYでも手でも）ピリオド。試合中のピリオドがあるときは作らない。延長は延長がある試合だけ
function manualCands(m, st) {
  if (PERIODS.some((p) => st.periods[p.key].status === 'live')) return [];
  return PERIODS.filter((p) => st.periods[p.key].status === 'none' && (!p.extra || m.times?.extra)).map((p) => p.key);
}
function bindMan(root, m) {
  root.querySelectorAll('[data-man]').forEach((b) => b.onclick = () => manualForm(m, b.dataset.man));
}
function manualForm(m, k) {
  const mem = m.members || {};
  const ids = Object.keys(mem).sort((a, b) => (parseInt(mem[a].no, 10) || 999) - (parseInt(mem[b].no, 10) || 999));
  const lab = (pid) => `<span class="no ${mem[pid].pos === 'GK' ? 'gk' : 'fp'}">${esc(mem[pid].no ?? '?')}</span> ${esc(playerById(pid)?.last || '')}`;
  if (ids.length < 5) return toast('試合メンバーが5人そろっていません。先に試合メンバーを決めてください');
  const gks = ids.filter((p) => mem[p].pos === 'GK');
  const lenMin = PERIODS.find((p) => p.key === k)?.extra ? (m.times?.extraHalf || 5) : (m.times?.half || 20);
  const md = openModal(`<h2>${periodLabel(k)}を手で記録する</h2><div class="mbody">
    <p class="mu">${periodLabel(k)}（${lenMin}:00）のスタメンを選んでください。交代・退場・パワープレーは、作ったあとに記録の修正で足します。</p>
    <h3 class="h">GK（1人）</h3><div class="fxmgrid">${(gks.length ? gks : ids).map((p) => `<label class="fxmpick"><input type="radio" name="mgk" value="${p}" ${gks.length === 1 && p === gks[0] ? 'checked' : ''}>${lab(p)}</label>`).join('')}</div>
    <h3 class="h">FP（4人）</h3><div class="fxmgrid" id="mfp">${ids.filter((p) => mem[p].pos !== 'GK' || !gks.length).map((p) => `<label class="fxmpick" data-p="${p}"><input type="checkbox" value="${p}">${lab(p)}</label>`).join('')}</div>
    <p class="mu sm" id="mcnt"></p>
  </div><div class="mfoot"><button class="btn" data-c>やめる</button><button class="btn pri" data-s disabled>記録を作る</button></div>`, { wide: true });
  const go = md.querySelector('[data-s]');
  const upd = () => {
    const gk = md.querySelector('input[name=mgk]:checked')?.value;
    md.querySelectorAll('#mfp label').forEach((l) => { const hide = l.dataset.p === gk; l.style.display = hide ? 'none' : ''; if (hide) l.querySelector('input').checked = false; });
    const fps = [...md.querySelectorAll('#mfp input:checked')].map((x) => x.value);
    md.querySelectorAll('#mfp input:not(:checked)').forEach((x) => { x.disabled = fps.length >= 4; });
    md.querySelector('#mcnt').textContent = `GK ${gk ? 1 : 0}人・FP ${fps.length}人を選んでいます`;
    go.disabled = !(gk && fps.length === 4);
    return { gk, fps };
  };
  md.addEventListener('change', upd); upd();
  md.querySelector('[data-c]').onclick = closeModal;
  go.onclick = () => {
    const { gk, fps } = upd(); if (!gk || fps.length !== 4) return;
    const ops = manualOps({ period: k, lineup: [gk, ...fps], len: lenMin * 60000, t0: Date.now() - lenMin * 60000 - 5000, noExtra: !m.times?.extra });
    for (const o of ops) addOp(m.id, o);
    if (m.status !== 'playing' && m.status !== 'done') put(teamPath('matches', m.id), { status: 'done' });
    closeModal();
    ui.period = k; ui.tab = 'sub';
    toast(`${periodLabel(k)}の記録を作りました。「＋ 交代を追加」で交代を入れてください`);
    render();
  };
}

// ---------- view ----------
// 交代の修正に合わせて時計の記録も直したとき（2026-10-16 決定）、何を直したかを上に出す
const hms = (w) => { const d = new Date(w); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`; };
function clockNote(m, st, sig, k) {
  if (!m.fix?.periods?.[k]) return '';
  st.sig = sig;
  let c; try { const M = matchModel(st, Date.now(), m.fix); c = toRunning(M, st).clock?.[k]; } catch (e) { return ''; }
  if (!c?.changed) return '';
  const len = perLen(st, k); const rem = (el) => mmss(len - el);
  const lines = [...c.added.map((a) => `<li>残り ${rem(a.el0)}〜${rem(a.el1)}（${mmss(a.t1 - a.t0)}）：実際には <b>${hms(a.t0)}〜${hms(a.t1)}</b> に時計が動いていたとしました</li>`),
    ...c.removed.map((a) => `<li>記録では ${hms(a.t0)}〜${hms(a.t1)} に時計が動いていましたが、この間は<b>止まっていた</b>としました</li>`)];
  return `<div class="fxinfo"><b>時計の記録も合わせて直しました（${periodLabel(k)}。ランニングタイムの表示にも反映されます）</b><details><summary>くわしく</summary><ul>${lines.join('')}</ul><small>交代を押した実際の時刻は正しいとして、時計が動いた・止まった時刻の方を直しています。ランニングタイム・Sportscode の帯・フィジカルコーチの数字は、直した時計で数えます。間に交代がないので、時計を足す・削る位置で誰の時間も変わりません。</small></details></div>`;
}
export function vFix(m) {
  const opsC = watchOps(m.id);
  if (!opsC.ready && !opsC.list.length) return { active: 'acts', html: '<p class="mu pad">読み込み中…</p>' };
  watchEvents(m.id); // 直したあとに⚠を付け直すため、イベントも読んでおく
  if (ui.m !== m.id) { ui = { tab: 'sub', period: null, m: m.id }; dropDraft(m); }
  setLeaveGuard(null);
  const cfg = cfgOf(m);
  const st = replay(opsC.list, cfg); const sig = periodSig(opsC.list);
  const d = baseline(m, st, sig);
  st.sig = sig; ctx = { origin: baseline({ ...m, fix: null }, st, sig), st };
  ensureChecks(m, matchModel(st, Date.now(), m.fix), watchEvents(m.id), { quiet: true }); // 記録が変わっていたら⚠を付け直す（記4）
  const keys = PERIODS.map((p) => p.key).filter((k) => d.periods[k]);
  const live = PERIODS.find((p) => st.periods[p.key].status === 'live');
  const crumb = `<div class="crumb"><a class="btn sm mpback" href="#/m/${m.id}">‹ 試合ページ</a><a href="#/m/${m.id}">vs ${esc(m.opponent)}</a> › 記録の修正</div>`;
  const canMan = manualCands(m, st);
  if (!keys.length) {
    return { active: 'acts', html: `${crumb}<h1>記録の修正</h1><div class="card empty">${live ? `終わったピリオドがまだありません。${periodLabel(live.key)}が終わると直せるようになります（ハーフタイムに前半を直すこともできます）。` : 'MATCH PLAYの記録がまだありません。'}</div>
      ${canMan.length ? `<div class="card fxman"><h2 class="h">手で記録する</h2><p class="mu">MATCH PLAYを使わなかったピリオドは、ここで記録を作れます。スタメンの5人を選ぶと、交代なしの記録ができます。そのあと「＋ 交代を追加」で交代を、退場・パワープレーもそれぞれのタブで足していきます。</p><p class="mu sm">時計が止まっていた時間はわからないので、手で記録したピリオドはランニングタイムを出しません。</p><div class="row">${canMan.map((x) => `<button class="btn pri" data-man="${x}">${periodLabel(x)}を手で記録する</button>`).join('')}</div></div>` : ''}`, bind: (root) => bindMan(root, m) };
  }

  if (!keys.includes(ui.period)) ui.period = keys[0];
  const k = ui.period; const fp = d.periods[k];
  const errs = keys.flatMap((x) => checkFix(d.periods[x], cfg, `${periodLabel(x)}：`, bannedBefore(d, x)));
  const canUndo = activeSteps(m).length > 0;
  const stale = PERIODS.filter((p) => m.fix?.periods?.[p.key] && st.periods[p.key].status === 'done' && !basisOk(sig, p.key, m.fix.periods[p.key].basis)).map((p) => p.label);

  const head = `<div class="fxhead">
    <div class="fxper">${keys.map((x) => `<button class="btn ${x === k ? 'pri' : ''}" data-per="${x}">${periodLabel(x)}</button>`).join('')}
      ${live ? `<span class="mu">${periodLabel(live.key)}は試合中のため、終わってから直せます</span>` : ''}${canMan.map((x) => `<button class="btn" data-man="${x}">＋ ${periodLabel(x)}を手で記録</button>`).join('')}
      ${manualPeriods(opsC.list, st).includes(k) ? '<span class="tag">手で記録</span>' : ''}</div>
    <div class="fxsave"><button class="btn" id="fxUndo" ${canUndo ? '' : 'disabled'}>↶ 1つ戻す</button><button class="btn dangerline" data-goto="origin" ${activeSteps(m).length || legacyInEffect(m) ? '' : 'disabled'}>MATCH PLAYの記録に戻す</button></div></div>
    ${stale.length ? `<div class="fxwarn">MATCH PLAYの記録があとから変わったため（リセットなど）、${stale.join('・')}の修正は使われていません。もう一度直してください。</div>` : ''}
    ${clockNote(m, st, sig, k)}
    ${strayNote(m)}
    ${errs.length ? `<div class="fxerr"><b>記録に矛盾があります</b><ul>${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
    <div class="fxtabs">${TABS.map(([t, l]) => `<button class="fxtab ${ui.tab === t ? 'on' : ''}" data-tab="${t}">${l}</button>`).join('')}<a class="fxtab fxlink" href="#/m/${m.id}/scimport" title="Sportscode の XML から出場・交代とイベントをまとめて直す">Sportscodeから直す ›</a></div>`;

  const body = { sub: tabSub, lineup: tabLineup, eject: tabEject, pp: tabPP, info: tabInfo, log: tabLog }[ui.tab](m, d, k, fp, cfg);
  return {
    active: 'acts',
    html: `${crumb}<h1>記録の修正</h1><p class="mu">交代・退場などの直しは「反映」を押した時点で、スタメンと試合情報は変えた時点で試合の記録になり、マッチレビューと分析にすぐ反映されます。「1つ戻す」も押した時点で記録に反映されます。時刻は残り時間（スコアボードと同じ）で、経過時間を小さく添えています。</p>${head}<div class="fxbody">${body}</div>`,
    bind: (root) => { bindFix(root, m, d, k, cfg, st, sig); bindMan(root, m); },
  };
}

// ---------- helpers on a period draft ----------
const lenOf = (fp) => fp.len || fp.elapsed;
const rem = (fp, at) => mmss(lenOf(fp) - at);
const remEl = (fp, at) => `<b>${rem(fp, at)}</b><small>（経過 ${mmss(at)}）</small>`;
function badge(cfg, pid) { const mm = cfg.members?.[pid] || {}; return pid ? `<span class="no ${mm.pos === 'GK' ? 'gk' : 'fp'}">${esc(mm.no ?? '?')}</span>` : ''; }
function nm(cfg, pid) { return pid ? `${badge(cfg, pid)} ${esc(playerById(pid)?.last || '')}` : '<span class="mu">空席</span>'; }
function plain(cfg, pid) { return pid ? `${cfg.members?.[pid]?.no ?? '?'} ${playerById(pid)?.last || ''}` : '空席'; }
function outOf(fp, ev) { const w = seatWalk(fp)[ev.seat].segs.find((g) => g.endEv === ev.id); return w ? w.pid : null; }
// 同じ場所の記録を、出場の並び（時刻、同じ秒は記録の順）で並べたもの。同じ秒の交代が2つあっても前後が分かる（記12）
function seatOrder(fp, seat) { return fp.ev.filter((e) => e.seat === seat).sort((a, b) => a.at - b.at); }
function onPitchAt(fp, at) { return seatWalk(fp).map((w) => { const g = w.segs.find((x) => x.from <= at && at < x.to) || w.segs[w.segs.length - 1]; return { seat: w.seat, pid: g.pid }; }); }
function bounds(fp, ev) { // the time range this event can move in (between the neighbours on the same place)
  const same = fp.ev.filter((e) => e.seat === ev.seat).sort((a, b) => a.at - b.at);
  const i = same.findIndex((e) => e.id === ev.id);
  return { lo: i > 0 ? same[i - 1].at : 0, hi: i < same.length - 1 ? same[i + 1].at : fp.elapsed };
}
function periodTimes(fp, key) {
  const t = {}; for (const s of fixData(fp, key).stints) { t[s.pid] = (t[s.pid] || 0) + (s.to - s.from); } return t;
}
// 前のピリオドで退場した選手（このピリオドには出られない）
function bannedBefore(d, k) {
  const s = new Set();
  for (const p of PERIODS) { if (p.key === k) break; const fp = d.periods[p.key]; if (fp) for (const e of fixData(fp, p.key).ejections) if (e.pid) s.add(e.pid); }
  return s;
}
// 選手の選択肢：出られる選手を上に、出られない選手は下に灰色（選べない）で理由つき
function pickOpts(cfg, ids, sel, why) {
  const ok = [], ng = [];
  for (const x of ids) { const r = why(x); (r ? ng : ok).push([x, r]); }
  return ok.map(([x]) => `<option value="${x}" ${x === sel ? 'selected' : ''}>${esc(plain(cfg, x))}</option>`).join('')
    + (ng.length ? `<optgroup label="出られない選手">${ng.map(([x, r]) => `<option value="${x}" disabled ${x === sel ? 'selected' : ''}>${esc(plain(cfg, x))} ― ${esc(r)}</option>`).join('')}</optgroup>` : '');
}
// 新しく増えた矛盾だけ（もとからある矛盾で、ほかの直しを止めないため）
function newErrs(fp, f2, cfg, banned) { const was = new Set(checkFix(fp, cfg, '', banned)); return checkFix(f2, cfg, '', banned).filter((e) => !was.has(e)); }
const memberList = (cfg) => Object.keys(cfg.members || {}).sort((a, b) => (parseInt(cfg.members[a].no, 10) || 999) - (parseInt(cfg.members[b].no, 10) || 999));

// ---------- 交代 ----------
function tabSub(m, d, k, fp, cfg) {
  const W = seatWalk(fp); const L = fp.elapsed || 1;
  const pc = (v) => (v / L * 100).toFixed(3);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => `<span style="left:${f * 100}%">${mmss(lenOf(fp) - f * fp.elapsed)}</span>`).join('');
  // 交代の印：押しやすい大きさ。近い2つは左右に少しずらして重ならないようにする
  const marks = (w) => {
    const ms = w.segs.filter((g) => g.startEv).map((g) => ({ g, e: fp.ev.find((x) => x.id === g.startEv) })).filter((x) => x.e?.kind === 'sub').sort((a, b) => a.g.from - b.g.from);
    const sh = ms.map(() => 0);
    for (let i = 1; i < ms.length; i++) if (!sh[i - 1] && (ms[i].g.from - ms[i - 1].g.from) / L < 0.035) { sh[i - 1] = -1; sh[i] = 1; }
    return ms.map(({ g, e }, i) => `<button class="gtk" style="left:${sh[i] ? `calc(${pc(g.from)}% ${sh[i] < 0 ? '-' : '+'} 15px)` : `${pc(g.from)}%`}" data-edit="${e.id}" title="この交代を直す" aria-label="この交代を直す"></button>`).join('');
  };
  const rows = W.map((w) => `<div class="gtr"><span class="gtl">枠${w.seat + 1}</span><div class="gtt">${w.segs.map((g) => {
    const wide = (g.to - g.from) / L > 0.07;
    const cls = !g.pid ? 'emp' : cfg.members?.[g.pid]?.pos === 'GK' ? 'gk' : '';
    return `<span class="gts ${cls}" style="left:${pc(g.from)}%;width:${pc(g.to - g.from)}%" title="${esc(plain(cfg, g.pid))}">${wide ? esc(g.pid ? plain(cfg, g.pid) : '空席') : ''}</span>`;
  }).join('')}${marks(w)}</div></div>`).join('');
  const subs = fp.ev.filter((e) => e.kind === 'sub').sort((a, b) => a.at - b.at);
  const list = subs.length ? subs.map((e) => `<tr><td>${remEl(fp, e.at)}</td><td>枠${e.seat + 1}</td><td>${nm(cfg, outOf(fp, e))}</td><td>→</td><td>${nm(cfg, e.in)}</td>
      <td class="fxact"><button class="btn sm" data-edit="${e.id}">直す</button><button class="btn sm" data-miss="${e.id}">押し間違い</button></td></tr>`).join('')
    : '<tr><td colspan="6" class="mu" style="text-align:center">このピリオドの交代はありません</td></tr>';
  return `<div class="card"><div class="gtax"><span></span><div>${ticks}</div></div>${rows}
      <p class="mu" style="margin:8px 0 0">○の印（交代の区切り）か、下の一覧の「直す」を押すと、時刻・OUT・INを直せます。</p></div>
    <div class="card"><div class="row between"><h2 class="h" style="margin:0">${periodLabel(k)}の交代（${subs.length}回）</h2><button class="btn pri" id="fxAddSub">＋ 交代を追加</button></div>
    <table class="fxtb"><tr><th>残り時間</th><th>枠</th><th>OUT</th><th></th><th>IN</th><th></th></tr>${list}</table>
    <p class="mu">「押し間違い」：その交代と、それを直すためにあとで押した逆の交代（同じ選手同士を戻した交代）をまとめて消し、出場をつなげます。</p></div>`;
}

// ---------- スタメン ----------
function tabLineup(m, d, k, fp, cfg) {
  const ms = memberList(cfg); const banned = bannedBefore(d, k);
  const why = (i) => (x) => { const f2 = clone(fp); f2.lineup[i] = x; return whyNot(f2, cfg, x, i, null, banned); };
  return `<div class="card"><h2 class="h" style="margin-top:0">${periodLabel(k)}のスタメン（各枠の最初の選手）</h2>
    <div class="fxlu">${fp.lineup.map((pid, i) => (pid == null && fp.startEmpty?.[i] ? `<label>枠${i + 1}</label><span class="mu">空席（前のピリオドの退場：${esc(plain(cfg, fp.startEmpty[i]))}）</span>` : `<label>枠${i + 1}</label><select data-lu="${i}">${pickOpts(cfg, ms, pid, why(i))}</select>`)).join('')}</div>
    <p class="mu">変えると、その枠の最初の交代まで、選んだ選手が出場していたことになります。</p></div>`;
}

// ---------- 退場・空席 ----------
function tabEject(m, d, k, fp, cfg) {
  const ej = fp.ev.filter((e) => e.kind === 'eject').sort((a, b) => a.at - b.at);
  // 2分経過前の補充は、退場と補充の間に失点の記録があるときだけ「失点による補充」。なければ注意を出す（保存は止めない。spec 8章・記13）
  const concs = watchEvents(m.id).list.filter((x) => !x.deleted && x.kind === 'conc' && x.period === k);
  const rows = ej.length ? ej.map((e) => {
    const fill = fp.ev.find((x) => x.kind === 'fill' && x.seat === e.seat && x.at >= e.at && !fp.ev.some((y) => y.kind === 'eject' && y.seat === e.seat && y.at > e.at && y.at <= x.at));
    const early = fill && fill.at - e.at < 120000;
    const byGoal = early && concs.some((x) => x.at >= e.at && x.at <= fill.at);
    const why = !early ? '' : byGoal ? ' <span class="tag">2分経過前（失点による補充）</span>' : ' <span class="tag warn">⚠ 2分経過前の補充です。間に失点の記録がありません（補充の時刻か、失点の記録を確かめてください）</span>';
    return `<tr><td>${remEl(fp, e.at)}</td><td>${nm(cfg, outOf(fp, e))}</td>
      <td>${fill ? `${remEl(fp, fill.at)}<br>${nm(cfg, fill.in)}${why}` : '<span class="mu">補充なし（最後まで空席）</span>'}</td>
      <td class="fxact"><button class="btn sm" data-ejedit="${e.id}">直す</button><button class="btn sm dangerline" data-ejdel="${e.id}">退場を削除</button></td></tr>`;
  }).join('') : '<tr><td colspan="4" class="mu" style="text-align:center">このピリオドの退場はありません</td></tr>';
  return `<div class="card"><div class="row between"><h2 class="h" style="margin:0">${periodLabel(k)}の退場・空席</h2><button class="btn" id="fxAddEj">＋ 退場を追加</button></div>
    <table class="fxtb"><tr><th>退場の時刻</th><th>退場した選手</th><th>補充（時刻・選手）</th><th></th></tr>${rows}</table>
    <p class="mu">空席の時間は誰の出場時間にも入りません。退場を削除すると、退場した選手は補充の時刻まで出場していたことになります。カードはイベント入力のファールで記録します。</p></div>`;
}

// ---------- パワープレー ----------
function tabPP(m, d, k, fp, cfg) {
  const list = (fp.pp || []).slice().sort((a, b) => a.from - b.from);
  const rows = list.length ? list.map((x) => `<tr><td>${x.team === 'own' ? '自チーム' : '相手チーム'}</td><td>${remEl(fp, x.from)}</td><td>${remEl(fp, x.to)}</td><td>${mmss(x.to - x.from)}</td>
    <td class="fxact"><button class="btn sm" data-ppedit="${x.id}">直す</button><button class="btn sm dangerline" data-ppdel="${x.id}">削除</button></td></tr>`).join('')
    : '<tr><td colspan="5" class="mu" style="text-align:center">このピリオドの5×4の時間帯はありません</td></tr>';
  return `<div class="card"><div class="row between"><h2 class="h" style="margin:0">${periodLabel(k)}の5×4の時間帯</h2><button class="btn" id="fxAddPP">＋ 5×4の時間帯を追加</button></div>
    <table class="fxtb"><tr><th>チーム</th><th>開始</th><th>終了</th><th>長さ</th><th></th></tr>${rows}</table>
    <p class="mu">特殊局面（自チームがGKをフィールドの選手と入れ替えていた区間）は交代の記録から計算されるので、「交代」タブで直します。</p></div>`;
}

// ---------- 試合情報 ----------
function tabInfo(m, d) {
  const v = d.info; const t = m.times || {};
  return `<div class="card"><div class="grid2">
    <div><label for="fiDate">日付</label><input id="fiDate" data-info="date" type="date" value="${esc(v.date)}"></div>
    <div><label for="fiOpp">対戦相手</label><input id="fiOpp" data-info="opponent" value="${esc(v.opponent)}"></div>
    <div><label for="fiCat">試合の区分（任意）</label><select id="fiCat" data-info="category">${optionTags(opts('matchCategories'), v.category, { blank: 'なし' })}</select></div>
    <div><label for="fiKo">キックオフ時刻（任意）</label><input id="fiKo" data-info="kickoff" type="time" value="${esc(v.kickoff)}"></div>
    <div class="span2"><label for="fiVenue">会場（任意）</label><input id="fiVenue" data-info="venue" value="${esc(v.venue)}"></div>
    <div class="span2"><label for="fiMemo">メモ（任意）</label><textarea id="fiMemo" data-info="memo" rows="2">${esc(v.memo)}</textarea></div></div></div>
    ${lenCard(m)}`;
}
// ピリオドの長さ（未5・2026-10-17 決定：試合が始まったあとは、長さはここでだけ変える）
const hasExtra = (m) => !!(m.times?.extra || ctx.st?.extraDecided === true || ['E1', 'E2'].some((k) => ctx.st?.periods?.[k]?.status && ctx.st.periods[k].status !== 'none'));
function lenCard(m) {
  const t = m.times || {}; const ex = hasExtra(m);
  return `<div class="card fxlen"><h2 class="h" style="margin-top:0">ピリオドの長さ</h2>
    <div class="fxlenrow"><label>前半・後半 <input id="fiHalf" type="number" min="1" max="40" inputmode="numeric" value="${t.half || 20}"> 分</label>
      ${ex ? `<label>延長前半・延長後半 <input id="fiExtra" type="number" min="1" max="20" inputmode="numeric" value="${t.extraHalf || 5}"> 分</label>` : '<span class="mu">延長なし</span>'}
      <button class="btn" id="fiLen">長さを変える…</button></div>
    <p class="mu">試合が始まったあとは、ピリオドの長さはここで変えます。変える前に、出場時間が変わる選手と、新しい長さの外に出てしまうイベントを確かめられます。</p></div>`;
}
// 長さを変えたときの影響：出場時間が変わる選手、長さの外になるイベント
function lenEffect(m, times) {
  const opsC = watchOps(m.id); const cfg0 = cfgOf(m); const cfg1 = { ...cfg0, times };
  const sig = periodSig(opsC.list);
  const st0 = replay(opsC.list, cfg0); st0.sig = sig; const st1 = replay(opsC.list, cfg1); st1.sig = sig;
  const M0 = matchModel(st0, Date.now(), m.fix), M1 = matchModel(st1, Date.now(), m.fix);
  const a = playerTable(M0), b = playerTable(M1);
  const players = [...new Set([...Object.keys(a), ...Object.keys(b)])].map((pid) => ({ pid, from: a[pid]?.total || 0, to: b[pid]?.total || 0 })).filter((x) => x.from !== x.to);
  const lenOfK = (k) => periodLen(cfg1, k);
  const evs = watchEvents(m.id).list.filter((e) => !e.deleted && e.at > lenOfK(e.period));
  const fixed = PERIODS.filter((p) => m.fix?.periods?.[p.key] && m.fix.periods[p.key].elapsed > lenOfK(p.key)).map((p) => p.label);
  return { players, evs, fixed, M1 };
}
async function changeLen(m, d) {
  const t = m.times || {}; const half = +($('#fiHalf')?.value); const ex = $('#fiExtra'); const extraHalf = ex ? +ex.value : (t.extraHalf || 5);
  if (!(half >= 1 && half <= 40) || !(extraHalf >= 1 && extraHalf <= 20)) return toast('長さは分の数で入れてください（前半・後半は1〜40分、延長は1〜20分）');
  if (half === (t.half || 20) && extraHalf === (t.extraHalf || 5)) return toast('長さが同じです');
  const times = { ...t, half, extraHalf };
  const ef = lenEffect(m, times);
  const cfg = cfgOf(m); const KL = Object.fromEntries(PERIODS.map((p) => [p.key, p.label]));
  const body = `<p>前半・後半 ${t.half || 20}分 → <b>${half}分</b>${hasExtra(m) ? `、延長 ${t.extraHalf || 5}分 → <b>${extraHalf}分</b>` : ''}</p>
    <h3>出場時間が変わる選手</h3>${ef.players.length ? `<table class="fxtb">${ef.players.map((x) => `<tr><td>${nm(cfg, x.pid)}</td><td>${mmss(x.from)} → <b>${mmss(x.to)}</b></td></tr>`).join('')}</table>` : '<p class="mu">ありません</p>'}
    <h3>新しい長さの外になるイベント</h3>${ef.evs.length ? `<p class="err">${ef.evs.length}件：${ef.evs.slice(0, 8).map((e) => `${esc(KL[e.period] || e.period)} 経過${mmss(e.at)}（${esc(evLabel(e))}）`).join('、')}${ef.evs.length > 8 ? ' ほか' : ''}。イベント入力で時刻を直してください。</p>` : '<p class="mu">ありません</p>'}
    ${ef.fixed.length ? `<p class="err">${ef.fixed.join('・')}は記録の修正で直した記録が、新しい長さより長くなっています。交代タブで確かめてください。</p>` : ''}
    <p class="mu">変えると、すぐに試合の記録に反映されます（マッチレビュー・分析・書き出しも新しい長さで数えます）。「1つ戻す」で前の長さに戻せます。</p>`;
  if (!(await confirmBox({ title: 'ピリオドの長さを変えますか？', body, ok: '長さを変える' }))) return;
  const before = clone({ periods: d.periods, info: d.info }); const now = Date.now();
  addFixLog(m.id, { kind: 'step', seq: now * 100, saveT: now, devName: devName(), type: '試合情報', text: `ピリオドの長さ 前後半 ${t.half || 20}分 → ${half}分${hasExtra(m) && extraHalf !== (t.extraHalf || 5) ? `、延長 ${t.extraHalf || 5}分 → ${extraHalf}分` : ''}`, before, timesBefore: clone(t), timesFixedBefore: !!m.timesFixed });
  put(teamPath('matches', m.id), { times, timesFixed: true });
  Object.assign(m, { times, timesFixed: true });
  const evC = watchEvents(m.id); if (evC.ready) recheckEvents(m, ef.M1, evC.list, { quiet: true });
  toast('ピリオドの長さを変えました'); render();
}
const evLabel = (e) => KIND[e.kind]?.label || 'イベント';
// 取り消す直しの中に長さの直しがあれば、いちばん古いものの前の長さに戻す
function restoreTimes(m, undone) {
  const s = undone.find((x) => x.timesBefore); if (!s) return;
  const times = clone(s.timesBefore); const timesFixed = !!s.timesFixedBefore;
  put(teamPath('matches', m.id), { times, timesFixed }); Object.assign(m, { times, timesFixed });
}

// ---------- 履歴 ----------
// 古い順に「MATCH PLAYの記録 → 直し」と並べ、新しい順に表示する。
// 各行の「ここに戻す」は、その直しのすぐあとの状態に戻す（それより新しい直しは「戻しました」になる）。いちばん新しい有効な行が「いまの状態」
function tabLog(m, d) {
  const c = watchFixLog(m.id);
  const types = ['交代', 'スタメン', '退場', 'パワープレー', '試合情報'];
  const f = ui.logType || '';
  const fmt = (t) => { const x = new Date(t); return `${x.getMonth() + 1}/${x.getDate()} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
  const A = activeSteps(m);
  const rows = [{ origin: true }]; // 古い順
  // 以前の版で保存した直しは、MATCH PLAYの記録に戻すまでは記録に効いているので出す
  if (legacyInEffect(m)) for (const r of c.list.filter((x) => !x.kind).sort((a, b) => a.t - b.t)) for (const it of r.items || []) rows.push({ legacy: true, t: r.t, dev: r.devName, type: it.type, text: it.text });
  // 戻した直しは出さない（いま記録に効いている直しだけ）
  for (const x of A) rows.push({ saved: A.indexOf(x), t: x.saveT, dev: x.devName, type: x.type, text: x.text });
  const cur = rows.length - 1;
  const body = rows.map((r, i) => ({ r, i })).reverse().filter(({ r }) => !f || r.origin || r.type === f).map(({ r, i }) => {
    const now = i === cur ? '<span class="tag on">いまの状態</span>' : '';
    if (r.origin) return `<tr class="lgorig"><td colspan="4"><b>MATCH PLAYの記録（修正する前）</b> ${now}</td><td>${i === cur ? '' : '<button class="btn sm" data-goto="origin">ここに戻す</button>'}</td></tr>`;
    const btn = i === cur || r.legacy ? '' : `<button class="btn sm" data-goto="saved:${r.saved}">ここに戻す</button>`;
    const st = r.legacy ? '<span class="tag">以前の版の記録</span> ' : '';
    return `<tr><td>${fmt(r.t)}</td><td>${esc(r.dev || '')}</td><td>${esc(r.type)}</td><td>${st}<span class="lgtx">${esc(r.text)}</span> ${now}</td><td>${btn}</td></tr>`;
  }).join('');
  return `<div class="card"><div class="row between"><h2 class="h" style="margin:0">いま記録に入っている修正（新しい順）</h2>
    <select id="fxLogType" style="width:auto;min-width:200px"><option value="">すべての種類</option>${types.map((t) => `<option ${t === f ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <table class="fxtb lg"><tr><th>日時</th><th>端末</th><th>種類</th><th>内容</th><th></th></tr>${body}</table>
    <p class="mu">MATCH PLAYの記録に、ここに並んでいる直しを加えたものが、いまの試合の記録です。「ここに戻す」を押すと、その直しをしたすぐあとの状態に戻り、それより新しい直しは取り消されて一覧から消えます。いちばん下の「MATCH PLAYの記録」か、上の「MATCH PLAYの記録に戻す」で、修正する前に戻せます。どれも押した時点で記録に反映されます。</p></div>`;
}

// ---------- 戻す（押した時点で記録に反映） ----------
const nowMark = () => ({ t: Date.now(), devName: devName() });
// 1つ戻す：いちばん新しい直しを取り消す
// 取り消す直しのうち「試合情報」の直しが変えた項目（その直しの前と後で値が違う項目）
function infoKeysOf(m, undone) {
  const all = savedSteps(m); const keys = new Set();
  for (const s of undone) {
    if (s.type !== '試合情報') continue;
    const next = all[all.indexOf(s) + 1];
    const after = next?.before?.info || Object.fromEntries(INFO_KEYS.map((k) => [k, m[k] ?? '']));
    for (const k of INFO_KEYS) if ((s.before?.info?.[k] ?? '') !== (after[k] ?? '')) keys.add(k);
  }
  return [...keys];
}
function undoOne(m) {
  const s = activeSteps(m).pop(); if (!s) return;
  if (s.timesBefore) { restoreTimes(m, [s]); updFixLog(m.id, s.id, { undone: nowMark() }); toast('1つ戻しました（ピリオドの長さ）'); return render(); }
  writeState(m, s.before, false, infoKeysOf(m, [s]));
  updFixLog(m.id, s.id, { undone: nowMark() });
  toast(`1つ戻しました（${s.type}）`);
  render();
}
// 履歴の「ここに戻す」：その行の直しのすぐあとの状態にする（それより新しい直しを取り消す）
async function goTo(m, d, where) {
  const A = activeSteps(m); const [kind, n] = where.split(':'); const i = +n;
  const later = kind === 'origin' ? A.length : A.length - 1 - i;
  const ask = kind === 'origin'
    ? { title: 'MATCH PLAYの記録に戻しますか？', body: `<p>${later ? `修正（${later}件）をすべて取り消して、` : '修正をすべて取り消して、'}MATCH PLAYで記録したとおりの状態に戻します。すぐに試合の記録に反映されます。</p>`, ok: 'MATCH PLAYの記録に戻す', danger: true }
    : { title: 'ここに戻しますか？', body: `<p>この直しをしたすぐあとの状態に戻します。${later ? `これより新しい直し（${later}件）が取り消されます。` : ''}すぐに試合の記録に反映されます。</p>`, ok: 'ここに戻す' };
  if (!(await confirmBox(ask))) return;
  const mark = nowMark();
  if (kind === 'origin') {
    const first = A[0]?.before.info || d.info;
    restoreTimes(m, A);
    writeState(m, { periods: ctx.origin.periods, info: first }, true, infoKeysOf(m, A));
    addFixLog(m.id, { kind: 'note', seq: mark.t * 100, saveT: mark.t, devName: mark.devName, type: '戻す', text: 'MATCH PLAYの記録（修正する前）に戻した' });
    A.forEach((x) => updFixLog(m.id, x.id, { undone: mark }));
  } else {
    restoreTimes(m, A.slice(i + 1));
    writeState(m, A[i + 1].before, false, infoKeysOf(m, A.slice(i + 1)));
    A.slice(i + 1).forEach((x) => updFixLog(m.id, x.id, { undone: mark }));
  }
  toast('戻しました');
  render();
}

// ---------- actions ----------
function bindFix(root, m, d, k, cfg, st, sig) {
  const fp = d.periods[k];
  // 直しを1つ記録する：直す前の状態を履歴に残し、直したあとの記録を試合に書く
  const commit = (type, text, mutate) => {
    const before = clone({ periods: d.periods, info: d.info });
    mutate();
    const t = Date.now();
    addFixLog(m.id, { kind: 'step', seq: t * 100, saveT: t, devName: devName(), type, text: `${['試合情報'].includes(type) ? '' : periodLabel(k) + ' '}${text}`, before });
    writeState(m, d);
    render();
  };
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.per) { ui.period = b.dataset.per; return render(); }
    if (b.dataset.tab) { ui.tab = b.dataset.tab; return render(); }
    if (b.dataset.edit) return subModal(m, d, k, fp, cfg, b.dataset.edit, commit);
    if (b.dataset.miss) return missPress(fp, cfg, b.dataset.miss, commit, bannedBefore(d, k));
    if (b.id === 'fxAddSub') return subModal(m, d, k, fp, cfg, null, commit);
    if (b.dataset.ejedit) return ejectModal(d, k, fp, cfg, b.dataset.ejedit, commit);
    if (b.dataset.ejdel) return ejectDelete(fp, cfg, b.dataset.ejdel, commit, bannedBefore(d, k));
    if (b.id === 'fxAddEj') return ejectModal(d, k, fp, cfg, null, commit);
    if (b.dataset.ppedit) return ppModal(fp, b.dataset.ppedit, commit);
    if (b.dataset.ppdel) { const x = fp.pp.find((y) => y.id === b.dataset.ppdel); return commit('パワープレー', `5×4（${x.team === 'own' ? '自' : '相手'}）残り${rem(fp, x.from)}〜${rem(fp, x.to)} を削除`, () => { fp.pp = fp.pp.filter((y) => y.id !== x.id); }); }
    if (b.id === 'fxAddPP') return ppModal(fp, null, commit);
    if (b.id === 'fxUndo') return undoOne(m);
    if (b.id === 'fiLen') return changeLen(m, d);
    if (b.dataset.goto) return goTo(m, d, b.dataset.goto);
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.lu != null) { const i = +t.dataset.lu; const old = fp.lineup[i]; commit('スタメン', `枠${i + 1}のスタメン ${plain(cfg, old)} → ${plain(cfg, t.value)}`, () => { fp.lineup[i] = t.value; }); }
    if (t.dataset.info) { const f = t.dataset.info; const lab = { date: '日付', opponent: '対戦相手', category: '試合の区分', kickoff: 'キックオフ時刻', venue: '会場', memo: 'メモ' }[f]; const old = d.info[f]; if ((f === 'date' || f === 'opponent') && !t.value.trim()) { toast('日付と対戦相手は空にできません'); t.value = old; return; } if (old !== t.value) commit('試合情報', `${lab} ${old || '（なし）'} → ${t.value || '（なし）'}`, () => { d.info[f] = t.value; }); }
    if (t.id === 'fxLogType') { ui.logType = t.value; render(); }

  });
}

// 時刻の入力つきの小さな画面
// orig：直す前の時刻（あれば「元の時刻に戻す」ボタンを出す。打ち間違えたときにすぐ戻せる）
function timeField(fp, id, at, lo, hi, title, orig = null) {
  const back = orig != null ? `<button type="button" class="btn sm fxorig" data-orig="${Math.round((lenOf(fp) - orig) / 1000)}">↺ 元の時刻（残り ${rem(fp, orig)}）に戻す</button>` : '';
  return `<div class="fxtime"><div class="fxtl">${title}<small>入れられる範囲：残り ${rem(fp, hi)} 〜 ${rem(fp, lo)}</small></div>${back}${keypadHTML({ steps: [-5, -1, 1, 5], id })}</div>`;
}
const bindOrig = (md, kp) => { const b = md.querySelector('[data-orig]'); if (b) b.onclick = () => kp.set(+b.dataset.orig); };
function remToAt(fp, sec) { return Math.max(0, Math.min(fp.elapsed, lenOf(fp) - sec * 1000)); }

function subModal(m, d, k, fp, cfg, id, commit) {
  const ev = id ? fp.ev.find((x) => x.id === id) : null;
  const ms = memberList(cfg); const banned = bannedBefore(d, k); const newId = newEvId();
  let lo = 0, hi = fp.elapsed; if (ev) ({ lo, hi } = bounds(fp, ev));
  const out0 = ev ? outOf(fp, ev) : null;
  const md = openModal(`<h2>${ev ? `交代を直す（${periodLabel(k)} 残り${rem(fp, ev.at)}）` : `交代を追加（${periodLabel(k)}）`}</h2>
    <div class="fxmod">${timeField(fp, 'kpSub', ev ? ev.at : fp.elapsed / 2, lo, hi, '交代の時刻（残り時間）', ev ? ev.at : null)}
      <div class="fxside">
        <label>OUT（その枠に座っていた選手）</label><select id="fxOut"></select>
        <label>IN（入った選手）</label><select id="fxIn"></select>
        <div id="fxRet" class="fxret" hidden><label class="fxretchk"><input type="checkbox" id="fxRetOn"> <span id="fxRetLbl">この枠に戻った交代も一緒に入れる</span></label>
          <div id="fxRetBody" hidden><label>戻った時刻（残り時間）</label><div class="fxrett"><button type="button" class="btn sm" data-rs="5">−5秒</button><button type="button" class="btn sm" data-rs="1">−1秒</button><input id="fxRetT" inputmode="numeric" autocomplete="off"><button type="button" class="btn sm" data-rs="-1">＋1秒</button><button type="button" class="btn sm" data-rs="-5">＋5秒</button></div>
          <small class="mu" id="fxRetRange"></small><label>戻った（入った）選手</label><select id="fxRetIn"></select></div></div>
        <p class="mu fxnote">灰色の選手は、その時間に出られないため選べません（理由つき）。「あとで別の枠に出る選手」は、この枠に戻った時刻と選手を一緒に入れると選べます。</p>
        <div id="fxPrev" class="fxprev"></div></div></div>
    <div class="mfoot">${ev ? '<button class="btn dangerline" data-del>この交代を削除</button><span class="sp"></span>' : ''}<button class="btn" data-c>やめる</button><button class="btn pri" data-ok>反映</button></div>`, { wide: true });
  const outSel = md.querySelector('#fxOut'), inSel = md.querySelector('#fxIn'), okBtn = md.querySelector('[data-ok]');
  let curIn = ev ? ev.in : '', curOut = out0 || '';
  const retId = newEvId(); let retAt = null, retPid = '', retForced = false;
  const retBox = md.querySelector('#fxRet'), retOn = md.querySelector('#fxRetOn'), retBody = md.querySelector('#fxRetBody'), retT = md.querySelector('#fxRetT'), retIn = md.querySelector('#fxRetIn');
  const curRet = () => (!ev && retOn.checked && retAt != null ? { at: retAt, pid: retPid } : null);
  // 入力から、直したあとのピリオドの記録をつくる（inStart / outStart：IN・OUTの選手の区間が始まる記録）
  const build = (inPid, outPid, ret = curRet()) => {
    const v = kp.value(); if (!v.ok) return { err: v.msg };
    const at = remToAt(fp, v.sec);
    const f2 = clone(fp);
    if (ev) {
      const e2 = f2.ev.find((x) => x.id === ev.id); e2.at = at; e2.in = inPid;
      // OUTの選手の区間を始めた記録＝並びで1つ前（同じ秒でも記録の順で決める）
      const so = seatOrder(fp, ev.seat); const pi = so.findIndex((x) => x.id === ev.id) - 1;
      const prev = pi >= 0 && so[pi].kind !== 'eject' ? f2.ev.find((x) => x.id === so[pi].id) : null;
      if (outPid && outPid !== out0) { if (prev) prev.in = outPid; else f2.lineup[ev.seat] = outPid; } // OUTを変える＝その前に座っていた選手を入れ替える
      return { f2, at, seat: ev.seat, inStart: ev.id, outStart: prev ? prev.id : null };
    }
    const seat = onPitchAt(f2, at).find((x) => x.pid === outPid)?.seat;
    if (seat == null) return { err: 'OUTする選手を選んでください' };
    f2.ev.push({ id: newId, kind: 'sub', seat, at, in: inPid });
    // 戻りの交代（2026-12-05）：同じ枠に、あとの時刻で入れ替わった交代も一緒に入れる
    if (ret) {
      const end = seatWalk(f2)[seat].segs.find((g) => g.startEv === newId)?.to ?? fp.elapsed;
      if (!(ret.at > at)) return { err: '戻った時刻は、交代の時刻より後にしてください' };
      if (ret.at > end) return { err: `戻った時刻は、この枠の次の交代（残り${rem(fp, end)}）より前にしてください` };
      if (!ret.pid) return { err: '戻った選手を選んでください' };
      f2.ev.push({ id: retId, kind: 'sub', seat, at: ret.at, in: ret.pid });
    }
    return { f2, at, seat, inStart: newId, end: ret ? ret.at : null };
  };
  // あとで別の枠に出る選手：その出場が始まる時刻（この枠に入った時刻より後で、いちばん早いもの）。なければ null
  const laterAt = (pid) => {
    const v = kp.value(); if (!v.ok || ev) return null;
    const r = build(pid, curOut, null); if (r.err) return null;
    const W = seatWalk(r.f2); const seg = W[r.seat].segs.find((g) => g.startEv === newId); if (!seg) return null;
    const c = W.flatMap((w) => w.segs.filter((g) => g.pid === pid && g.to > g.from && g.startEv !== newId)).filter((g) => g.from > r.at && g.from < seg.to);
    if (!c.length) return null;
    const busyNow = W.some((w) => w.segs.some((g) => g.pid === pid && g.startEv !== newId && g.from <= r.at && r.at < g.to));
    return busyNow ? null : Math.min(...c.map((g) => g.from));
  };
  const whyIn = (x, ret = curRet()) => {
    if (x === curOut) return 'OUTの選手です';
    const r = build(x, curOut, ret); return r.err ? null : whyNot(r.f2, cfg, x, r.seat, r.inStart, banned);
  };
  // INの選択肢（追加のとき）：出られる選手／戻りを入れれば出られる選手（あとで別の枠に出る）／出られない選手
  const inOpts = () => {
    const ok = [], later = [], ng = [];
    for (const x of ms) {
      const w = whyIn(x); if (!w) { ok.push(x); continue; }
      const c = x !== curOut ? laterAt(x) : null;
      if (c != null && !whyIn(x, { at: c, pid: curOut })) later.push([x, c]); else ng.push([x, w]);
    }
    const o = (x, lab = '') => `<option value="${x}" ${x === curIn ? 'selected' : ''}>${esc(plain(cfg, x))}${lab}</option>`;
    return ok.map((x) => o(x)).join('')
      + (later.length ? `<optgroup label="あとで別の枠に出る選手（この枠に戻った時刻も入れます）">${later.map(([x, c]) => o(x, ` ― 残り${rem(fp, c)}までに戻る`)).join('')}</optgroup>` : '')
      + (ng.length ? `<optgroup label="出られない選手">${ng.map(([x, r]) => `<option value="${x}" disabled ${x === curIn ? 'selected' : ''}>${esc(plain(cfg, x))} ― ${esc(r)}</option>`).join('')}</optgroup>` : '');
  };
  const parseRem = (t) => { const m2 = String(t).trim().match(/^(\d{1,2})[:：]?(\d{2})$/); return m2 && +m2[2] < 60 ? +m2[1] * 60 + +m2[2] : null; };
  const whyRet = (x) => { if (x === curIn) return 'INの選手です'; const r = build(curIn, curOut, { at: retAt, pid: x }); return r.err ? null : whyNot(r.f2, cfg, x, r.seat, retId, banned); };
  // 戻りの欄：INの選手が「あとで別の枠に出る」ときは必ず入れる（初めは、その出場の前の時刻・OUTした選手）
  const refreshRet = () => {
    if (ev) { retBox.hidden = true; return; }
    const v = kp.value(); retBox.hidden = !v.ok || !curIn;
    if (retBox.hidden) return;
    const c = whyIn(curIn, null) ? laterAt(curIn) : null;
    const was = retForced; retForced = c != null;
    if (retForced) { retOn.checked = true; retOn.disabled = true; if (!was || retAt == null || retAt > c) { retAt = c; retPid = curOut; } }
    else { retOn.disabled = false; if (was) { retOn.checked = false; retAt = null; } }
    md.querySelector('#fxRetLbl').textContent = retForced ? `${plain(cfg, curIn)} は残り${rem(fp, c)}に別の枠に出るので、それまでにこの枠に戻った交代も入れます` : 'この枠に戻った（入れ替わった）交代も一緒に入れる';
    retBody.hidden = !retOn.checked;
    if (!retOn.checked) return;
    const at = remToAt(fp, v.sec);
    const r0 = build(curIn, curOut, null); const end = r0.err ? fp.elapsed : (seatWalk(r0.f2)[r0.seat].segs.find((g) => g.startEv === newId)?.to ?? fp.elapsed);
    const hiR = retForced ? Math.min(c, end) : end;
    if (retAt == null || retAt <= at || retAt > hiR) retAt = Math.min(hiR, at + 60000);
    if (!retPid) retPid = curOut;
    if (document.activeElement !== retT) retT.value = rem(fp, retAt);
    md.querySelector('#fxRetRange').textContent = `入れられる範囲：残り ${rem(fp, hiR)} 〜 ${rem(fp, Math.min(hiR, at + 1000))}`;
    retIn.innerHTML = pickOpts(cfg, ms, retPid, whyRet); if (!retPid || whyRet(retPid)) { const f = [...retIn.options].find((o) => !o.disabled); retPid = f?.value || ''; if (f) retIn.value = retPid; }
  };
  const whyOut = (x) => {
    if (x === curIn) return 'INの選手です';
    const r = build(curIn, x); return r.err ? null : whyNot(r.f2, cfg, x, r.seat, r.outStart, banned);
  };
  const refresh = () => {
    const v = kp.value();
    if (!ev) { // 追加：その時刻にピッチにいる選手からOUTを選ぶ
      if (v.ok) { const at = remToAt(fp, v.sec); const on = onPitchAt(fp, at).filter((x) => x.pid); if (!on.some((x) => x.pid === curOut)) curOut = on[0]?.pid || ''; outSel.innerHTML = on.map((x) => `<option value="${x.pid}" ${x.pid === curOut ? 'selected' : ''}>${esc(plain(cfg, x.pid))}（枠${x.seat + 1}）</option>`).join(''); }
    } else outSel.innerHTML = pickOpts(cfg, ms, curOut, whyOut);
    if (v.ok) { inSel.innerHTML = ev ? pickOpts(cfg, ms, curIn, whyIn) : inOpts(); if (!curIn || inSel.value !== curIn) curIn = inSel.value; }
    refreshRet();
    preview();
  };
  const check = () => {
    if (!curIn) return { err: 'INの選手を選んでください' };
    const r = build(curIn, curOut); if (r.err) return r;
    if (curIn === curOut) return { err: 'OUTとINが同じ選手です' };
    const wi = whyNot(r.f2, cfg, curIn, r.seat, r.inStart, banned); if (wi) return { ...r, err: `${plain(cfg, curIn)} は出られません：${wi}` };
    const ret = curRet();
    if (ret) { const wr = whyNot(r.f2, cfg, ret.pid, r.seat, retId, banned); if (wr) return { ...r, err: `${plain(cfg, ret.pid)} は戻れません：${wr}` }; }
    if (ev && curOut !== out0) { const wo = whyNot(r.f2, cfg, curOut, r.seat, r.outStart, banned); if (wo) return { ...r, err: `${plain(cfg, curOut)} は出られません：${wo}` }; }
    const ne = newErrs(fp, r.f2, cfg, banned); if (ne.length) return { ...r, err: ne[0] };
    return r;
  };
  const preview = () => {
    const r = check(); const box = md.querySelector('#fxPrev');
    okBtn.disabled = !!r.err;
    if (!r.f2) { box.innerHTML = `<p class="err">${esc(r.err)}</p>`; return; }
    const a = periodTimes(fp, k), b = periodTimes(r.f2, k);
    const ch = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((pid) => (a[pid] || 0) !== (b[pid] || 0));
    box.innerHTML = `${r.err ? `<p class="err">${esc(r.err)}</p>` : ''}<b>出場時間の変化（${periodLabel(k)}）</b>${ch.length ? `<table>${ch.map((pid) => `<tr><td>${nm(cfg, pid)}</td><td>${mmss(a[pid] || 0)} → <b>${mmss(b[pid] || 0)}</b></td></tr>`).join('')}</table>` : '<p class="mu">変化なし</p>'}`;
  };
  const kp = bindKeypad(md, { init: Math.round((lenOf(fp) - (ev ? ev.at : fp.elapsed / 2)) / 1000), min: Math.round((lenOf(fp) - hi) / 1000), max: Math.round((lenOf(fp) - lo) / 1000), onChange: () => setTimeout(refresh) });
  bindOrig(md, kp);
  outSel.onchange = () => { if (retPid === curOut) retPid = outSel.value; curOut = outSel.value; refresh(); };
  inSel.onchange = () => { curIn = inSel.value; refresh(); };
  retOn.onchange = () => { retAt = null; refresh(); };
  retIn.onchange = () => { retPid = retIn.value; refresh(); };
  retT.onchange = () => { const sec = parseRem(retT.value); if (sec == null) { toast('戻った時刻は「7:30」のように入れてください'); retT.value = retAt != null ? rem(fp, retAt) : ''; return; } retAt = remToAt(fp, sec); retT.blur(); refresh(); };
  md.querySelectorAll('[data-rs]').forEach((b) => b.onclick = () => { if (retAt == null) return; retAt = Math.max(0, Math.min(fp.elapsed, retAt + +b.dataset.rs * 1000)); retT.value = rem(fp, retAt); refresh(); });
  refresh();
  md.querySelector('[data-c]').onclick = closeModal;
  const del = md.querySelector('[data-del]');
  // 削除も、ほかの直しと同じく新しい矛盾ができるときは止める（記2）
  if (del) del.onclick = () => {
    const f2 = clone(fp); f2.ev = f2.ev.filter((x) => x.id !== ev.id);
    const ne = newErrs(fp, f2, cfg, banned); if (ne.length) return toast(`削除できません：${ne[0]}`);
    closeModal(); commit('交代', `残り${rem(fp, ev.at)} ${plain(cfg, out0)} → ${plain(cfg, ev.in)} を削除`, () => { fp.ev = fp.ev.filter((x) => x.id !== ev.id); });
  };
  okBtn.onclick = () => {
    const r = check(); if (r.err) return toast(r.err);
    closeModal();
    const text = ev ? `残り${rem(fp, ev.at)} ${plain(cfg, out0)} → ${plain(cfg, ev.in)} を 残り${rem(fp, r.at)} ${plain(cfg, curOut)} → ${plain(cfg, curIn)} に`
      : `交代を追加：残り${rem(fp, r.at)} ${plain(cfg, curOut)} → ${plain(cfg, curIn)}${curRet() ? `、残り${rem(fp, curRet().at)} ${plain(cfg, curIn)} → ${plain(cfg, curRet().pid)}` : ''}`;
    commit('交代', text, () => { fp.ev = r.f2.ev; fp.lineup = r.f2.lineup; });
  };
}

// 押し間違い：この交代と、それを直すために押した逆の交代（同じ場所で同じ選手同士を戻した交代）をまとめて消す
async function missPress(fp, cfg, id, commit, banned = new Set()) {
  const ev = fp.ev.find((x) => x.id === id); const out = outOf(fp, ev);
  // 戻しの交代：同じ場所で、並びがこの交代よりあと（同じ秒でも記録の順があと。記12）
  const so = seatOrder(fp, ev.seat);
  const rev = so.slice(so.findIndex((x) => x.id === ev.id) + 1).filter((x) => x.kind === 'sub')
    .find((x) => x.in === out && outOf(fp, x) === ev.in);
  { const f2 = clone(fp); f2.ev = f2.ev.filter((x) => x.id !== ev.id && x.id !== rev?.id);
    const ne = newErrs(fp, f2, cfg, banned); if (ne.length) return toast(`消せません：${ne[0]}`); } // 記2
  const body = rev
    ? `<p>残り${rem(fp, ev.at)}の「${esc(plain(cfg, out))} → ${esc(plain(cfg, ev.in))}」と、直すために押した残り${rem(fp, rev.at)}の「${esc(plain(cfg, ev.in))} → ${esc(plain(cfg, out))}」をまとめて消します。</p><p>${esc(plain(cfg, out))} は途切れずに出場し、${esc(plain(cfg, ev.in))} のこの間の出場は消えます。</p>`
    : `<p>このあとに、同じ選手同士を戻した交代が見つかりません。この交代（${esc(plain(cfg, out))} → ${esc(plain(cfg, ev.in))}）だけを消し、${esc(plain(cfg, out))} が次の交代まで出場していたことにしますか？</p>`;
  if (!(await confirmBox({ title: '押し間違いとして消しますか？', body, ok: '消す' }))) return;
  commit('交代', rev ? `押し間違い：残り${rem(fp, ev.at)} ${plain(cfg, out)} → ${plain(cfg, ev.in)} と 残り${rem(fp, rev.at)} の戻しの交代を削除` : `押し間違い：残り${rem(fp, ev.at)} ${plain(cfg, out)} → ${plain(cfg, ev.in)} を削除`,
    () => { fp.ev = fp.ev.filter((x) => x.id !== ev.id && x.id !== rev?.id); });
}

function ejectModal(d, k, fp, cfg, id, commit) {
  const ev = id ? fp.ev.find((x) => x.id === id) : null;
  const fill = ev ? fp.ev.find((x) => x.kind === 'fill' && x.seat === ev.seat && x.at >= ev.at) : null;
  const ms = memberList(cfg); const banned = bannedBefore(d, k);
  const evId = ev?.id || newEvId(), fillId = fill?.id || newEvId();
  const md = openModal(`<h2>${ev ? '退場を直す' : '退場を追加'}</h2>
    <div class="fxmod">${timeField(fp, 'kpEj', ev ? ev.at : fp.elapsed / 2, 0, fp.elapsed, '退場の時刻（残り時間）', ev ? ev.at : null)}
      <div class="fxside"><label>退場した選手</label><select id="ejWho"></select>
        <label><input type="checkbox" id="ejHasFill" ${fill || !ev ? 'checked' : ''}> 補充した</label>
        <label>補充の時刻（残り時間）</label><input id="ejFillT" inputmode="numeric" value="${fill ? rem(fp, fill.at) : ''}" placeholder="例 12:30">
        <label>補充した選手</label><select id="ejFillWho"></select>
        <p class="mu">補充の時刻は「12:30」または「1230」の形で入れてください。灰色の選手は、その時間に出られないため選べません。</p>
        <p class="err" id="ejErr"></p></div></div>
    <div class="mfoot"><button class="btn" data-c>やめる</button><button class="btn pri" data-ok>反映</button></div>`, { wide: true });
  const who = md.querySelector('#ejWho'), fillWho = md.querySelector('#ejFillWho'), okBtn = md.querySelector('[data-ok]');
  const hasFill = md.querySelector('#ejHasFill'), fillT = md.querySelector('#ejFillT');
  let curFill = fill?.in || '';
  const kp = bindKeypad(md, { init: Math.round((lenOf(fp) - (ev ? ev.at : fp.elapsed / 2)) / 1000), min: Math.round((lenOf(fp) - fp.elapsed) / 1000), max: Math.round(lenOf(fp) / 1000), onChange: () => setTimeout(refresh) });
  bindOrig(md, kp);
  // 入力から、直したあとのピリオドの記録をつくる
  const build = (fillPid) => {
    const v = kp.value(); if (!v.ok) return { err: v.msg };
    const at = remToAt(fp, v.sec);
    const f2 = clone(fp);
    const seat = ev ? ev.seat : onPitchAt(f2, at).find((x) => x.pid === who.value)?.seat;
    if (seat == null) return { err: '退場した選手を選んでください' };
    f2.ev = f2.ev.filter((x) => x.id !== ev?.id && x.id !== fill?.id);
    f2.ev.push({ id: evId, kind: 'eject', seat, at, reason: ev?.reason || null });
    if (hasFill.checked) {
      const mt = fillT.value.trim().match(/^(\d{1,2}):?(\d{2})$/);
      if (!mt || +mt[2] > 59) return { err: '補充の時刻を「12:30」の形で入れてください', at, seat };
      const fat = remToAt(fp, +mt[1] * 60 + +mt[2]);
      if (fat < at) return { err: '補充の時刻が退場より前になっています', at, seat };
      f2.ev.push({ id: fillId, kind: 'fill', seat, at: fat, in: fillPid });
    }
    return { f2, at, seat };
  };
  const whyFill = (x) => { const r = build(x); return r.f2 && hasFill.checked ? whyNot(r.f2, cfg, x, r.seat, fillId, banned) : null; };
  const check = () => {
    const r = build(curFill); if (r.err) return r;
    if (hasFill.checked) { const w = whyNot(r.f2, cfg, curFill, r.seat, fillId, banned); if (w) return { ...r, err: `${plain(cfg, curFill)} は補充に入れません：${w}` }; }
    const ne = newErrs(fp, r.f2, cfg, banned); if (ne.length) return { ...r, err: ne[0] };
    return r;
  };
  function refresh() {
    const v = kp.value();
    if (!ev && v.ok) {
      const at = remToAt(fp, v.sec); const cur = who.value;
      const on = onPitchAt(fp, at).filter((x) => x.pid);
      who.innerHTML = on.map((x) => `<option value="${x.pid}" ${x.pid === cur ? 'selected' : ''}>${esc(plain(cfg, x.pid))}（枠${x.seat + 1}）</option>`).join('');
    }
    fillWho.innerHTML = pickOpts(cfg, ms, curFill, whyFill); if (!curFill) curFill = fillWho.value;
    const r = check(); md.querySelector('#ejErr').textContent = r.err || ''; okBtn.disabled = !!r.err;
  }
  if (ev) { const o = outOf(fp, ev); who.innerHTML = `<option value="${o}">${esc(plain(cfg, o))}</option>`; }
  who.onchange = refresh; hasFill.onchange = refresh; fillT.oninput = refresh; fillWho.onchange = () => { curFill = fillWho.value; refresh(); };
  refresh();
  md.querySelector('[data-c]').onclick = closeModal;
  okBtn.onclick = () => {
    const r = check(); if (r.err) return toast(r.err);
    closeModal();
    commit('退場', `${ev ? '退場を直す' : '退場を追加'}：残り${rem(fp, r.at)} ${plain(cfg, who.value || outOf(fp, ev))}`, () => { fp.ev = r.f2.ev; });
  };
}
async function ejectDelete(fp, cfg, id, commit, banned = new Set()) {
  const ev = fp.ev.find((x) => x.id === id); const who = outOf(fp, ev);
  const fill = fp.ev.find((x) => x.kind === 'fill' && x.seat === ev.seat && x.at >= ev.at);
  { const f2 = clone(fp); f2.ev = f2.ev.filter((x) => x.id !== ev.id); const fl = fill && f2.ev.find((x) => x.id === fill.id); if (fl) fl.kind = 'sub';
    const ne = newErrs(fp, f2, cfg, banned); if (ne.length) return toast(`退場を削除できません：${ne[0]}`); } // 記2
  if (!(await confirmBox({ title: '退場を削除しますか？', body: `<p>${esc(plain(cfg, who))} は${fill ? `補充の時刻（残り${rem(fp, fill.at)}）まで` : '最後まで'}出場していたことになります。${fill ? `補充した選手はその時刻に交代で入ったことになります。` : ''}</p>`, ok: '削除する', danger: true }))) return;
  commit('退場', `${plain(cfg, who)} の退場（残り${rem(fp, ev.at)}）を削除`, () => {
    fp.ev = fp.ev.filter((x) => x.id !== ev.id);
    if (fill) fill.kind = 'sub';
  });
}

function ppModal(fp, id, commit) {
  const x = id ? fp.pp.find((y) => y.id === id) : null;
  let step = 'from'; const v = { team: x?.team || 'own', from: x ? x.from : 0, to: x ? x.to : fp.elapsed };
  const md = openModal(`<h2>${x ? '5×4の時間帯を直す' : '5×4の時間帯を追加'}</h2>
    <div class="row"><button class="btn ${v.team === 'own' ? 'pri' : ''}" data-tm="own">自チーム</button><button class="btn ${v.team === 'opp' ? 'pri' : ''}" data-tm="opp">相手チーム</button></div>
    <div class="row" style="margin-top:8px"><button class="btn pri" data-st="from">開始 <b id="ppF">${rem(fp, v.from)}</b></button><button class="btn" data-st="to">終了 <b id="ppT">${rem(fp, v.to)}</b></button></div>
    ${x ? '<button type="button" class="btn sm fxorig" data-pporig>↺ 元の時刻に戻す</button>' : ''}<div class="ppk">${keypadHTML({ steps: [-5, -1, 1, 5] })}</div>
    <div class="mfoot"><button class="btn" data-c>やめる</button><button class="btn pri" data-ok>反映</button></div>`);
  const kp = bindKeypad(md, { init: Math.round((lenOf(fp) - v.from) / 1000), min: Math.round((lenOf(fp) - fp.elapsed) / 1000), max: Math.round(lenOf(fp) / 1000), onChange: (r) => { if (r.ok) { v[step] = remToAt(fp, r.sec); md.querySelector(step === 'from' ? '#ppF' : '#ppT').textContent = rem(fp, v[step]); } } });
  md.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tm]'); if (t) { v.team = t.dataset.tm; md.querySelectorAll('[data-tm]').forEach((b) => b.classList.toggle('pri', b === t)); }
    if (e.target.closest('[data-pporig]')) kp.set(Math.round((lenOf(fp) - x[step]) / 1000));
    const s = e.target.closest('[data-st]'); if (s) { step = s.dataset.st; md.querySelectorAll('[data-st]').forEach((b) => b.classList.toggle('pri', b === s)); kp.set(Math.round((lenOf(fp) - v[step]) / 1000)); }
  });
  md.querySelector('[data-c]').onclick = closeModal;
  md.querySelector('[data-ok]').onclick = () => {
    if (!(v.to > v.from)) return toast('終了が開始より後になるようにしてください');
    closeModal();
    commit('パワープレー', `${x ? '5×4を直す' : '5×4を追加'}：${v.team === 'own' ? '自チーム' : '相手チーム'} 残り${rem(fp, v.from)}〜${rem(fp, v.to)}`, () => {
      if (x) Object.assign(x, v); else fp.pp = [...(fp.pp || []), { id: newEvId(), ...v }];
    });
  };
}

// ---------- Sportscodeから直す（2026-11-11。画面は「Sportscodeから取り込み」のページ。ここは記録の部分） ----------
// 今の記録（修正が有効なピリオドは修正、ほかは MATCH PLAY）
export function scBaseline(m) {
  const opsC = watchOps(m.id); const cfg = cfgOf(m);
  const st = replay(opsC.list, cfg); const sig = periodSig(opsC.list); st.sig = sig;
  return { d: baseline(m, st, sig), st, sig, cfg };
}
// rows：[{ key, instances, ko, to, file }] → { ピリオド: 作り直した結果（scFixPeriod）＋ errs（矛盾）, cur（今の記録）}
export function scPlanFor(m, base, rows) {
  const byNo = Object.fromEntries(Object.entries(m.members || {}).filter(([, v]) => v.no != null && v.no !== '').map(([pid, v]) => [String(v.no), pid]));
  const isGK = (pid) => base.cfg.members?.[pid]?.pos === 'GK';
  const plans = {};
  for (const r of rows) {
    const cur = base.d.periods[r.key]; if (!cur) continue;
    const P = scFixPeriod({ instances: r.instances, per: { key: r.key, ko: r.ko, to: r.to }, byNo, isGK, cur, len: lenOf(cur), file: r.file });
    plans[r.key] = { ...P, file: r.file, cur, errs: P.ok ? checkFix(P.fp, base.cfg, '', bannedBefore(base.d, r.key)) : [] };
  }
  return plans;
}
// 選んだピリオドを作り直した記録で置き換える（1つの直しとして履歴に残す。「1つ戻す」で戻せる）
export function scApplyPlans(m, base, ks, plans) {
  if (!ks.length) return;
  ctx = { origin: baseline({ ...m, fix: null }, base.st, base.sig), st: base.st };
  const d = base.d; const before = clone({ periods: d.periods, info: d.info });
  for (const x of ks) { const cur = d.periods[x]; d.periods[x] = plans[x].mp ? { ...clone(ctx.origin.periods[x]), basis: cur.basis, len: cur.len } : { ...plans[x].fp, basis: cur.basis, len: cur.len }; }
  const t = Date.now();
  const fk = ks.filter((x) => !plans[x].mp), mk = ks.filter((x) => plans[x].mp);
  const text = [fk.length ? `${fk.map(periodLabel).join('・')} の出場・交代を Sportscode（${[...new Set(fk.map((x) => plans[x].file))].join('、')}）から作り直した` : '', mk.length ? `${mk.map(periodLabel).join('・')} の出場・交代を MATCH PLAY の記録に戻した` : ''].filter(Boolean).join('／');
  addFixLog(m.id, { kind: 'step', seq: t * 100, saveT: t, devName: devName(), type: 'Sportscode', text, before });
  writeState(m, d);
}
// 作り直したときの試合の記録（取り込む前に、イベントの時刻・件数を新しい記録で見せるため）
export function scPreviewFix(m, base, ks, plans) {
  const periods = { ...(m.fix?.periods || {}) };
  for (const x of ks) { if (plans[x].mp) delete periods[x]; else periods[x] = { ...plans[x].fp, basis: base.d.periods[x].basis }; }
  return { ...(m.fix || {}), periods };
}
export function scOrigin(m, base) { return baseline({ ...m, fix: null }, base.st, base.sig); }
export { totalsOf, plain as scPlain, nm as scNm };

// XML で出場を直したピリオドに、XML の時計で取り込んでいないイベント（試合中にアプリで入れたものなど）が残っていたら知らせる（2026-11-11）
export function strayCount(m) {
  const per = Object.entries(m.fix?.periods || {}).filter(([, fp]) => fp.sc).map(([k]) => k); if (!per.length) return [];
  const list = watchEvents(m.id).list.filter((e) => !e.deleted && per.includes(e.period) && !e.scRuler);
  return per.map((k) => ({ k, n: list.filter((e) => e.period === k).length })).filter((x) => x.n);
}
function strayNote(m) {
  const s = strayCount(m); if (!s.length) return '';
  return `<div class="fxwarn">⚠ XML で出場を直した${s.map((x) => `${periodLabel(x.k)}に、XML の時計で入れていないイベントが ${x.n}件`).join('、')}あります（試合中にアプリで入れたもの・前に取り込んだものなど）。出場と物差しが違うので、誰が出ていたときかがずれることがあります。同じ XML でイベントを取り込み直すとそろいます。</div>`;
}
