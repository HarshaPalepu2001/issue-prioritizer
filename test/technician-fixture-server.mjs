// Local-only browser acceptance fixture. No credentials, Jira calls or real GPS.
// Run: node test/technician-fixture-server.mjs; open /browser?reset=1 or /native?reset=1.
import http from 'node:http';
import { TECHNICIAN_PAGE_HTML } from '../src/technician-page.js';

const port = Number(process.env.FIELD_TRIP_FIXTURE_PORT || 43187);
const token = 'fixture-session-token-'.padEnd(43, 'x');
const orders = [{ value: 'best', label: 'Best trip', distance: true }, { value: 'round', label: 'Round trip', distance: true }, { value: 'priority', label: 'Priority' }, { value: 'sla', label: 'SLA' }, { value: 'urgency', label: 'Urgency' }, { value: 'due', label: 'Due date' }];
const states = new Map();
const now = () => new Date().toISOString();
const reading = () => ({ latitude: 12.9716, longitude: 77.5946, accuracy: 5, recordedAt: now(), isMock: false });
function fresh() {
  return { signedIn: false, onDuty: false, order: 'priority', version: 1, places: [{ id: 'home', name: 'Fixture Home', savedAt: now(), latitude: 12.9716, longitude: 77.5946 }], roundTrip: null, trip: null, done: [], comments: [], jobs: [1, 2].map((n) => ({ key: 'FIX-' + n, summary: 'LOCAL FIXTURE — ' + (n === 1 ? 'Repair training fridge' : 'Inspect training freezer'), address: 'Synthetic location · no customer', latitude: 12.9716, longitude: 77.5946, locationPrecision: 'exact', status: 'Assigned', committed: null, visit: true, priority: n === 1 ? 'High' : 'Low', urgency: n === 1 ? 'High' : 'Low', dueDate: '2026-12-15', description: 'Local acceptance data only. No action reaches Jira.', slas: [], trip: { action: 'start' }, photos: 0, forms: [{ id: 'checklist', name: 'Fixture checklist', submitted: false, answers: {} }] })) };
}
function payload(s, url) {
  const facts = url.searchParams.get('facts') === '1', order = url.searchParams.get('order') || s.order;
  const current = s.jobs.find((j) => j.status === 'In Progress');
  return { jobs: s.jobs.map((j, i) => ({ ...j, distanceKm: facts ? null : i + 1.2, travelMinutes: facts ? null : (i + 1) * 4, etaMinutes: facts ? null : (i + 1) * 4, byRoad: !facts })), doneToday: s.done, version: s.version, order, planning: facts, plannedAt: facts ? null : now(), onSiteMinutes: facts ? null : 20, currentJob: current ? { key: current.key, arrivedAt: now() } : null, trip: facts ? null : order === 'round' ? { base: s.roundTrip && { ...s.roundTrip, label: s.roundTrip.name }, picked: s.roundTrip, startsAt: 'base', totalKm: 4.4, byRoad: true, back: { etaMinutes: 50 } } : null };
}
function api(s, path, method, body, url) {
  const places = () => ({ places: s.places, roundTrip: s.roundTrip });
  if (path === '/api/fixture/session') return { signedIn: s.signedIn };
  if (path === '/api/fixture/signin') { s.signedIn = true; return {}; }
  if (path === '/api/me') return { displayName: 'Local fixture technician', accountId: 'fixture-' + url.pathname.split('/')[1], trackingDeviceId: 'fixture-device', siteUrl: 'https://example.invalid', jobOrders: orders, jobOrder: s.order, tripMode: 'best', jobsVersion: s.version, onDuty: s.onDuty, ...places() };
  if (path === '/api/jobs') return payload(s, url);
  if (path === '/api/preferences') { s.order = body.jobOrder; return {}; }
  if (path === '/api/day/start') { s.onDuty = true; return { dayStartedAt: now(), located: true }; }
  if (path === '/api/day/end') { if (s.trip && ['active', 'interrupted'].includes(s.trip.phase)) throw Error('End your fixture trip first.'); s.onDuty = false; return {}; }
  if (path === '/api/signout') { if (s.trip && ['active', 'interrupted'].includes(s.trip.phase)) throw Error('End your fixture trip first.'); s.signedIn = false; return {}; }
  if (path === '/api/places') {
    if (method === 'POST') {
      if (body.remove) { s.places = s.places.filter((p) => p.id !== body.id); if (s.roundTrip?.id === body.id) s.roundTrip = null; }
      else { const saved = { id: body.name.toLowerCase().replaceAll(' ', '-'), name: body.name, savedAt: now(), ...reading() }; s.places = s.places.filter((p) => p.id !== saved.id).concat(saved); return { ...places(), saved }; }
    }
    return places();
  }
  if (path === '/api/round-trip') { s.roundTrip = body.base === 'here' ? { id: 'here', name: 'Current location', ...reading() } : s.places.find((p) => p.id === body.base); return places(); }
  if (path.startsWith('/api/mobile/trip')) {
    const action = path.split('/').at(-1), job = s.jobs.find((j) => j.key === (body.issueKey || s.trip?.issueKey));
    if (action === 'start') { s.trip = { id: 'fixture-trip-' + s.version, issueKey: job.key, phase: 'active', owned: true, startOperation: body.operationId, startCapture: reading(), latest: reading() }; job.status = 'En Route'; job.committed = 'en-route'; job.trip = { action: 'end' }; s.version++; }
    if (action === 'end') { s.trip.phase = 'ended'; job.status = 'In Progress'; job.committed = 'in-progress'; job.trip = { action: null }; s.version++; }
    if (action === 'interrupt' && s.trip) s.trip.phase = 'interrupted';
    if (action === 'resume' && s.trip) s.trip.phase = 'active';
    return { trip: s.trip, owned: !!s.trip, capture: reading(), jobsVersion: s.version, acknowledgedThrough: body.points?.at(-1)?.sequence || 0 };
  }
  const match = /^\/api\/jobs\/([^/]+)\/(.+)$/.exec(path);
  if (!match) return {};
  const job = s.jobs.find((j) => j.key === match[1]);
  if (!job) throw Error('This fixture job is no longer open.');
  const action = match[2];
  if (action === 'comment') { s.comments.push({ key: job.key, ...body }); return {}; }
  if (action === 'attachments') { job.photos++; return { attachment: { id: 'fixture-photo-' + job.photos, filename: body.filename } }; }
  if (action === 'transitions') return { transitions: [{ id: '41', name: 'Complete visit', toStatus: 'Done', toCategory: 'done', fields: [{ id: 'work', name: 'Work summary', kind: 'text', required: true, value: null }], checks: { photos: { arrived: job.status === 'In Progress', have: job.photos, need: 1 }, forms: { items: job.forms } } }, { id: '31', name: 'Continue work', toStatus: 'In Progress', toCategory: 'indeterminate', fields: [] }] };
  if (action === 'transition') {
    if (body.transitionId === '41') { if (!job.photos || job.forms.some((f) => !f.submitted) || !body.fields?.work) throw Error('Finish the fixture checklist, attach a photo and fill Work summary.'); s.jobs = s.jobs.filter((j) => j !== job); s.done.push({ key: job.key, summary: job.summary, doneAt: now() }); }
    else job.status = 'In Progress';
    s.version++; return { closed: body.transitionId === '41' };
  }
  if (action === 'arrive') { job.status = 'In Progress'; s.version++; return { arrivedAt: now() }; }
  if (action === 'forms') { const form = { id: 'extra', name: 'Fixture extra checklist', submitted: false, answers: {} }; job.forms.push(form); return { formId: form.id }; }
  if (action.startsWith('forms/')) {
    const form = job.forms.find((f) => f.id === action.split('/')[1]);
    if (!form) throw Error('Fixture form not found.');
    if (method === 'POST') { form.answers = body.answers; form.submitted = !!body.submit; return {}; }
    return { form: { ...form, questions: [{ id: 'condition', label: 'Equipment condition', kind: 'text', required: true, value: form.answers.condition ?? null }] } };
  }
  return {};
}
function bootstrap(base, native, reset) {
  return `<script>(function(){
    if (${reset}) localStorage.clear();
    const base=${JSON.stringify(base)}, native=${native};
    const fix=()=>({coords:{latitude:12.9716,longitude:77.5946,accuracy:5,speed:0},timestamp:Date.now()});
    Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(ok){setTimeout(()=>ok(fix()),25)},watchPosition(ok){return setInterval(()=>ok(fix()),1000)},clearWatch(id){clearInterval(id)}}});
    if (!native) return;
    async function request(path,method='GET',body){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body||{})});return {status:r.status,body:await r.json()};}
    window.FieldTripNative={postMessage(raw){const m=JSON.parse(raw);(async()=>{
      if(m.command==='session')return {version:1,signedIn:(await request('/api/fixture/session')).body.signedIn};
      if(m.command==='location')return {latitude:12.9716,longitude:77.5946,accuracy:5,recordedAt:new Date().toISOString(),isMock:false};
      if(m.command==='api')return request(m.args.path,m.args.method,m.args.body);
      if(m.command==='signIn'){await request('/api/fixture/signin','POST');location.reload();return {};}
      if(m.command==='signOut'){const r=await request('/api/signout','POST');if(r.status!==200)throw Error(r.body.error);return {};}
      const commands={tripStatus:'',tripStart:'/start',tripEnd:'/end',tripResume:'/resume'};
      if(m.command in commands){const r=await request('/api/mobile/trip'+commands[m.command],m.command==='tripStatus'?'GET':'POST',{...m.args,operationId:crypto.randomUUID(),reading:{latitude:12.9716,longitude:77.5946,accuracy:5,recordedAt:new Date().toISOString()}});if(r.status!==200)throw Error(r.body.error);return r.body;}
      return {};
    })().then(result=>this.onmessage?.({data:JSON.stringify({id:m.id,result})}),error=>this.onmessage?.({data:JSON.stringify({id:m.id,error:error.message})}));}};
  })();</script>`;
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:' + port), base = /^\/(browser|native)/.exec(url.pathname)?.[0];
  if (!base) { res.writeHead(302, { Location: '/browser' }); return res.end(); }
  if (!states.has(base) || url.searchParams.has('reset')) states.set(base, fresh());
  const s = states.get(base), path = url.pathname.slice(base.length);
  if (path === '/auth/start') { s.signedIn = true; res.writeHead(302, { Location: base + '#t=' + token + '&n=' + encodeURIComponent(url.searchParams.get('n')) }); return res.end(); }
  if (path === '') {
    if (base === '/native' && url.searchParams.has('reset')) s.signedIn = true;
    const page = TECHNICIAN_PAGE_HTML.replace('<script>', bootstrap(base, base === '/native', url.searchParams.has('reset')) + '<script>').replace('<title>Field jobs</title>', '<title>LOCAL FIXTURE — Field Trip</title>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(page);
  }
  if (path === '/sw.js') { res.writeHead(404); return res.end(); }
  let raw = ''; for await (const chunk of req) raw += chunk;
  try { const body = raw ? JSON.parse(raw) : {}; const result = api(s, path, req.method, body, url); res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(result)); }
  catch (error) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: error.message })); }
});
server.listen(port, '127.0.0.1', () => console.log(`Local fixture: http://127.0.0.1:${port}/browser?reset=1 and /native?reset=1`));
