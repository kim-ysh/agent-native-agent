'use strict';
// work-ontology.js — 워크 온톨로지: 이 ANA의 업무 항목이 어떤 종류이고 서로 어떻게 이어지는지.
// Knowledge › Ontology가 이 선언을 그대로 보이고, graph-index.js가 이걸로 업무 항목과 연결을 그래프로 만든다.
//
// 베이스는 아무 종류도 선언하지 않는다 — Work 화면이 없는 ANA의 그래프는 비어 있어야 맞다.
// 에이전트가 PRD에서 Work 화면을 만들면(견적·리드·주문…) 그 데이터를 work-graph.json에 종류마다 배열 하나로 두고
// 여기에 종류를 선언한다. 그러면 그 항목이 지식그래프와 한 그래프에 들어가고(개체의 items, 사실의 끝점),
// 데이터 변경 제안(POST /api/agent {diff:{add:[{list:'quotes', …}]}})이 그 배열에 적용된다.
//
// classes:   { id, label, desc, list, title }
//            list  = work-graph.json에서 이 종류의 항목이 든 배열 이름
//            title = 항목의 이름을 정하는 함수(없으면 title → name → text 첫 줄)
// relations: { id, label, desc, from[], to[], made, field }
//            made: 'explicit' — 사람·에이전트가 연결로 만든다(work-graph.json links[], POST /api/link)
//                  'derived'  — 항목의 필드에서 계산한다. field = 'Class.prop'
//                               to가 Day면 그 필드의 날짜(YYYY-MM-DD)로 Day 노드(day:YYYY-MM-DD)를 만들어 잇고,
//                               아니면 그 필드의 id(하나 또는 배열)로 잇는다
//
// 예) 견적 ANA:
//   classes: [
//     { id: 'Lead',  label: 'Lead',  list: 'leads',  desc: 'A company that asked for a price', title: (x) => x.name },
//     { id: 'Quote', label: 'Quote', list: 'quotes', desc: 'A price we sent' },
//     { id: 'Day',   label: 'Day',   desc: 'A calendar day (computed from dates)' },
//   ],
//   relations: [
//     { id: 'QUOTE_FOR',  label: 'quote for',  from: ['Quote'], to: ['Lead'], made: 'derived',  field: 'Quote.lead', desc: 'The lead this quote was sent to' },
//     { id: 'SENT_ON',    label: 'sent on',    from: ['Quote'], to: ['Day'],  made: 'derived',  field: 'Quote.sentAt' },
//     { id: 'REFERS_TO',  label: 'refers to',  from: ['*'],     to: ['*'],    made: 'explicit', desc: 'Manual reference between two work items' },
//   ],

// 기계식주차장 입차 판정 ANA — 주차장(허용 규격)과 판정(정면 사진 1컷 → 번호판으로 원근 보정 → 차폭·차고 측정 → 허용/불가)
module.exports = {
  classes: [
    { id: 'Parking', label: '주차장', list: 'parkings', desc: '기계식주차장 한 곳과 그 허용 규격(차폭·차고 상한, 안전 여유)', title: (x) => x.name },
    { id: 'Check',   label: '판정',   list: 'checks',   desc: '차량 정면 사진 1컷으로 잰 차폭·차고와 허용/불가 결과',
      title: (x) => `${x.plateNo || '번호 미기재'} · ${x.verdict === 'ok' ? '허용' : '불가'}` },
    { id: 'Vehicle', label: '차량 제원', list: 'vehicles', desc: '차량번호로 찾는 등록 제원(차종, 전폭·전고·전장·중량) — 실측과 비교해 오차율을 낸다',
      title: (x) => `${x.plateNo} ${x.model || ''}`.trim() },
    { id: 'Day',     label: '날짜',   desc: '달력의 하루(날짜 필드에서 계산)' },
  ],
  relations: [
    { id: 'CHECKED_AT', label: '판정 장소', from: ['Check'], to: ['Parking'], made: 'derived', field: 'Check.parking', desc: '이 판정에 쓴 주차장 규격' },
    { id: 'CHECK_OF',   label: '판정 차량', from: ['Check'], to: ['Vehicle'], made: 'derived', field: 'Check.vehicle', desc: '차량번호로 연결된 등록 제원' },
    { id: 'CHECKED_ON', label: '판정일',   from: ['Check'], to: ['Day'],     made: 'derived', field: 'Check.checkedAt' },
    { id: 'REFERS_TO',  label: '참고',     from: ['*'],     to: ['*'],       made: 'explicit', desc: '두 항목 사이의 수동 참조' },
  ],
};
