// 간소화판(Agent-Native Agent): Pro 기능이 빠졌는지, 남은 받은함·진화가 그대로 동작하는지
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const net = require('node:net');

async function startServer(env, prepare) {
  const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ana-lite-'));
  if (prepare) { fs.mkdirSync(path.join(tmp, 'data'), { recursive: true }); prepare(path.join(tmp, 'data')); }
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, PORT: String(port), BIND: '127.0.0.1', ANA_DATA_DIR: path.join(tmp, 'data'),
    EVOLVE_FILE: path.join(tmp, 'data', 'evolve.json'), ANA_SEED: '0', NOTIFY_AGENT: '0', TMUX_SOCKET: 'ana-none-lite', ...env }, stdio: 'ignore' });
  const api = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(api + '/api/state')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  if (child.exitCode !== null) throw new Error('the test server exited at start — check that the code loads');
  return { api, stop: async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } fs.rmSync(tmp, { recursive: true, force: true }); } };   // 이미 죽은 서버를 기다리며 멈추지 않게
}

test('Pro-only routes are not here (knowledge, ontology, admin inbox, workspaces, requirements, health, files)', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  for (const p of ['/api/kg', '/api/ontology', '/api/analysis', '/api/admin/inbox', '/api/workspaces', '/api/requirements', '/api/trust', '/api/tests', '/api/files/list']) {
    const r = await fetch(api + p);
    assert.equal(r.status, 404, `${p} is Pro-only`);
  }
  const me = await (await fetch(api + '/api/me')).json();
  assert.ok(!('role' in me), 'no roles: one person decides everything');
});

test('0.11 data names: state.json moves to work-graph.json (copy kept); old index cache removed', async (t) => {
  let dir0;
  const { api, stop } = await startServer({}, (dir) => {
    dir0 = dir;
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ version: 3, items: [{ id: 'a1', title: 'Old task', done: false }], events: [], notes: [], links: [] }));
    fs.writeFileSync(path.join(dir, 'graph.sqlite'), 'old cache');
  });
  t.after(stop);
  const s = await (await fetch(api + '/api/state')).json();
  assert.ok(s.items.some((x) => x.id === 'a1' && x.title === 'Old task'), 'the work graph came along');
  assert.ok(fs.existsSync(path.join(dir0, 'work-graph.json')) && !fs.existsSync(path.join(dir0, 'state.json')), 'state.json moved');
  assert.ok(fs.existsSync(path.join(dir0, 'state.json.pre-0.11')), 'copy kept');
  assert.ok(!fs.existsSync(path.join(dir0, 'graph.sqlite')), 'old index cache removed');
});

test('Evolve proposals carry a horizon, the reason and outside sources (http(s) links only); one list, no scopes', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const post = (p, b) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  assert.equal((await post('/api/evolve', { proposals: [{ title: 'x', horizon: 'moonshot' }] })).status, 400, 'horizon is tidy|improve|reimagine');
  const r = await (await post('/api/evolve', { proposals: [{ horizon: 'reimagine', type: 'add', title: 'A client room per client',
    desc: 'Group each client\'s notes, tasks and calls', because: '14 of 20 tasks mention Acme; the same call → quote → follow-up flow repeats',
    sources: [{ title: 'Account-based workspaces', url: 'https://example.com/case', note: 'one space per account' }, { url: 'javascript:alert(1)' }, 'https://example.org/b'] }] })).json();
  const pr = ((await (await fetch(api + '/api/evolve')).json()).proposals || []).find((x) => x.id === r.ids[0]);
  assert.equal(pr.horizon, 'reimagine'); assert.match(pr.because, /14 of 20/); assert.ok(!('scope' in pr), 'no system/workspace scope');
  assert.deepEqual(pr.sources.map((x) => x.url), ['https://example.com/case', 'https://example.org/b'], 'only http(s) links are kept');
  assert.equal((await post('/api/evolve-act', { id: pr.id, action: 'escalate' })).status, 400, 'nothing to escalate to');
  assert.equal((await (await post('/api/evolve-act', { id: pr.id, action: 'do' })).json()).status, 'doing', 'anyone can start it');
});

test('Inbox items speak plainly: why / ask / effect / ifNot are kept on requests and data changes', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const post = (p, b) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const plain = { why: 'Acme is waiting for the revised quote', ask: 'Approve sending it today', effect: 'Acme gets the quote; the follow-up call can be booked', ifNot: 'Acme keeps waiting' };
  await post('/api/requests', { requests: [{ kind: 'approval', title: 'Send the quote to Acme', ...plain }] });
  const rq = (await (await fetch(api + '/api/requests')).json()).requests.find((x) => x.title === 'Send the quote to Acme');
  for (const k of Object.keys(plain)) assert.equal(rq[k], plain[k], `request.${k}`);
  const pr = await (await post('/api/agent', { text: 'Add a follow-up task', diff: { add: [{ list: 'tasks', title: 'Call Acme' }] }, why: 'The call passed before the quote', effect: 'A new task to call Acme' })).json();
  const st = await (await fetch(api + '/api/state')).json();
  const p0 = (st.proposals || []).find((x) => x.id === pr.pid);
  assert.equal(p0.why, 'The call passed before the quote'); assert.equal(p0.effect, 'A new task to call Acme');
});

test('PRD: the agent writes it, a person edits it, every version stays in history and can be restored', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const post = (p, b) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  assert.equal((await (await fetch(api + '/api/prd')).json()).current, null, 'no PRD at first');
  assert.equal((await post('/api/prd', { md: '  ' })).status, 400, 'md required');
  const a = await (await post('/api/prd', { md: '# Base\n\n## Purpose\nRun my work', note: 'First draft', source: 'agent' })).json();
  const b = await (await post('/api/prd', { md: '# Base\n\n## Purpose\nRun my work with an agent', note: 'Edited' })).json();
  assert.equal((await (await post('/api/prd', { md: '# Base\n\n## Purpose\nRun my work with an agent' })).json()).unchanged, true, 'same text is not a new version');
  let d = await (await fetch(api + '/api/prd')).json();
  assert.equal(d.current.v, b.v); assert.equal(d.current.source, 'person'); assert.equal(d.history.length, 1);
  assert.equal(d.history[0].v, a.v); assert.equal(d.history[0].source, 'agent'); assert.equal(d.history[0].note, 'First draft');
  await post('/api/prd', { action: 'restore', v: a.v });
  d = await (await fetch(api + '/api/prd')).json();
  assert.match(d.current.md, /Run my work$/); assert.equal(d.current.note, `Restored version ${a.v}`); assert.equal(d.history.length, 2, 'nothing is lost');
  assert.equal((await post('/api/prd', { action: 'restore', v: 999 })).status, 404);
});

test('Update: the list is there before any check; acting on an unknown item is 404', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const u = await (await fetch(api + '/api/updates')).json();
  assert.deepEqual(u.items, []); assert.equal(u.lastCheck, null); assert.equal(u.checking, false);
  const r = await fetch(api + '/api/update-act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 1, action: 'do' }) });
  assert.equal(r.status, 404);
});

test('Knowledge starts empty; the agent adds kinds, relations, things and facts; people remove what is wrong', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const post = (p, b) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const k0 = await (await fetch(api + '/api/knowledge')).json();
  assert.deepEqual([k0.classes, k0.relations, k0.entities, k0.facts], [[], [], [], []], 'empty at first');
  assert.equal((await post('/api/knowledge', { classes: [{ id: 'bad id!' }] })).status, 400, 'nothing valid → 400');
  await post('/api/knowledge', { classes: [{ id: 'Client', label: 'Client' }, { id: 'Team', label: 'Team' }], relations: [{ id: 'client_of', label: 'client of', domain: 'Client', range: 'Team' }],
    entities: [{ id: 'acme', label: 'Acme', class: 'Client', items: ['n1'] }, { id: 'us', label: 'Our team', class: 'Team' }, { id: 'seoul', label: 'Seoul', class: 'Place' }],
    facts: [{ from: 'acme', rel: 'client_of', to: 'us', items: ['n1'] }, { from: 'acme', rel: 'located_in', to: 'seoul' }] });
  await post('/api/knowledge', { classes: [{ id: 'Client', label: 'Customer' }], facts: [{ from: 'acme', rel: 'client_of', to: 'us', items: ['n2'] }] });
  let k = await (await fetch(api + '/api/knowledge')).json();
  assert.equal(k.classes.find((c) => c.id === 'Client').label, 'Customer', 'same id is updated, not duplicated'); assert.equal(k.classes.length, 2);
  assert.equal(k.facts.length, 2, 'the same fact stays one'); assert.deepEqual(k.facts.find((f) => f.rel === 'client_of').items, ['n2']);
  assert.ok(k.entities.some((e) => e.class === 'Place') && k.facts.some((f) => f.rel === 'located_in'), 'things outside the ontology are kept');
  assert.equal((await post('/api/knowledge', { action: 'remove', kind: 'entity', id: 'acme' })).status, 200);
  k = await (await fetch(api + '/api/knowledge')).json();
  assert.ok(!k.entities.some((e) => e.id === 'acme') && !k.facts.length, 'removing a thing removes its facts');
  assert.equal((await post('/api/knowledge', { action: 'remove', kind: 'class', id: 'Nope' })).status, 404);
});

test('A new ANA starts with no PRD, no work and no knowledge — the first conversation writes them', async (t) => {
  const { api, stop } = await startServer({ ANA_SEED: '1' });   // 예전 판의 견본 스위치가 켜져 있어도 비어 있다
  t.after(stop);
  assert.equal((await (await fetch(api + '/api/prd')).json()).current, null, 'no PRD');
  const st = await (await fetch(api + '/api/state')).json();
  const lists = Object.entries(st).filter(([k, v]) => Array.isArray(v) && !['links', 'proposals'].includes(k));
  assert.deepEqual(lists.filter(([, v]) => v.length), [], 'no work items yet — the kinds work-ontology.js declares start as empty arrays');
  assert.deepEqual(st.links, [], 'no links');
  const k = await (await fetch(api + '/api/knowledge')).json();
  assert.equal(k.classes.length + k.entities.length, 0, 'knowledge empty');
  assert.deepEqual([k.graph.nodes.length, k.graph.edges.length], [0, 0], 'the one graph starts empty — no items, no links');
  assert.ok(require('node:fs').readFileSync(path.join(__dirname, 'prd-template.md'), 'utf8').includes('## Sketches'), 'the template the agent writes from');
});

test('Claude Code is recognized whether tmux shows "claude", "claude.exe" or a version number (2.1.316+)', () => {
  const { isClaudeCommand } = require('./agent-log.js');
  for (const c of ['claude', 'claude.exe', '2.1.316', '2.2.0']) assert.ok(isClaudeCommand(c, 'exec claude --dangerously-skip-permissions'), c);
  assert.ok(isClaudeCommand('2.1.316', ''), 'a shell where claude was typed has no start command');
  assert.ok(!isClaudeCommand('node', 'exec codex'), 'Codex runs as node');
  assert.ok(!isClaudeCommand('0.46.0', 'exec codex --yolo'), 'a version-like name with a codex start command is not Claude');
  assert.ok(!isClaudeCommand('zsh', ''));
});

test('Knowledge › Documents: upload a file, list it with a path the agent can read, download it, remove it', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const post = (p, b) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  assert.deepEqual((await (await fetch(api + '/api/documents')).json()).items, [], 'none at first');
  const text = '가격표\nBasic 100\nPro 300\n';
  const up = await (await post('/api/documents', { name: '가격표 2026.txt', type: 'text/plain', data: Buffer.from(text).toString('base64'), note: 'Current prices' })).json();
  assert.equal(up.item.id, 'doc-1'); assert.equal(up.item.size, Buffer.byteLength(text));
  const list = (await (await fetch(api + '/api/documents')).json()).items;
  assert.equal(list[0].name, '가격표 2026.txt'); assert.equal(require('node:fs').readFileSync(list[0].path, 'utf8'), text, 'the agent can read it at its path');
  const dl = await fetch(api + '/api/documents/doc-1/file');
  assert.equal(await dl.text(), text); assert.match(dl.headers.get('content-disposition'), /^inline/);
  await post('/api/documents', { name: 'page.html', data: Buffer.from('<script>alert(1)</script>').toString('base64') });
  const h = await fetch(api + '/api/documents/doc-2/file');
  assert.match(h.headers.get('content-disposition'), /^attachment/, 'HTML is never opened in the page'); assert.equal(h.headers.get('content-type'), 'application/octet-stream');
  assert.equal((await post('/api/documents', { name: 'x', data: '' })).status, 400);
  assert.equal((await post('/api/documents', { action: 'remove', id: 'doc-1' })).status, 200);
  assert.ok(!require('node:fs').existsSync(list[0].path), 'the file is gone');
  assert.equal((await fetch(api + '/api/documents/doc-1/file')).status, 404);
});

test('before the first reply the chip shows the selected model, not the Claude Code version', () => {
  const { claudeSelectedModel } = require('./agent-log.js');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ana-model-')), cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'ana-cfg-'));
  assert.equal(claudeSelectedModel('claude --model sonnet', cwd, cfg), 'Sonnet');
  assert.equal(claudeSelectedModel('claude --model=claude-haiku-4-5-20251001', cwd, cfg), 'Haiku 4.5');
  assert.equal(claudeSelectedModel('claude', cwd, cfg), '', 'nothing chosen → empty (agent name is shown)');
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ model: 'claude-opus-5-5' }));
  assert.equal(claudeSelectedModel('claude', cwd, cfg), 'Opus 5.5');
  fs.mkdirSync(path.join(cwd, '.claude')); fs.writeFileSync(path.join(cwd, '.claude', 'settings.local.json'), JSON.stringify({ model: 'fable' }));
  assert.equal(claudeSelectedModel('claude', cwd, cfg), 'Fable', 'project setting wins over the user setting');
});

test('agent pictures: only images, only from the agent folder or its scratchpad', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const get = (q) => fetch(`${api}/api/agentfile?${q}`).then((r) => r.status);
  assert.equal(await get('target=x&path=relative.png'), 400, 'absolute path only');
  assert.equal(await get(`target=x&path=${encodeURIComponent('/etc/passwd')}`), 403, 'images only');
  assert.equal(await get(`target=no-such-pane&path=${encodeURIComponent('/tmp/a.png')}`), 404, 'unknown agent');
});

test('Parking check: upload a parking status file with addresses only, then Kakao turns addresses into coordinates', async (t) => {
  const http = require('node:http'), KEY = 'abcdEFGH1234abcdEFGH1234abcdEFGH';
  const kakao = http.createServer((req, res) => {   // 카카오 로컬 API 흉내
    const u = new URL(req.url, 'http://x'), q = u.searchParams.get('query') || '';
    if (req.headers.authorization !== `KakaoAK ${KEY}`) { res.writeHead(401); return res.end('{}'); }
    const hit = (y, x, name) => ({ documents: [{ y: String(y), x: String(x), address_name: name, place_name: name }] });
    let body = { documents: [] };
    if (u.pathname.endsWith('/address.json') && q.includes('세종대로 110') && !q.includes('(')) body = hit(37.5663, 126.9779, '서울 중구 세종대로 110');
    if (u.pathname.endsWith('/address.json') && q === '부산 해운대구 1') body = hit(35.16, 129.16, '부산 해운대구 1');
    if (u.pathname.endsWith('/keyword.json') && q.includes('키워드주차장')) body = hit(36.1, 127.1, '키워드주차장');
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
  });
  await new Promise((r) => kakao.listen(0, '127.0.0.1', r));
  const { api, stop } = await startServer({ KAKAO_LOCAL_BASE: `http://127.0.0.1:${kakao.address().port}`, KAKAO_REST_API_KEY: '' });
  t.after(async () => { await stop(); kakao.close(); });
  const post = (p, b) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const csv = '주차장명,소재지도로명주소,허용차량너비(m),허용차량높이(m)\n시청 기계식,서울특별시 중구 세종대로 110 (태평로1가),1.85,1.55\n해운대 타워,부산 해운대구 1,1.9,2.05\n없는 곳,어딘가 없는주소 999,1.85,1.55\n키워드주차장,무명로 1,,\n';
  const up = await (await post('/api/upload', { name: 'lots.csv', data: Buffer.from(csv).toString('base64') })).json();
  const file = up.path.split('/').pop();
  const dry = await (await post('/api/parkcheck/import', { file, dryRun: true })).json();
  assert.deepEqual([dry.total, dry.noCoord, dry.noLimit, dry.sample[0].maxWidthMm], [4, 4, 1, 1850], 'columns guessed, metres → mm');
  assert.equal((await post('/api/parkcheck/import', { file, map: dry.map })).status, 200);
  assert.equal((await post('/api/parkcheck/geo/start', {})).status, 400, 'no key yet');
  assert.equal((await post('/api/parkcheck/geo/key', { key: 'abcdEFGH1234abcdEFGH1234abcdWRONG' })).status, 400, 'a wrong key is refused by a test call');
  assert.equal((await post('/api/parkcheck/geo/key', { key: KEY })).status, 200);
  const g0 = await (await fetch(api + '/api/parkcheck/geo')).json();
  assert.equal(JSON.stringify(g0).includes(KEY), false, 'the key never goes back to the page');
  assert.equal(g0.pending, 4);
  await post('/api/parkcheck/geo/start', {});
  let g; for (let i = 0; i < 50; i++) { g = await (await fetch(api + '/api/parkcheck/geo')).json(); if (!g.job.running) break; await new Promise((r) => setTimeout(r, 100)); }
  assert.deepEqual([g.job.ok, g.job.fail, g.pending, g.failed], [3, 1, 0, 1], 'address, address without brackets and keyword search find three; one is not found');
  const d = await (await fetch(api + '/api/parkcheck')).json(), by = (n) => d.parkings.find((x) => x.name === n);
  assert.deepEqual([by('시청 기계식').lat, by('시청 기계식').lng, by('키워드주차장').geoHow], [37.5663, 126.9779, '키워드']);
  const nf = (await (await fetch(api + '/api/parkcheck/search?q=' + encodeURIComponent('없는주소 999'))).json()).items[0];   // 좌표 없는 곳은 검색으로
  assert.ok(nf && nf.geoFail && nf.lat == null);
  await post('/api/parkcheck/import', { file, map: dry.map });
  const d2 = await (await fetch(api + '/api/parkcheck')).json();
  assert.equal(d2.parkings.find((x) => x.name === '시청 기계식').lat, 37.5663, 'importing the same file again keeps the coordinates Kakao found');
  // 지금 현황: 전체·출처 파일·지역, 가져오기 전 보관본, 검색어 없이 전체 목록(쪽마다)
  const sum = await (await fetch(api + '/api/parkcheck/summary')).json();
  assert.ok(sum.total >= 4 && sum.files.some((f) => f.count === 4) && sum.backups.length >= 1, 'summary with the source file and a backup taken before re-import');
  const page = await (await fetch(api + '/api/parkcheck/search?q=&limit=2&offset=0')).json();
  assert.deepEqual([page.total >= 4, page.items.length], [true, 2]);
  // 주소 검색은 서버에서 — 띄어 쓴 말이 모두 들어간 곳, 화면이 처음 받는 목록에는 좌표 있는 곳만
  const sr = await (await fetch(api + '/api/parkcheck/search?q=' + encodeURIComponent('해운대 1'))).json();
  assert.deepEqual([sr.total, sr.items[0].name], [1, '해운대 타워']);
  assert.equal((await (await fetch(api + '/api/parkcheck/search?q=' + encodeURIComponent('세종대로 999'))).json()).total, 0);
  const light = await (await fetch(api + '/api/parkcheck')).json();
  assert.ok(light.parkingTotal >= 4 && !light.parkings.some((x) => x.name === '없는 곳'), 'lots without coordinates are found by search, not sent up front');
  // 좌표 넣은 파일: 원래 열 그대로 + 위도·경도·찾은 방법·찾은 주소
  const ex = await fetch(api + '/api/parkcheck/export?file=' + encodeURIComponent(file));
  assert.equal(ex.status, 200);
  const rows = require('./parkcheck-import.js').parseXlsx(Buffer.from(await ex.arrayBuffer()));
  assert.deepEqual(rows[0].slice(-6), ['위도', '경도', '정확도', '좌표 찾은 방법', '찾은 곳', '좌표 출처']);
  assert.deepEqual([rows.length, rows[1][0], rows[1][4], rows[1][5]], [5, '시청 기계식', '37.5663', '126.9779'], 'every row of the file, with its coordinates');
  assert.ok(String(rows[3][7]).startsWith('못 찾음'), 'rows Kakao could not find say so');
});

test('Parking check: a front photo taken at an angle is measured automatically — plate found, straightened, width and height within a few percent', () => {
  // 화면 코드(dashboard.html)의 함수를 그대로 꺼내 합성 사진(원근이 걸린 차 앞면 + 흰 번호판)에 돌린다
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const grab = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
  const { PC_FRAME, pcFindPlate, pcHomography, pcAutoLines } = new Function([grab('const PC_FRAME', '\n'), grab('// 번호판 찾기 — 두 단계', '\n/* ---- 사진을 올리면'),
    grab('function pcHomography', '\nfunction pcPlateMm'), grab('function pcAutoLines', '\nfunction pcDrawRect')].join('\n') + '; return { PC_FRAME, pcFindPlate, pcHomography, pcAutoLines };')();
  const shot = (yawDeg, pitchDeg, carW, carH) => {
    const yaw = yawDeg * Math.PI / 180, pitch = pitchDeg * Math.PI / 180, f = 1400, cx = 800, cy = 520, dist = 4200, W = 1600, H = 1200;
    const proj = ([x, y]) => { const x1 = x * Math.cos(yaw), z1 = -x * Math.sin(yaw), y2 = y * Math.cos(pitch) - z1 * Math.sin(pitch), z2 = y * Math.sin(pitch) + z1 * Math.cos(pitch) + dist; return [cx + f * x1 / z2, cy + f * y2 / z2]; };
    const big = [[-2000, -2000], [2000, -2000], [2000, 1500], [-2000, 1500]], Hi = pcHomography(big.map(proj), big), data = new Uint8ClampedArray(W * H * 4);
    const ground = 445, roof = ground - carH, hw = carW / 2; let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const dd = Hi[6] * x + Hi[7] * y + 1, X = (Hi[0] * x + Hi[1] * y + Hi[2]) / dd, Y = (Hi[3] * x + Hi[4] * y + Hi[5]) / dd;
      let v = Y > ground ? 105 : 175;
      if (Math.abs(X) <= hw && Y >= roof && Y <= ground - 120) v = 70;
      if (Math.abs(X) <= hw - 120 && Y >= roof + 40 && Y <= roof + 480) v = 35;
      if (Math.abs(X) >= hw - 260 && Math.abs(X) <= hw - 20 && Y > ground - 300 && Y <= ground) v = 20;
      if (Math.abs(X) <= 260 && Math.abs(Y) <= 55) { v = 238; const u = (X + 260) / 520, t = (Y + 55) / 110, cu = u * 9, ci = Math.floor(cu); if (u > 0.08 && u < 0.92 && t > 0.15 && t < 0.85 && cu - ci > 0.25 && cu - ci < 0.7) v = 25; }
      const o = (y * W + x) * 4; data[o] = data[o + 1] = data[o + 2] = v + rnd() * 10 - 5; data[o + 3] = 255;
    }
    const tc = [[-260, -55], [260, -55], [260, 55], [-260, 55]].map(proj);
    return { W, H, data, box: { x0: Math.min(...tc.map((p) => p[0])) - 4, x1: Math.max(...tc.map((p) => p[0])) + 4, y0: Math.min(...tc.map((p) => p[1])) - 3, y1: Math.max(...tc.map((p) => p[1])) + 3, score: 0.8 } };
  };
  for (const [yaw, pitch, cw, ch, viaModel] of [[0, 5, 1860, 1445], [20, 8, 1860, 1445], [-30, 10, 1900, 1700], [0, 5, 1860, 1445, 1], [20, 8, 1860, 1445, 1], [-30, 10, 1900, 1700, 1]]) {
    const { W, H, data, box } = shot(yaw, pitch, cw, ch), det = pcFindPlate({ width: W, height: H, data }, viaModel ? box : undefined);   // viaModel: 인식 모델이 준 상자처럼 → 테두리 경계로 꼭짓점
    assert.ok(det && det.how === (viaModel ? 'model' : 'rule'), `plate found at yaw ${yaw}° (${viaModel ? 'model box' : 'rule'})`);
    const F = PC_FRAME, RW = Math.round((F.x1 - F.x0) * F.s), RH = Math.round((F.y1 - F.y0) * F.s), px = (a, b) => [(a - F.x0) * F.s, (b - F.y0) * F.s];
    const Hm = pcHomography([px(-260, -55), px(260, -55), px(260, 55), px(-260, 55)], det.pts), out = { width: RW, height: RH, data: new Uint8ClampedArray(RW * RH * 4) };
    for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) { const dd = Hm[6] * x + Hm[7] * y + 1, u = Math.round((Hm[0] * x + Hm[1] * y + Hm[2]) / dd), v = Math.round((Hm[3] * x + Hm[4] * y + Hm[5]) / dd), o = (y * RW + x) * 4, inn = u >= 0 && v >= 0 && u < W && v < H;
      out.data[o] = out.data[o + 1] = out.data[o + 2] = inn ? data[(v * W + u) * 4] : 0; out.data[o + 3] = inn ? 255 : 0; }
    const L = pcAutoLines(out), ew = Math.abs(L.r - L.l - cw) / cw * 100, eh = Math.abs(L.b - L.t - ch) / ch * 100;
    assert.ok(ew < 3 && eh < 6, `yaw ${yaw}° (${viaModel ? 'model box' : 'rule'}): width error ${ew.toFixed(1)}%, height error ${eh.toFixed(1)}%`);
  }
});

test('Parking check: specs found on the internet arrive as an approved change and keep their source and search number', async (t) => {
  const { api, stop } = await startServer({});
  t.after(stop);
  const post = (p, b) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const pr = await (await post('/api/agent', { text: '쏘나타 DN8 제원 — 제조사 카탈로그', why: '실측 비교', effect: '오차율 표시',
    diff: { add: [{ list: 'vehicles', plateNo: '12가3456', model: '현대 쏘나타 DN8', widthMm: 1860, heightMm: 1445, lengthMm: 4900, weightKg: 1470, source: '외부 검색', sourceUrl: 'https://example.com/spec', note: '트림별 전고 1,445', searchId: 'srtest1' }] } })).json();
  assert.ok(pr.pid, 'a proposal waits for approval');
  let d = await (await fetch(api + '/api/parkcheck')).json();
  assert.equal(d.vehicles.length, 0, 'nothing is saved before approval');
  assert.equal((await post('/api/approve', { pid: pr.pid, decision: 'approve' })).status, 200);
  d = await (await fetch(api + '/api/parkcheck')).json();
  const v = d.vehicles[0];
  assert.deepEqual([v.plateNo, v.widthMm, v.sourceUrl, v.searchId], ['12가3456', 1860, 'https://example.com/spec', 'srtest1']);
  const ck = await (await post('/api/parkcheck/check', { parking: d.parkings[0].id, plateNo: '', vehicle: v.id, widthMm: 1900, heightMm: 1500, verdict: 'no', reasons: ['x'] })).json();
  assert.deepEqual([ck.check.model, ck.check.errWidthPct, ck.check.errHeightPct], ['현대 쏘나타 DN8', 2.2, 3.8], 'a check links the found specs even without a typed plate, with error rates');
});

test('Parking check: measuring follows the car-pred report — plate depth + δ for width, tyre-bottom height with a camera-height input', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const grab = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
  const { pcHomography, pcPose, pcMeasure3D } = new Function([grab('function pcHomography', '\nconst PC_MODEL'), grab('const PC_MODEL', '\nfunction pcExifFocal35'), grab('function pcPose', '\nconst pcCamH')].join('\n') + '; return { pcHomography, pcPose, pcMeasure3D };')();
  // 3D 차(번호판 뒤 δw 0.49m에 가장 넓은 단면, δh 1.9m에 지붕, δt 0.85m에 앞 타이어 접지)를 숙인 카메라로 투영
  const run = (camH, guess, D = 4000, pitch = 5) => {
    const p = pitch * Math.PI / 180, f = 1800, cx = 1200, cy = 900, hp = 500;
    const P = (x, d, z) => { const Y = D + d, zc = z - camH, Yc = Y * Math.cos(p) - zc * Math.sin(p), Zc = Y * Math.sin(p) + zc * Math.cos(p); return [cx + f * x / Yc, cy - f * Zc / Yc]; };
    const plate = [[-260, 0, hp + 55], [260, 0, hp + 55], [260, 0, hp - 55], [-260, 0, hp - 55]].map((a) => P(...a)), pl = [[-260, -55], [260, -55], [260, 55], [-260, 55]];
    const Hinv = pcHomography(plate, pl), to = (q) => { const d = Hinv[6] * q[0] + Hinv[7] * q[1] + 1; return [(Hinv[0] * q[0] + Hinv[1] * q[1] + Hinv[2]) / d, (Hinv[3] * q[0] + Hinv[4] * q[1] + Hinv[5]) / d]; };
    const L = { l: to(P(-930, 490, 700))[0], r: to(P(930, 490, 700))[0], t: to(P(0, 1900, 1445))[1], b: to(P(780, 850, 0))[1] };
    return pcMeasure3D(L, pcPose(pcHomography(pl, plate), f, cx, cy), guess);
  };
  const m = run(1300, 1300);
  assert.ok(m.wPlane < 1860 * 0.92 && m.hPlane < 1445 * 0.85, 'the flat plate-plane reading is ~10% narrow and ~20% short (the report\'s plate pixel-ratio failure)');
  assert.ok(Math.abs(m.w - 1860) < 5 && Math.abs(m.h - 1445) < 5, `model recovers width/height (${m.w.toFixed(0)}×${m.h.toFixed(0)})`);
  for (const g of [1100, 1500]) { const e = run(1300, g); assert.ok(Math.abs(e.h - 1445) / 1445 < 0.05 && Math.abs(e.w - 1860) < 5, `camera height off by 200mm keeps height within 5% (${e.h.toFixed(0)})`); }
});

test('Parking check: plate text read from the photo is matched to registered specs by its last four digits', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const grab = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
  const pc = { vehicles: [{ id: 'a', plateNo: '278머8238', model: '쏘렌토' }, { id: 'b', plateNo: '31서6861', model: '쏘나타' }, { id: 'c', plateNo: '132다9005', model: '팰리세이드' }] };
  const plateKeyOf = (v) => String(v || '').replace(/[\s-]/g, '');
  const { pcParsePlate, pcMatchVehicle } = new Function('pc', 'plateKeyOf', grab('function pcParsePlate', '\n/* ---- 사진의 번호판 글자 읽기') + grab('const pcEdit', '\nasync function pcReadPlate') + '; return { pcParsePlate, pcMatchVehicle };')(pc, plateKeyOf);
  // 실제 사진 5장에서 tesseract가 읽은 글자(시험 기록)
  assert.equal(pcParsePlate('1278머8238').plate, '278머8238', 'a stray digit from the plate edge is dropped');
  assert.equal(pcMatchVehicle(pcParsePlate('12778머8238')).v.model, '쏘렌토', 'front digits misread → matched by the last four and close front');
  assert.equal(pcMatchVehicle(pcParsePlate('27서6861')).how, 'near');
  assert.equal(pcMatchVehicle(pcParsePlate('132다9005')).how, 'exact');
  assert.equal(pcMatchVehicle(pcParsePlate('55가1234')), null, 'unknown car → no match (ANA looks it up)');
  pc.vehicles.push({ id: 'd', plateNo: '57보7795', model: '레이' });
  assert.equal(pcMatchVehicle(pcParsePlate('57보7725')).v.model, '레이', 'one digit misread in the last four still finds the registered car');
  assert.equal(pcMatchVehicle(pcParsePlate('1358어8722')), null, 'a car that is not registered is not forced onto a registered one');
  assert.equal(pcParsePlate('자1112').plate, '', 'partial reads do not make up a number');
});

test('Parking check: body lines from the YOLO11s-seg car mask leave out the side mirrors', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const grab = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
  const { PC_FRAME, pcSegLines } = new Function(grab('const PC_FRAME', '\n') + '\n' + grab('function pcSegLines', '\n/* ---- 사진을 올리면 바로') + '; return { PC_FRAME, pcSegLines };')();
  const F = PC_FRAME, RW = Math.round((F.x1 - F.x0) * F.s), RH = Math.round((F.y1 - F.y0) * F.s), X = (mm) => Math.round((mm - F.x0) * F.s), Y = (mm) => Math.round((mm - F.y0) * F.s);
  const m = new Uint8Array(RW * RH), fill = (x0, x1, y0, y1) => { for (let y = Y(y0); y < Y(y1); y++) for (let x = X(x0); x < X(x1); x++) m[y * RW + x] = 1; };
  fill(-900, 900, -100, 450);    // 차체 아래(범퍼·펜더), 바닥 450
  fill(-760, 760, -1250, -100);  // 유리·지붕(지붕 -1250)
  fill(-1050, -900, -450, -330); fill(900, 1050, -450, -330);   // 사이드미러(벨트라인 위로 튀어나옴)
  const L = pcSegLines(m, RW, RH);
  assert.ok(Math.abs(L.l + 900) < 6 && Math.abs(L.r - 900) < 6, `width from the body, not the mirrors (${L.l.toFixed(0)}..${L.r.toFixed(0)})`);
  assert.ok(Math.abs(L.t + 1250) < 6 && Math.abs(L.b - 450) < 6, `roof and ground from the mask (${L.t.toFixed(0)}, ${L.b.toFixed(0)})`);
});

test('Parking check: width and height are compared with the allowed size as measured (no margins)', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  assert.equal(/pcWidthMargin|PC_HEIGHT_MARGIN/.test(html), false, 'no width/height margin constants');
  assert.ok(html.includes('if (P.maxHeightMm != null && hMm > P.maxHeightMm)') && html.includes('else if (wMm > P.maxWidthMm)'));
});

test('Parking check: when the outer edge also catches something outside the plate (guard text strip), the plate region is used', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const i = html.indexOf('function pcPickPlateQuad'), pick = new Function(html.slice(i, html.indexOf('\n}\n', i) + 3) + '; return pcPickPlateQuad;')();
  const q = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], P = q(600, 600, 912, 666);
  assert.equal(pick(q(600, 600, 912, 666), P)[0][1], 600, 'same edges → outer edge kept');
  assert.deepEqual(pick(q(600, 600, 912, 679), P), P, 'text strip below → plate region');
  assert.deepEqual(pick(q(600, 600, 912, 666), null), q(600, 600, 912, 666));
});

test('Parking check: an auto-detected plate outline is fitted to the standard width:height ratio', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const i = html.indexOf('function pcFitPlateAspect'), fit = new Function(html.slice(i, html.indexOf('\n// ##END-ASPECT', i)) + '; return pcFitPlateAspect;')();
  const q = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], asp = (z) => (z[1][0] - z[0][0]) / (z[3][1] - z[0][1]), pl = { w: 520, h: 110 };
  assert.equal(fit(q(0, 0, 520, 112), pl, 4.727).fixed, false, 'within 3% → unchanged');
  const flat = fit(q(0, 0, 520, 100), pl, 4.727);   // 테두리 안쪽만 잡혀 납작
  assert.ok(flat.fixed && flat.keep === 'center' && Math.abs(asp(flat.pts) - 4.727) < 0.01 && Math.abs(flat.pts[0][1] + 5) < 0.6, 'too flat → grown evenly top and bottom');
  const tall = fit(q(0, 0, 520, 150), pl, 4.727, q(0, 0, 520, 110));   // 아래에 범퍼까지
  assert.ok(tall.keep === 'top' && Math.abs(tall.pts[3][1] - 110) < 0.6, 'too tall → keeps the edge that matches the white plate');
});
