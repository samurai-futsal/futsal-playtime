// 選手の「まとめて登録」（2026-12-05）：JFA などのメンバー表をコピーして貼り付けると、選手の名前・GK/FP・ふりがなを読み取る。
// ・表の形はページごとに違う（タブ区切り、空白区切り、「|」区切り。読みは全角カナ・半角カナ・ローマ字・なし）ので、
//   行ごとに「ポジション → 名前 → 読み」の順に拾い、所属・生年月日などは無視する
// ・読み取った結果は登録の前に画面で直せる。ここはなるべく正しく拾うことだけをする
// ・今の選手と同じ名前かは、空白・「・」・異体字（髙・﨑など）を無視して比べる

const KANJI = /[㐀-鿿豈-﫿々〆]/;
const HIRA = /^[ぁ-ゟー]+$/;
const KATA = /^[ァ-ヺー・=＝]+$/;
const ROMA = /^[A-Za-z][A-Za-z'\-]*$/;
const POS = /^(GK|FP|FIXO|ALA|PIVO|ピヴォ|フィクソ|アラ|ゴレイロ)(\/(GK|FP|FIXO|ALA|PIVO))*$/i;
const HEAD_GK = /^(GK|ゴールキーパー|ゴレイロ)$/i;
const HEAD_FP = /^(FP|フィールドプレーヤー|フィールドプレイヤー|FIXO|ALA|PIVO)$/i;
const HEADER = /ポジション|氏名|選手名|所属|生年月日|身長|^Pos|^Name/i;
const STAFF = /監督|コーチ|スタッフ|ドクター|トレーナー|総務|主務|団長|分析|通訳|キットマネージャー|メディカル/;

export const kata2hira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

// 名前を比べるための形
const VAR = { '髙': '高', '﨑': '崎', '嵜': '崎', '德': '徳', '濵': '浜', '濱': '浜', '邊': '辺', '邉': '辺', '齋': '斎', '齊': '斉', '櫻': '桜', '澤': '沢', '廣': '広', '惠': '恵', '眞': '真' };
export const nameKey = (s) => String(s || '').normalize('NFKC').replace(/[\s・=＝.．]/g, '').replace(/./g, (c) => VAR[c] || c);
export const playerKey = (p) => nameKey(`${p.last || ''}${p.first || ''}`);

// ローマ字（ヘボン式）→ ひらがな。長い音（ゆう・おう）は書いていないことが多いので、出したものは「確かめて」と出す
const R = {
  kya: 'きゃ', kyu: 'きゅ', kyo: 'きょ', sha: 'しゃ', shu: 'しゅ', sho: 'しょ', chi: 'ち', cha: 'ちゃ', chu: 'ちゅ', cho: 'ちょ', tsu: 'つ', shi: 'し',
  nya: 'にゃ', nyu: 'にゅ', nyo: 'にょ', hya: 'ひゃ', hyu: 'ひゅ', hyo: 'ひょ', mya: 'みゃ', myu: 'みゅ', myo: 'みょ', rya: 'りゃ', ryu: 'りゅ', ryo: 'りょ',
  gya: 'ぎゃ', gyu: 'ぎゅ', gyo: 'ぎょ', bya: 'びゃ', byu: 'びゅ', byo: 'びょ', pya: 'ぴゃ', pyu: 'ぴゅ', pyo: 'ぴょ', ja: 'じゃ', ju: 'じゅ', jo: 'じょ', ji: 'じ',
  ka: 'か', ki: 'き', ku: 'く', ke: 'け', ko: 'こ', sa: 'さ', su: 'す', se: 'せ', so: 'そ', ta: 'た', te: 'て', to: 'と',
  na: 'な', ni: 'に', nu: 'ぬ', ne: 'ね', no: 'の', ha: 'は', hi: 'ひ', fu: 'ふ', he: 'へ', ho: 'ほ', ma: 'ま', mi: 'み', mu: 'む', me: 'め', mo: 'も',
  ya: 'や', yu: 'ゆ', yo: 'よ', ra: 'ら', ri: 'り', ru: 'る', re: 'れ', ro: 'ろ', wa: 'わ', wo: 'を', ga: 'が', gi: 'ぎ', gu: 'ぐ', ge: 'げ', go: 'ご',
  za: 'ざ', zu: 'ず', ze: 'ぜ', zo: 'ぞ', da: 'だ', de: 'で', do: 'ど', ba: 'ば', bi: 'び', bu: 'ぶ', be: 'べ', bo: 'ぼ', pa: 'ぱ', pi: 'ぴ', pu: 'ぷ', pe: 'ぺ', po: 'ぽ',
  a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お',
};
export function roma2hira(w) {
  let s = String(w).toLowerCase().replace(/[^a-z]/g, ''), o = '';
  while (s) {
    if (s[0] === 'n' && (s.length === 1 || !/[aiueoy]/.test(s[1]))) { o += 'ん'; s = s.slice(s[1] === "'" ? 2 : 1); continue; }
    if (s[0] === 'm' && /[bmp]/.test(s[1] || '')) { o += 'ん'; s = s.slice(1); continue; } // 旧ヘボン（Homma・Namba）
    if (s.length > 1 && s[0] === s[1] && !/[aiueon]/.test(s[0])) { o += 'っ'; s = s.slice(1); continue; }
    if (s[0] === 't' && s[1] === 'c' && s[2] === 'h') { o += 'っ'; s = s.slice(1); continue; } // matcha
    let hit = false;
    for (const n of [3, 2, 1]) { const k = s.slice(0, n); if (R[k]) { o += R[k]; s = s.slice(n); hit = true; break; } }
    if (!hit) return null; // 日本語のローマ字ではない（外国の名前など）
  }
  return o;
}

const kind = (t) => (KANJI.test(t) || HIRA.test(t) ? 'jp' : KATA.test(t) ? 'kata' : ROMA.test(t) ? 'roma' : 'other');

// 1行から選手を読む。pos は見出しから続くポジション
function parseLine(line, curPos) {
  const toks = line.normalize('NFKC').replace(/[|｜,，、]/g, ' ').split(/[\s　]+/).filter(Boolean);
  if (!toks.length) return null;
  let i = 0, pos = curPos;
  while (i < toks.length && /^\d{1,2}$/.test(toks[i])) i++; // 背番号・行の番号
  if (i < toks.length && POS.test(toks[i])) { pos = /^(GK|ゴレイロ)$/i.test(toks[i]) ? 'GK' : 'FP'; i++; }
  while (i < toks.length && /^\d{1,2}$/.test(toks[i])) i++;
  if (!pos) return null; // ポジションがわからない行（見出しより前の文など）は読まない
  const t0 = toks[i]; if (!t0) return null;
  const k0 = kind(t0);
  let last = '', first = '', reading = [], fromRoma = false, j = i + 1;
  if (k0 === 'kata' && /[・=＝]/.test(t0)) { // 外国の名前「オリベイラ・アルトゥール」
    const [a, ...b] = t0.split(/[・=＝]/); last = a; first = b.join('・');
    reading = [kata2hira(a), kata2hira(b.join(''))];
  } else if (k0 === 'jp' || k0 === 'kata') {
    last = t0;
    const t1 = toks[j];
    if (t1 && kind(t1) === 'jp') { first = t1; j++; }
    // 続くカタカナ：名前がまだなら1つめは名、残り2つまでが読み
    const kat = []; while (j < toks.length && kind(toks[j]) === 'kata' && kat.length < 3) kat.push(toks[j++]);
    if (!first && kat.length && (kat.length !== 2 || k0 === 'kata')) first = kat.shift();
    if (kat.length) reading = kat.map(kata2hira);
    else if (k0 === 'kata') reading = [kata2hira(last), first && KATA.test(first) ? kata2hira(first) : ''].filter(Boolean);
    if (!reading.length) { // ローマ字の読み（SHIMIZU Kazuya）
      let r = j; while (r < toks.length && kind(toks[r]) !== 'roma') r++;
      if (r < toks.length && r - j <= 2) {
        const rs = []; while (r < toks.length && kind(toks[r]) === 'roma' && rs.length < 2) rs.push(toks[r++]);
        // 姓は大文字で書く（SHIMIZU Kazuya）。名が先の「Kazuya SHIMIZU」なら入れ替える
        const up = (w) => w.length > 1 && w === w.toUpperCase();
        if (rs.length === 2 && !up(rs[0]) && up(rs[1])) rs.reverse();
        const lr = roma2hira(rs[0] || '');
        // 名がカタカナ（ギレルメ）なら名の読みはそのまま。ローマ字にできない名（Guilherme）は読みを付けない
        const fr = first && KATA.test(first) ? kata2hira(first.replace(/[・=＝]/g, '')) : first ? roma2hira(rs[1] || '') : '';
        if (lr && (fr || !first)) { reading = [lr, fr].filter(Boolean); fromRoma = true; }
      }
    }
  } else return null;
  if (!last || HEADER.test(line) || STAFF.test(last + first)) return null;
  return { pos, last, first, kana: reading.join(''), fromRoma }; // ふりがなは今の選手と同じく空白なし
}

// text：貼り付けた文字。players：今の選手（status・deleted を見る）
export function parseRoster(text, players = []) {
  const rows = [], seen = new Set();
  let curPos = null, staff = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const n = line.normalize('NFKC').replace(/[\s:：]/g, '');
    if (/^(スタッフ|STAFF)/i.test(n)) { staff = true; curPos = null; continue; }
    if (HEAD_GK.test(n)) { curPos = 'GK'; staff = false; continue; }
    if (HEAD_FP.test(n) || /^(選手|PLAYERS?)$/i.test(n)) { curPos = HEAD_FP.test(n) ? 'FP' : curPos; staff = false; continue; }
    if (staff && !POS.test(line.normalize('NFKC').split(/\s+/)[0] || '')) continue;
    const r = parseLine(line, curPos); if (!r) continue;
    const key = nameKey(r.last + r.first); if (seen.has(key)) continue; seen.add(key);
    rows.push(r);
  }
  const live = players.filter((p) => !p.deleted);
  for (const r of rows) {
    const key = nameKey(r.last + r.first);
    const hit = live.find((p) => playerKey(p) === key);
    r.state = !hit ? 'new' : hit.status === 'former' ? 'former' : 'exists';
    r.pid = hit?.id || null;
    if (hit && hit.pos !== r.pos) r.posDiff = hit.pos;
  }
  return rows;
}

// 画面に出す短い名前（2026-12-05）：ふだんは姓だけ。同じ姓の選手がいるときは、名の1文字目を添える（中村 健・中村 翔）。
// 名の1文字目も同じなら名をすべて添える。比べるのは消していない選手（過去所属も入れる。昔の試合の記録にも出るため）
export function shortNameMap(players = []) {
  const live = players.filter((p) => p && !p.deleted);
  const by = new Map();
  for (const p of live) { const k = nameKey(p.last); if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
  const out = new Map();
  for (const p of players) {
    if (!p) continue;
    const last = p.last || '', first = String(p.first || '').trim();
    const same = (by.get(nameKey(last)) || []).filter((q) => q.id !== p.id);
    if (!same.length || !first) { out.set(p.id, last); continue; }
    const c = [...first][0];
    const clash = same.some((q) => [...String(q.first || '').trim()][0] === c);
    out.set(p.id, `${last} ${clash ? first : c}`);
  }
  return out;
}
