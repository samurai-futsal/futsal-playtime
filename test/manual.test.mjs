// 手で記録したピリオド（記録の修正から作る。js/model.js の manualOps・manualPeriods）。Run: node test/manual.test.mjs
import { replay } from '../js/engine.js';
import { matchModel, playerTable, manualOps, manualPeriods, replayToFix, fixData } from '../js/model.js';
let pass = 0, fail = 0;
const ok = (c, msg) => { c ? pass++ : (fail++, console.log('FAIL', msg)); };
const members = Object.fromEntries(['g1', 'g2', 'a', 'b', 'c', 'd', 'e', 'f'].map((p, i) => [p, { no: String(i + 1), pos: p[0] === 'g' ? 'GK' : 'FP' }]));
const cfg = { times: { half: 20 }, members };
const seq = (ops) => ops.map((o, i) => ({ ...o, id: 'o' + i, n: i + 1, dev: 'd' }));
const L = 1200000;

// 1. 前半だけ手で記録：ピリオドが終わった状態、スタメン5人が20:00ずつ、時計はずっと動いていた
{
  const ops = seq(manualOps({ period: '1H', lineup: ['g1', 'a', 'b', 'c', 'd'], len: L, t0: 1e12 }));
  const st = replay(ops, cfg);
  ok(st.periods['1H'].status === 'done', '1H done');
  ok(st.periods['1H'].elapsed === L, '1H elapsed 20:00');
  ok(st.periods['2H'].status === 'none', '2H untouched');
  const T = playerTable(matchModel(st, Date.now(), null));
  for (const p of ['g1', 'a', 'b', 'c', 'd']) ok(T[p]?.total === L, `${p} 20:00`);
  ok(JSON.stringify(manualPeriods(ops, st)) === '["1H"]', 'manualPeriods 1H');
  const fp = replayToFix(st, '1H');
  ok(fp.lineup.join() === 'g1,a,b,c,d' && fp.ev.length === 0, 'fix base: lineup, no subs');
  // 記録の修正で交代を足した形（10:00 に a → e）
  const fx = { periods: { '1H': { ...fp, ev: [{ id: 'x', kind: 'sub', seat: 1, at: 600000, in: 'e' }], basis: undefined } } };
  const st2 = replay(ops, cfg); st2.sig = undefined;
  const d = fixData(fx.periods['1H'], '1H');
  const tot = (pid) => d.stints.filter((s) => s.pid === pid).reduce((x, s) => x + s.to - s.from, 0);
  ok(tot('a') === 600000 && tot('e') === 600000, 'sub added by fix splits a/e 10:00');
}
// 2. 前半はMATCH PLAY、後半は手で記録（延長なし → 試合終了）
{
  const t = 2e12;
  const mp = [{ type: 'kickoff', period: '1H', lineup: ['g1', 'a', 'b', 'c', 'd'], len: L, t }, { type: 'stop', period: '1H', t: t + 300000 }, { type: 'start', period: '1H', t: t + 360000 }, { type: 'periodEnd', period: '1H', t: t + L + 60000 }];
  const ops = seq([...mp, ...manualOps({ period: '2H', lineup: ['g2', 'b', 'c', 'e', 'f'], len: L, t0: t + 5e6, noExtra: true })]);
  const st = replay(ops, cfg);
  ok(st.periods['2H'].status === 'done' && st.periods['2H'].elapsed === L, '2H done');
  ok(st.matchOver === true, 'match over after 2H with no extra');
  ok(JSON.stringify(manualPeriods(ops, st)) === '["2H"]', 'only 2H manual');
}
// 3. 後半だけを先に手で記録してもよい（前半は記録なし）。後で前半も作れる
{
  const ops1 = manualOps({ period: '2H', lineup: ['g1', 'a', 'b', 'c', 'd'], len: L, t0: 3e12 });
  const ops2 = manualOps({ period: '1H', lineup: ['g2', 'b', 'c', 'e', 'f'], len: L, t0: 3e12 + 9e6 });
  const st = replay(seq([...ops1, ...ops2]), cfg);
  ok(st.periods['2H'].status === 'done' && st.periods['1H'].status === 'done', 'both periods done in any order');
  ok(manualPeriods(seq([...ops1, ...ops2]), st).length === 2, 'both manual');
}
// 4. 手で記録したピリオドをリセットしたら、印もなくなる
{
  const ops = seq([...manualOps({ period: '1H', lineup: ['g1', 'a', 'b', 'c', 'd'], len: L, t0: 4e12 }), { type: 'reset', scope: '1H', t: 4e12 + 2e6 }]);
  const st = replay(ops, cfg);
  ok(st.periods['1H'].status === 'none', 'reset clears 1H');
  ok(manualPeriods(ops, st).length === 0, 'no manual after reset');
}
// 5. 同じ選手が2人いるスタメンは作られない
{
  const st = replay(seq(manualOps({ period: '1H', lineup: ['g1', 'a', 'a', 'c', 'd'], len: L, t0: 5e12 })), cfg);
  ok(st.periods['1H'].status === 'none', 'duplicate lineup rejected');
}
console.log(`manual: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
