// 示範頁測試：不連外、不需要安裝套件。執行：node --test tests/demo.test.mjs（Node 22 不能只給資料夾 tests/）
// 用最小的假 DOM 把 index.html 裡的 <script> 跑起來，檢查假資料與畫面邏輯。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function load() {
  const els = {};
  const el = id => (els[id] ??= {
    id, innerHTML: '', textContent: '', disabled: false, onclick: null, open: false,
    showModal() { this.open = true; }, close() { this.open = false; },
    classList: Object.assign(new Set(), { remove(c) { this.delete(c); } }), // 舊版用 classList 開關截圖視窗，也一起認
    addEventListener() {}, getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0 }; },
    // 頁籤是用 innerHTML 重畫的按鈕；pick() 會把焦點放回被選的那顆，這裡照按鈕數量給假的子元素並記下誰拿到焦點
    get children() { return [...this.innerHTML.matchAll(/<button/g)].map((_, i) => ({ focus: () => { els.focused = `${id}:${i}`; } })); },
  });
  class HTMLDialogElement {}
  HTMLDialogElement.prototype.closedBy = 'any'; // 假裝瀏覽器支援 closedby，略過 Safari 補丁
  const ctx = vm.createContext({ document: { getElementById: el }, HTMLDialogElement });
  vm.runInContext(script, ctx);
  const run = code => vm.runInContext(code, ctx);
  return { els, run, S: run('S') };
}

const isOpen = m => m.open || m.classList.has('on');
const num = s => Number(String(s).replace(/,/g, ''));
const fmt = n => n.toLocaleString('en-US');

// 把新表每一列拆出：金額、末五碼、看截圖按鈕的編號
function freshRows(els) {
  return [...els.rows.innerHTML.matchAll(/<tr class="fresh">([\s\S]*?)<\/tr>/g)].map(m => {
    const tds = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(t => t[1]);
    const btn = m[1].match(/openShot\((\d+)\)/);
    return { m: tds[2], l5: tds[3], shotIdx: btn ? Number(btn[1]) : null };
  });
}

test('① 錢：每個例子的金額、末五碼、入帳日在聊天、新表、截圖、單上前後一致', () => {
  const { S } = load();
  for (const s of S) {
    for (const st of s.steps) {
      const rows = [st.row, ...(st.rows || [])].filter(Boolean);
      for (const r of rows) {
        const shot = r.shotData || s.shot;
        if (r.shot) {
          assert.ok(shot, `${s.tab}：有截圖的列卻沒有截圖資料`);
          assert.equal(shot.amt, r.m, `${s.tab}：新表金額 ${r.m} ≠ 截圖金額 ${shot.amt}`);
          assert.ok(shot.acct.endsWith(r.l5), `${s.tab}：截圖帳號 ${shot.acct} 末五碼 ≠ ${r.l5}`);
          assert.equal(shot.date.slice(5), r.d.padStart(5, '0'), `${s.tab}：截圖日期 ${shot.date} ≠ 入帳日 ${r.d}`);
        } else {
          assert.equal(r.d, '', `${s.tab}：沒截圖（查無入帳）卻有入帳日`);
        }
        assert.match(r.m, /^\d{1,3}(,\d{3})*$/, `${s.tab}：金額格式 ${r.m}`);
        assert.match(r.l5, /^\d{5}$/, `${s.tab}：末五碼格式 ${r.l5}`);
      }
      // 同仁在群組打的「查帳 金額 末五碼」要跟記下來那列一樣
      for (const [, text] of st.chat || []) {
        const q = String(text).match(/查帳 (\d+) (\d{5})/);
        if (q && st.row) {
          assert.equal(num(st.row.m), Number(q[1]), `${s.tab}：查的金額 ≠ 記的金額`);
          assert.equal(st.row.l5, q[2], `${s.tab}：查的末五碼 ≠ 記的末五碼`);
        }
        const bot = String(text).match(/^✅【.+】(\d{4}\/\d{2}\/\d{2}) 入帳 \$([\d,]+)/);
        if (bot && st.row) {
          assert.equal(bot[2], st.row.m, `${s.tab}：機器人回的金額 ≠ 新表`);
          assert.equal(bot[1], s.shot.date, `${s.tab}：機器人回的日期 ≠ 截圖日期`);
        }
      }
    }
    // 自動貼上的單：金額、末五碼要跟那筆錢一樣，實際入帳日 = 銀行交易日（不是貼上那天）
    for (const d of s.docsAfter || []) {
      const f = Object.fromEntries(d.f.map(([k, v]) => [k, v]));
      const shot = d.shotData || s.shot;
      const amt = f['定金金額'] ?? f['金額'];
      assert.equal(amt, shot.amt, `${s.tab}：${d.kind} 金額 ≠ 入帳金額`);
      assert.ok(shot.acct.endsWith(f['匯款後五碼']), `${s.tab}：${d.kind} 末五碼不對`);
      assert.equal(f['實際入帳日'], shot.date, `${s.tab}：${d.kind} 實際入帳日 ≠ 銀行交易日`);
    }
  }
});

test('① 錢：疑似／待認領的說明數字自己加得起來', () => {
  const { S } = load();
  // ⑤ 合併匯款：定金＋服務費＝匯進來的總額
  const s5 = S.find(s => s.key === 's5');
  const parts = [...s5.docsBefore].map(d => num(d.f.find(([k]) => k === '定金金額' || k === '金額')[1]));
  assert.equal(parts.reduce((a, b) => a + b, 0), num(s5.steps[1].row.m));
  const noteAmts = [...s5.steps[1].row.n.matchAll(/（([\d,]+)）/g)].map(m => num(m[1]));
  assert.deepEqual(noteAmts.sort(), parts.sort());
  // ③ 對到兩張：兩張金額、末五碼都等於那筆錢
  const s3 = S.find(s => s.key === 's3');
  for (const d of s3.docsBefore) {
    const f = Object.fromEntries(d.f);
    assert.equal(f['金額'], s3.steps[1].row.m);
    assert.equal(f['匯款後五碼'], s3.steps[1].row.l5);
  }
  // ⑦ 早上整批抄：「待認領 2 筆，共 21,600 元」要跟表上待認領那幾列一致；5 筆 = 白天 2 + 抄進 3
  const s7 = S.find(s => s.key === 's7');
  const waits = s7.steps[0].rows.filter(r => r.r === 'wait');
  const report = s7.steps[1].chat.map(c => c[1]).join('');
  const m = report.match(/(\d+) 筆，共 ([\d,]+) 元/);
  assert.equal(Number(m[1]), waits.length);
  assert.equal(m[2], fmt(waits.reduce((a, r) => a + num(r.m), 0)));
  assert.equal(s7.baseRows.length + s7.steps[0].rows.length, 5);
  assert.match(s7.desc, /進來 5 筆錢/);
  // ⑥ 機器人列出的「今天有哪些入帳」= ①② 當天真的進來的那兩筆
  const s6 = S.find(s => s.key === 's6');
  const listed = [...s6.steps[1].chat[0][1].matchAll(/([\d,]+)\((.+?)\)/g)].map(m => [m[1], m[2]]);
  const s1 = S.find(s => s.key === 's1'), s2 = S.find(s => s.key === 's2');
  assert.deepEqual(listed, [[s1.shot.amt, s1.shot.note], [s2.shot.amt, s2.shot.note]]);
  assert.ok(!listed.some(([a]) => a === s6.steps[1].row.m), '查無入帳的金額不該出現在當天入帳清單');
});

test('② 截圖：每一步、每一列的「看截圖」都打開那一列自己的截圖（含 ⑦ 篩選後）', () => {
  const { S, els, run } = load();
  S.forEach((s, i) => {
    run(`pick(${i})`);
    for (let k = 1; k <= s.steps.length; k++) {
      run('$("btnNext").onclick()');
      for (const r of freshRows(els)) {
        if (r.shotIdx === null) continue;
        run(`openShot(${r.shotIdx})`);
        const body = els.modalBody.innerHTML;
        assert.ok(isOpen(els.modal), `${s.tab} 第 ${k} 步：截圖視窗沒打開`);
        assert.ok(body.includes(`<td>${r.m}</td>`), `${s.tab} 第 ${k} 步：${r.m} 那列打開的截圖金額不對`);
        assert.ok(body.includes(`****${r.l5}`), `${s.tab} 第 ${k} 步：${r.l5} 那列打開的截圖帳號不對`);
        run('closeShot()');
        assert.equal(isOpen(els.modal), false);
      }
    }
    // 走到最後「下一步」要停住，不會跑出範圍
    run('$("btnNext").onclick()');
    assert.equal(run('step'), s.steps.length);
    assert.equal(els.btnNext.disabled, true);
  });
  // 換例子後焦點要回到被選的那顆頁籤（Q154 鍵盤操作修正）
  run('pick(2)');
  assert.equal(els.focused, 'tabs:2');
  // ⑦ 篩選後只剩待認領，且單上的截圖仍是 #R-1197 那筆 5,000（Q043 修過的錯）
  run(`pick(${S.findIndex(s => s.key === 's7')})`);
  run('$("btnNext").onclick(); $("btnNext").onclick()');
  const rows = freshRows(els);
  assert.deepEqual(rows.map(r => r.m), ['3,600', '18,000']);
  const docShot = els.docs.innerHTML.match(/openShot\((\d+)\)/);
  assert.ok(docShot, '⑦ 單上應該有截圖可點');
  run(`openShot(${docShot[1]})`);
  assert.ok(els.modalBody.innerHTML.includes('<td>5,000</td>'));
  assert.ok(els.modalBody.innerHTML.includes('蔡欣怡'));
});

test('③ 外部文字：LINE 暱稱、註記等外來文字會被跳脫，不會變成 HTML', () => {
  const { run, els } = load();
  assert.equal(run(`esc('<img src=x onerror=alert(1)>&')`), '&lt;img src=x onerror=alert(1)&gt;&amp;');
  // 截圖註記（銀行轉帳附言，外部輸入）
  run(`openShot(99)`); // 超出範圍的編號退回目前例子的截圖，不會壞
  assert.ok(els.modalBody.innerHTML.includes('陳志豪'));
  run(`S[0].shot = {...S[0].shot, note:'<b>x</b>'}; shots = []; openShot(0)`);
  assert.ok(els.modalBody.innerHTML.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(!els.modalBody.innerHTML.includes('<b>x</b>'));
  // 群組裡的人名、訊息、新表上的對帳人與備註
  run(`S[0].steps[0].chat = [['<i>壞</i>','<script>x</script>']];
       S[0].steps[1].row = {...S[0].steps[1].row, who:'<u>人</u>', n:'<s>備註</s>', c:'<em>案</em>'};
       pick(0); $('btnNext').onclick(); $('btnNext').onclick();`);
  for (const bad of ['<i>壞</i>', '<script>x</script>', '<u>人</u>', '<s>備註</s>', '<em>案</em>']) {
    assert.ok(!(els.chat.innerHTML + els.rows.innerHTML).includes(bad), `沒跳脫：${bad}`);
  }
});

test('③ 外部文字：銀行來的金額、帳號、日期與單號、單上欄位也會被跳脫', () => {
  const { run, els } = load();
  // 截圖上的交易日、金額、轉出帳號都是銀行來的資料
  run(`shots = [{date:'<b>d</b>', amt:'<b>a</b>', acct:'<b>c</b>', note:''}]; openShot(0)`);
  assert.ok(!/<b>[dac]<\/b>/.test(els.modalBody.innerHTML), '截圖欄位沒跳脫');
  // 新表的查帳時間、金額、末五碼、入帳日、對應的單
  run(`S[0].steps[1].row = {...S[0].steps[1].row, t:'<i>t</i>', m:'<i>m</i>', l5:'<i>l</i>', d:'<i>d</i>', doc:'<i>doc</i>'};
       S[0].docsAfter[0] = {...S[0].docsAfter[0], kind:'<i>kind</i>', stamp:'<i>st</i>', f:[['<i>欄</i>','x']]};
       pick(0); $('btnNext').onclick(); $('btnNext').onclick();`);
  for (const bad of ['<i>t</i>', '<i>m</i>', '<i>l</i>', '<i>d</i>', '<i>doc</i>']) {
    assert.ok(!els.rows.innerHTML.includes(bad), `新表沒跳脫：${bad}`);
  }
  for (const bad of ['<i>kind</i>', '<i>st</i>', '<i>欄</i>']) {
    assert.ok(!els.docs.innerHTML.includes(bad), `單上沒跳脫：${bad}`);
  }
});

test('④ 頭像：LINE 暱稱以表情符號開頭時，頭像取完整的第一個字，不會切壞成亂碼', () => {
  const { run, els } = load();
  run(`S[0].steps[0].chat = [['🏠阿凱','查帳 15000 48213']]; pick(0); $('btnNext').onclick();`);
  const av = els.chat.innerHTML.match(/<div class="av"[^>]*>([^<]*)<\/div>/)[1];
  assert.equal(av, '🏠');
});
