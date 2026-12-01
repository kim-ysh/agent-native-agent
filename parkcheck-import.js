'use strict';
// parkcheck-import.js — 주차장 현황 파일(CSV·XLSX)을 읽어 주차장 목록으로.
// 공공데이터 파일은 CSV가 EUC-KR인 경우가 많고, 엑셀(XLSX)로 오기도 한다 — 둘 다 의존성 없이 읽는다.
// 머리글 이름으로 열을 짐작하고(guessMap), 사람이 화면에서 고칠 수 있다(map을 넘기면 그대로 쓴다).
const zlib = require('node:zlib');

// ---- CSV ----
function decodeText(buf) {
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) buf = buf.subarray(3);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('euc-kr').decode(buf); }
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const sep = (text.split('\n')[0].match(/\t/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}

// ---- XLSX (zip 안의 xml) — 첫 시트만 ----
function unzip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('엑셀 파일을 열 수 없습니다(zip 아님)');
  const n = buf.readUInt16LE(e + 10); let o = buf.readUInt32LE(e + 16); const files = {};
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(o) !== 0x02014b50) break;
    const method = buf.readUInt16LE(o + 10), size = buf.readUInt32LE(o + 20), nl = buf.readUInt16LE(o + 28), xl = buf.readUInt16LE(o + 30), cl = buf.readUInt16LE(o + 32), lo = buf.readUInt32LE(o + 42);
    const name = buf.toString('utf8', o + 46, o + 46 + nl);
    files[name] = () => { const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28), raw = buf.subarray(start, start + size); return method === 8 ? zlib.inflateRawSync(raw) : raw; };
    o += 46 + nl + xl + cl;
  }
  return files;
}
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
function parseXlsx(buf) {
  const f = unzip(buf), txt = (k) => (f[k] ? f[k]().toString('utf8') : '');
  const shared = [...txt('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const sheet = Object.keys(f).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))[0];
  if (!sheet) throw new Error('엑셀에 시트가 없습니다');
  const colIdx = (r) => { let n = 0; for (const ch of r.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  const rows = [];
  for (const rm of txt(sheet).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attr = cm[1], body = cm[2] || '', r = (attr.match(/r="([A-Z]+\d+)"/) || [])[1], t = (attr.match(/t="(\w+)"/) || [])[1];
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let val = t === 's' ? shared[+v] : t === 'inlineStr' ? unxml([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('')) : v != null ? unxml(v) : '';
      row[r ? colIdx(r) : row.length] = val == null ? '' : String(val);
    }
    rows.push(Array.from(row, (x) => (x == null ? '' : x)));
  }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}

// ---- 열 짐작 ----
const FIELDS = {
  name: { label: '주차장명', re: /주차장\s*명|시설\s*명|^명칭$|^이름$|name/i },
  address: { label: '주소(도로명)', re: /도로명|소재지|주소|address/i },
  address2: { label: '주소(지번)', re: /지번|^주소$/i },
  rowNo: { label: '순번', re: /^(순번|번호|연번|no\.?|id)$/i },
  lat: { label: '위도', re: /위도|lat/i },
  lng: { label: '경도', re: /경도|lng|lon/i },
  maxWidthMm: { label: '차폭 상한', re: /(차|전)?폭|너비|width/i },
  maxHeightMm: { label: '차고 상한', re: /(차|전)?고$|높이|차고|전고|height/i },
  maxLengthMm: { label: '전장 상한', re: /길이|전장|length/i },
  maxWeightKg: { label: '중량 상한', re: /중량|무게|weight/i },
  kind: { label: '형식', re: /형식|종류|구분|장치|type/i },
  slots: { label: '주차면수', re: /면수|대수|구획|capacity/i },
};
function guessMap(headers) {
  const map = {}, used = new Set();
  // 구체적인 것부터: 위도·경도·제원이 '주소' 같은 넓은 이름에 먹히지 않게
  for (const k of ['lat', 'lng', 'maxWidthMm', 'maxHeightMm', 'maxLengthMm', 'maxWeightKg', 'slots', 'rowNo', 'name', 'address', 'address2', 'kind']) {
    let i = headers.findIndex((h, j) => !used.has(j) && FIELDS[k].re.test(String(h).trim()));
    if (k === 'address' && i >= 0) { const road = headers.findIndex((h, j) => !used.has(j) && /도로명/.test(h)); if (road >= 0) i = road; }
    if (i >= 0) { map[k] = i; used.add(i); }
  }
  return map;
}
function headerRow(rows) {   // 앞 10줄 중 아는 머리글이 가장 많은 줄
  let best = 0, bi = 0;
  rows.slice(0, 10).forEach((r, i) => { const n = Object.keys(guessMap(r)).length; if (n > best) { best = n; bi = i; } });
  return bi;
}
const numOf = (v) => { const m = String(v == null ? '' : v).replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
// 단위 맞추기: 길이가 10보다 작으면 m로 보고 mm로, 100~1000 사이면 cm로 보고 mm로. 무게가 100보다 작으면 톤으로 보고 kg로
const mm = (v) => { const n = numOf(v); return n == null || n <= 0 ? null : n < 10 ? Math.round(n * 1000) : n < 1000 ? Math.round(n * 10) : Math.round(n); };
const kg = (v) => { const n = numOf(v); return n == null || n <= 0 ? null : n < 100 ? Math.round(n * 1000) : Math.round(n); };

function readTable(buf, name) {
  const rows = /\.xlsx$/i.test(name) || (buf[0] === 0x50 && buf[1] === 0x4B) ? parseXlsx(buf) : parseCsv(decodeText(buf));
  if (!rows.length) throw new Error('파일에 내용이 없습니다');
  const h = headerRow(rows);
  return { headers: rows[h].map((x) => String(x).trim()), rows: rows.slice(h + 1) };
}
function toParkings(t, map) {
  const get = (r, k) => (map[k] == null || map[k] < 0 ? '' : String(r[map[k]] == null ? '' : r[map[k]]).trim());
  // 한 건물에 장치가 여럿이면 주소가 같다 — 줄마다 따로(파일의 순번, 없으면 줄 번호)로 둔다. 이름 열이 없으면 주소를 이름으로
  return t.rows.map((r, i) => ({
    row: i, rowNo: get(r, 'rowNo') || String(i + 1),
    name: get(r, 'name') || get(r, 'address') || get(r, 'address2'), address: get(r, 'address') || get(r, 'address2'), address2: get(r, 'address2') !== get(r, 'address') ? get(r, 'address2') : '',
    kind: get(r, 'kind'), slots: numOf(get(r, 'slots')),
    lat: numOf(get(r, 'lat')), lng: numOf(get(r, 'lng')),
    maxWidthMm: mm(get(r, 'maxWidthMm')), maxHeightMm: mm(get(r, 'maxHeightMm')), maxLengthMm: mm(get(r, 'maxLengthMm')), maxWeightKg: kg(get(r, 'maxWeightKg')),
  })).filter((p) => p.name);
}

// ---- XLSX 쓰기(첫 시트 하나, 글자는 인라인) ----
function writeXlsx(rows, sheetName = 'Sheet1') {
  const esc = (v) => String(v).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const col = (i) => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  const cell = (v, ref) => (typeof v === 'number' && Number.isFinite(v) ? `<c r="${ref}"><v>${v}</v></c>` : v == null || v === '' ? '' : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`);
  const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => cell(v, col(x) + (y + 1))).join('')}</row>`).join('') + '</sheetData></worksheet>';
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheet,
  };
  const local = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8'), data = zlib.deflateRawSync(raw), nm = Buffer.from(name, 'utf8'), crc = zlib.crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc >>> 0, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc >>> 0, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    local.push(h, nm, data); central.push(c, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 8); e.writeUInt16LE(central.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, e]);
}

module.exports = { writeXlsx, readTable, guessMap, toParkings, FIELDS, parseCsv, parseXlsx, decodeText };
