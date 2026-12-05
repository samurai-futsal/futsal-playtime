// 選手の「まとめて登録」：貼り付けたメンバー表の読み取り（js/bulkplayers.js）
import { parseRoster, roma2hira, nameKey, shortNameMap } from '../js/bulkplayers.js';
let pass = 0, fail = 0;
const eq = (name, a, b) => { const A = JSON.stringify(a), B = JSON.stringify(b); if (A === B) pass++; else { fail++; console.log('NG', name, '\n  got ', A, '\n  want', B); } };
const pick = (rows) => rows.map((r) => [r.pos, r.last, r.first, r.kana]);

// 1. Fリーグの形（タブ区切り、半角カナの読み）
eq('fleague', pick(parseRoster(`Position\tName\tReading\tClub
GK\t関口　優志\tｾｷｸﾞﾁ ﾕｳｼ\t名古屋オーシャンズ
GK\t坂　桂輔\tｻｶ ｹｲｽｹ\tエスポラーダ北海道
ALA\tクレパウジ・ヴィニシウス\t\tペスカドーラ町田
ALA/FIXO\t吉川　智貴\tﾖｼｶﾜ ﾄﾓｷ\t名古屋オーシャンズ
FIXO\tオリベイラ・アルトゥール\t\t名古屋オーシャンズ`)), [
  ['GK', '関口', '優志', 'せきぐちゆうし'], ['GK', '坂', '桂輔', 'さかけいすけ'], ['FP', 'クレパウジ', 'ヴィニシウス', 'くれぱうじゔぃにしうす'],
  ['FP', '吉川', '智貴', 'よしかわともき'], ['FP', 'オリベイラ', 'アルトゥール', 'おりべいらあるとぅーる']]);

// 2. JFA の形（見出しでGK・FP、ローマ字、生年月日・身長体重・所属）。スタッフは読まない
const jfa = `■スタッフ
監督 高橋 健介 TAKAHASHI Kensuke
GK
氏名 生年月日 身長/体重 所属
黒本 ギレルメ KUROMOTO Guilherme 1987.01.01 180cm/80kg 名古屋オーシャンズ
FP
清水 和也 SHIMIZU Kazuya 1996.01.01 177cm/72kg 名古屋オーシャンズ
金澤 空 KANAZAWA Sora 2002.01.01 170cm/65kg 名古屋オーシャンズ
髙橋 裕大 TAKAHASHI Yudai 1990.01.01 170cm/65kg 立川アスレティックFC`;
eq('jfa', pick(parseRoster(jfa)), [['GK', '黒本', 'ギレルメ', 'くろもとぎれるめ'], ['FP', '清水', '和也', 'しみずかずや'], ['FP', '金澤', '空', 'かなざわそら'], ['FP', '髙橋', '裕大', 'たかはしゆだい']]);
eq('jfa fromRoma', parseRoster(jfa).map((r) => r.fromRoma), [true, true, true, true]);

// 3. 全角カナの読み、名がカタカナの選手（読み3つ）
eq('kata reading', pick(parseRoster(`GK 黒本 ギレルメ クロモト ギレルメ 名古屋オーシャンズ\nFP 石田 健太郎 イシダ ケンタロウ 名古屋オーシャンズ`)),
  [['GK', '黒本', 'ギレルメ', 'くろもとぎれるめ'], ['FP', '石田', '健太郎', 'いしだけんたろう']]);

// 4. 今の選手と照らし合わせる（空白・異体字・過去所属）
const players = [
  { id: 'a', last: '清水', first: '和也', pos: 'FP', status: 'active' },
  { id: 'b', last: '高橋', first: '裕大', pos: 'FP', status: 'former' },
  { id: 'c', last: '黒本', first: 'ギレルメ', pos: 'FP', status: 'active' },
  { id: 'd', last: '金澤', first: '空', pos: 'FP', status: 'active', deleted: true },
];
eq('match', parseRoster(jfa, players).map((r) => [r.last, r.state, r.pid, r.posDiff || null]),
  [['黒本', 'exists', 'c', 'FP'], ['清水', 'exists', 'a', null], ['金澤', 'new', null, null], ['髙橋', 'former', 'b', null]]);

// 5. 同じ選手が2回出ても1人、空の文字・ポジションがない文は何も読まない
eq('dup', parseRoster('FP 清水 和也\nFP 清水　和也').length, 1);
eq('empty', parseRoster('').length, 0);
eq('no pos', parseRoster('フットサル日本代表候補 メンバー発表\n2026年12月2日').length, 0);
eq('numbered', pick(parseRoster('1 GK 関口 優志 名古屋オーシャンズ\n10 FP 清水 和也 名古屋オーシャンズ')), [['GK', '関口', '優志', ''], ['FP', '清水', '和也', '']]);

// 6. ローマ字
eq('roma', ['Shimizu', 'Kazuya', 'Tsutsumi', 'Yuta', 'Kanazawa', 'Hattori', 'Honda', 'Homma', 'Shinji', 'Namba'].map(roma2hira),
  ['しみず', 'かずや', 'つつみ', 'ゆた', 'かなざわ', 'はっとり', 'ほんだ', 'ほんま', 'しんじ', 'なんば']);
eq('roma foreign', roma2hira('Guilherme'), null);
eq('key', nameKey('髙橋　裕大'), nameKey('高橋裕大'));

// 7. 画面に出す短い名前：同じ姓は名の1文字目、1文字目も同じなら名をすべて。消した選手は数えない
{
  const sn = shortNameMap([
    { id: 'n1', last: '中村', first: '健太' }, { id: 'n2', last: '中村', first: '翔' }, { id: 's1', last: '清水', first: '和也' },
    { id: 'k1', last: '金澤', first: '空' }, { id: 'k2', last: '金沢', first: '空也' }, { id: 'd1', last: '清水', first: '誠', deleted: true },
    { id: 'm1', last: '森', first: '' }, { id: 'm2', last: '森', first: '大輔' },
  ]);
  eq('short', ['n1', 'n2', 's1', 'k1', 'k2', 'd1', 'm1', 'm2'].map((x) => sn.get(x)), ['中村 健', '中村 翔', '清水', '金澤 空', '金沢 空也', '清水 誠', '森', '森 大']);
}
console.log(`bulkplayers: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
