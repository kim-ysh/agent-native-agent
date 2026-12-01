'use strict';
// parkcheck-geocode.js — 주소 → 위도·경도 (카카오 로컬 API).
// 주소 검색(/v2/local/search/address.json)을 먼저, 못 찾으면 괄호를 뗀 주소로 다시, 그래도 없으면 키워드 검색(/v2/local/search/keyword.json).
// 키는 서버에만 둔다(KAKAO_REST_API_KEY 환경변수 또는 설정 파일) — 화면으로 내려보내지 않는다.
const BASE = () => process.env.KAKAO_LOCAL_BASE || 'https://dapi.kakao.com';

async function kakao(key, kind, query) {
  const url = `${BASE()}/v2/local/search/${kind}.json?query=${encodeURIComponent(query)}&size=1`;
  const r = await fetch(url, { headers: { Authorization: `KakaoAK ${key}` }, signal: AbortSignal.timeout(10000) });
  if (r.status === 401 || r.status === 403) { const e = new Error('카카오 API 키가 맞지 않거나 로컬 API 사용 권한이 없습니다'); e.fatal = true; throw e; }
  if (r.status === 429) { const e = new Error('카카오 API 호출 한도를 넘었습니다(잠시 뒤 다시)'); e.fatal = true; throw e; }
  if (!r.ok) throw new Error(`카카오 API 오류 ${r.status}`);
  const d = (await r.json()).documents || [];
  if (!d.length) return null;
  const lat = Number(d[0].y), lng = Number(d[0].x);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, match: d[0].address_name || d[0].place_name || '' } : null;
}

// 주소(와 이름)로 좌표를 찾는다 → {lat, lng, match, how} 또는 null
async function geocode(key, address, name, address2) {   // address2: 지번 주소(도로명으로 못 찾을 때)
  const a = String(address || '').trim(), bare = a.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim(), j = String(address2 || '').trim();
  const tries = [['address', a], ['address', bare], ['address', j], ['keyword', bare], ['keyword', `${bare} ${name && name !== a ? name : ''}`.trim()]];
  const seen = new Set();
  for (const [kind, q] of tries) {
    if (!q || seen.has(kind + q)) continue; seen.add(kind + q);
    const hit = await kakao(key, kind, q);
    if (hit) return { ...hit, how: kind === 'address' ? '주소' : '키워드' };
  }
  return null;
}

module.exports = { geocode };
