#!/usr/bin/env node
'use strict';
// parkcheck-osm.js — 주차장 현황 파일의 주소를 OpenStreetMap Nominatim으로 위도·경도로 바꾼다(키 없이).
//   node scripts/parkcheck-osm.js <현황 파일.xlsx|csv> [--limit N]
// - Nominatim 이용 정책: 1초에 1번까지, 앱을 밝히는 User-Agent, 출처 표시(© OpenStreetMap contributors, ODbL).
// - 같은 주소는 한 번만 묻는다. 결과는 .ana/geocode-osm.jsonl에 한 줄씩 쌓여, 멈췄다 다시 돌리면 이어서 한다.
// - 200개마다 서버(POST /api/parkcheck/coords)에 넣는다 — 찾는 대로 측정 화면에서 쓸 수 있다.
// - 정확도: 건물(그 건물) · 골목길(짧은 길, 대략 100~300m) · 큰길(긴 도로, 수백 m~1km 넘게) · 동네(동 단위)
const fs = require('node:fs'), path = require('node:path');
const ROOT = path.join(__dirname, '..');
const imp = require(path.join(ROOT, 'parkcheck-import.js'));
const file = process.argv[2], limit = Number((process.argv.indexOf('--limit') > 0 && process.argv[process.argv.indexOf('--limit') + 1]) || 0);
if (!file) { console.error('usage: parkcheck-osm.js <file> [--limit N]'); process.exit(2); }
const CACHE = path.join(ROOT, '.ana', 'geocode-osm.jsonl');
const SERVER = process.env.ANA_SERVER || `http://127.0.0.1:${process.env.PORT || 8809}`;
const UA = 'ANA-parkcheck/0.1 (mechanical parking size check; one-off address lookup)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t = imp.readTable(fs.readFileSync(file), file), list = imp.toParkings(t, imp.guessMap(t.headers));
const addrs = [...new Map(list.filter((x) => x.address).map((x) => [x.address, { address: x.address, address2: x.address2 }])).values()];
const done = new Map();
try { for (const line of fs.readFileSync(CACHE, 'utf8').split('\n')) if (line.trim()) { try { const r = JSON.parse(line); done.set(r.address, r); } catch {} } } catch {}   // 멈출 때 반쯤 쓴 마지막 줄은 버린다
const todo = addrs.filter((a) => !done.has(a.address)).slice(0, limit || undefined);
console.log(`[osm] ${addrs.length} addresses, ${done.size} already done, ${todo.length} to do (~${Math.round(todo.length * 1.25 / 60)} min)`);

const clean = (s) => String(s || '').replace(/\([^)]*\)/g, ' ').replace(/외\s*\d+\s*필지/g, ' ').replace(/번지/g, ' ').replace(/\s+/g, ' ').trim();
const precisionOf = (r) => {
  const at = r.addresstype, ty = r.type;
  if (at === 'building' || at === 'house' || r.category === 'building' || /^(house|apartments|residential_building|commercial|retail|office)$/.test(ty) && at !== 'road') return '건물';
  if (at === 'road' || r.category === 'highway') return /^(tertiary|secondary|primary|trunk|motorway)(_link)?$/.test(ty) ? '큰길' : '골목길';
  return '동네';
};
let last = 0, fails = 0;
async function q(s) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = 1100 - (Date.now() - last); if (wait > 0) await sleep(wait);
    last = Date.now();
    let r; try { r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=kr&q=' + encodeURIComponent(s), { headers: { 'User-Agent': UA, 'Accept-Language': 'ko' }, signal: AbortSignal.timeout(20000) }); }
    catch (e) { await sleep(5000 * (attempt + 1)); continue; }
    if (r.status === 429 || r.status >= 500) { await sleep(30000 * (attempt + 1)); continue; }
    if (r.status === 403) throw new Error('Nominatim refused (403) — stop');
    if (!r.ok) return null;
    return (await r.json())[0] || null;
  }
  return null;
}
async function push(items) {
  try { const r = await fetch(SERVER + '/api/parkcheck/coords', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }) }); const j = await r.json(); return j.updated || 0; }
  catch (e) { console.error('[osm] server push failed:', e.message); return 0; }
}
(async () => {
  let batch = [], ok = 0, miss = 0;
  const out = fs.openSync(CACHE, 'a');
  for (let i = 0; i < todo.length; i++) {
    const a = todo[i]; let hit = null, how = '';
    try {
      hit = await q(clean(a.address)); how = '도로명';
      if (!hit && a.address2) { hit = await q(clean(a.address2)); how = '지번'; }
    } catch (e) { console.error('[osm]', e.message); break; }
    const rec = hit ? { address: a.address, lat: +(+hit.lat).toFixed(6), lng: +(+hit.lon).toFixed(6), precision: precisionOf(hit), how: `OSM ${how}`, match: String(hit.display_name || '').slice(0, 160), source: 'osm' }
      : { address: a.address, miss: true, why: 'OpenStreetMap에서 못 찾음' };
    hit ? ok++ : miss++;
    fs.writeSync(out, JSON.stringify(rec) + '\n'); done.set(a.address, rec); batch.push(rec);
    if (batch.length >= 200 || i === todo.length - 1) { const n = await push(batch); console.log(`[osm] ${i + 1}/${todo.length} — found ${ok}, missed ${miss}, ${n} lots updated`); batch = []; }
  }
  // 전에 찾아 둔 것도 다시 넣는다(서버 데이터를 다시 가져왔을 때)
  const all = [...done.values()]; for (let i = 0; i < all.length; i += 1000) await push(all.slice(i, i + 1000));
  const prec = {}; for (const r of done.values()) prec[r.miss ? '못 찾음' : r.precision] = (prec[r.miss ? '못 찾음' : r.precision] || 0) + 1;
  console.log('[osm] done', JSON.stringify(prec));
})();
