import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './fake-page.js';

const TOKEN = 't'.repeat(43);
const ORDERS = [{ value: 'best', label: 'Best trip', distance: true }, { value: 'round', label: 'Round trip', distance: true }, { value: 'priority', label: 'Priority' }];
const ME = { displayName: 'Asha', jobOrder: 'priority', jobOrders: ORDERS, jobsVersion: 1, places: [], onDuty: true };
const JOB = { key: 'FV-1', summary: 'Repair fridge', address: '1 MG Road', latitude: 12.97, longitude: 77.6, status: 'In progress', slas: [], priority: 'High' };
const TRANSITION = { id: '31', name: 'Continue work', toStatus: 'In Progress', toCategory: 'indeterminate', fields: [] };
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const all = (node, predicate = () => true) => [node, ...node.children.flatMap((child) => all(child, predicate))].filter(predicate);
const button = (page, text, root = 'sheetContent') => all(page.byId(root), (node) => node.tagName === 'button' && node.textContent === text)[0];
async function flush(page) { for (let i = 0; i < 12; i++) await page.settle(); }
function create(mode, handler = () => undefined, { me = ME, geolocation, fileReader } = {}) {
  const calls = [];
  const respond = async (path, method, body) => {
    calls.push({ path, method, body });
    const controlled = handler(path, method, body);
    if (controlled !== undefined) return await controlled;
    if (path === '/api/me') return { body: me };
    if (path.includes('/transitions')) return { body: { transitions: [TRANSITION] } };
    if (path.startsWith('/api/jobs')) return { body: { jobs: [JOB], order: new URL('https://a' + path).searchParams.get('order') || me.jobOrder, version: 1, currentJob: { key: JOB.key }, planning: path.includes('facts=1') } };
    return { body: {} };
  };
  const page = openPage({
    storage: { fs_session: TOKEN }, geolocation, fileReader,
    ...(mode === 'native' ? { native: async (command, args) => {
      if (command === 'session') return { version: 1, signedIn: true };
      if (command === 'tripStatus') return { trip: null };
      if (command === 'location') return geolocation ? new Promise((resolve, reject) => geolocation.getCurrentPosition((position) => resolve({ ...position.coords, recordedAt: new Date(position.timestamp).toISOString() }), reject)) : {};
      if (command === 'api') { const response = await respond(args.path, args.method, args.body); return { status: response.status || 200, body: response.body }; }
      return {};
    } } : { respond: (url, init) => respond(url.replace('https://app.example/x1/tok', ''), init.method, init.body ? JSON.parse(init.body) : null) })
  });
  return Object.assign(page, { calls });
}
function choose(page, order) { page.byId('order').value = order; page.byId('order').listeners.change[0](); }
function dismiss(page) { page.keydown('Escape'); }
function openNote(page) { button(page, 'Add note', 'jobs').onclick(); }

for (const mode of ['browser', 'native']) {
  test(`${mode}: refresh asks for fresh facts while GPS waits and coalesces repeated taps`, async () => {
    let fix;
    const page = create(mode, () => undefined, { me: { ...ME, jobOrder: 'best' }, geolocation: { getCurrentPosition(success) { fix = success; }, watchPosition() { return 1; } } });
    await flush(page);
    const before = page.calls.length;
    page.byId('refresh').listeners.click[0]();
    page.byId('refresh').listeners.click[0]();
    await flush(page);
    const facts = page.calls.slice(before).filter((call) => call.path.startsWith('/api/jobs') && call.path.includes('facts=1'));
    assert.equal(facts.length, 1);
    assert.equal(page.byId('refresh').disabled, true);
    assert.match(page.byId('dayCrumb').textContent, /calculating|updating/i);
    fix({ coords: { latitude: 12.9, longitude: 77.5, accuracy: 5 }, timestamp: Date.now() });
    await flush(page);
    assert.equal(page.byId('refresh').disabled, false);
    assert.ok(page.calls.slice(before).some((call) => call.path.includes('lat=12.9') && !call.path.includes('facts=1')));
  });

  test(`${mode}: choosing distance invalidates a previous job reply before GPS answers`, async () => {
    let hold = false, fix;
    const older = defer();
    const page = create(mode, (path) => hold && path.startsWith('/api/jobs') && !path.includes('facts=1') ? older.promise : undefined,
      { geolocation: { getCurrentPosition(success) { fix = success; }, watchPosition() { return 1; } } });
    await flush(page);
    hold = true;
    page.byId('refresh').listeners.click[0]();
    await flush(page);
    choose(page, 'distance');
    await flush(page);
    older.resolve({ body: { jobs: [{ ...JOB, summary: 'OLD RESPONSE' }], order: 'priority' } });
    await flush(page);
    assert.equal(page.byId('order').value, 'distance');
    assert.doesNotMatch(page.byId('jobs').textContent, /OLD RESPONSE/);
    hold = false;
    fix({ coords: { latitude: 12.9, longitude: 77.5, accuracy: 5 }, timestamp: Date.now() });
    await flush(page);
    assert.ok(page.calls.at(-1).path.includes('order=best'));
  });

  test(`${mode}: a stale transition screen success or error cannot replace a newer note sheet`, async () => {
    for (const fail of [false, true]) {
      const response = defer();
      const page = create(mode, (path) => path.endsWith('/transitions') ? response.promise : undefined);
      await flush(page);
      button(page, 'Update status', 'jobs').onclick();
      dismiss(page); openNote(page);
      if (fail) response.resolve({ status: 503, body: { error: 'OLD SCREEN ERROR' } });
      else response.resolve({ body: { transitions: [TRANSITION] } });
      await flush(page);
      assert.ok(button(page, 'Add note to FV-1'));
      assert.doesNotMatch(page.byId('sheetText').textContent, /OLD SCREEN ERROR/);
      assert.equal(button(page, 'Save status'), undefined);
    }
  });

  test(`${mode}: a late note submission cannot close the next sheet and double taps submit once`, async () => {
    const saved = defer();
    const page = create(mode, (path) => path.endsWith('/comment') ? saved.promise : undefined);
    await flush(page); openNote(page);
    all(page.byId('sheetContent'), (node) => node.tagName === 'textarea')[0].value = 'Completed inspection';
    const save = button(page, 'Add note to FV-1'); save.onclick(); save.onclick();
    dismiss(page); openNote(page);
    saved.resolve({ body: {} }); await flush(page);
    assert.equal(page.calls.filter((call) => call.path.endsWith('/comment')).length, 1);
    assert.equal(page.byId('sheet').classList.contains('hidden'), false);
    assert.ok(button(page, 'Add note to FV-1'));
  });

  test(`${mode}: modal traps both Tab directions, makes background inert and returns focus`, async () => {
    const page = create(mode); await flush(page);
    const trigger = button(page, 'Add note', 'jobs'); trigger.focus(); trigger.onclick();
    const controls = all(page.byId('sheetContent'), (node) => ['button', 'input', 'textarea', 'select', 'a'].includes(node.tagName) && !node.disabled);
    assert.equal(page.byId('appContent').inert, true);
    assert.equal(page.document.activeElement, controls[0]);
    controls.at(-1).focus(); assert.equal(page.keydown('Tab').prevented, true);
    assert.equal(page.document.activeElement, controls[0]);
    assert.equal(page.keydown('Tab', true).prevented, true);
    assert.equal(page.document.activeElement, controls.at(-1));
    dismiss(page);
    assert.equal(page.byId('appContent').inert, false);
    assert.equal(page.document.activeElement, trigger);
  });

  test(`${mode}: delayed startup me and jobs cannot revive a signed-out session`, async () => {
    const me = defer(), jobs = defer();
    const page = create(mode, (path) => path === '/api/me' ? me.promise : path.startsWith('/api/jobs') ? jobs.promise : undefined);
    await flush(page);
    page.byId('signOut').listeners.click[0](); await flush(page);
    me.resolve({ body: ME }); jobs.resolve({ body: { jobs: [JOB], order: 'best' } }); await flush(page);
    assert.equal(page.byId('signedIn').classList.contains('hidden'), true);
    assert.equal(page.localStorage.getItem('fs_saved_day'), null);
    assert.equal(page.byId('who').textContent, '');
  });
}

test('browser: deadline aborts a hung mutation, restores its button and never repeats the write', async () => {
  const page = create('browser', (path) => path.endsWith('/comment') ? new Promise(() => {}) : undefined);
  await flush(page); openNote(page);
  all(page.byId('sheetContent'), (node) => node.tagName === 'textarea')[0].value = 'Inspection';
  const save = button(page, 'Add note to FV-1'); save.onclick(); await flush(page);
  page.runTimers(30000); await flush(page);
  assert.equal(save.disabled, false);
  assert.match(page.byId('sheetText').textContent, /timed out|too long/i);
  const writes = page.requests.filter((request) => request.url.endsWith('/comment'));
  assert.equal(writes.length, 1); assert.equal(writes[0].signal.aborted, true);
});

test('browser: safe GET respects one short Retry-After and preserves meaningful throttling errors', async () => {
  let count = 0;
  const page = create('browser', (path) => path.endsWith('/transitions') ? (++count === 1 ? { status: 429, headers: { 'Retry-After': '1' }, body: { error: 'Busy in Jira', retryAfter: 1 } } : { body: { transitions: [TRANSITION] } }) : undefined);
  await flush(page); button(page, 'Update status', 'jobs').onclick(); await flush(page);
  assert.equal(count, 1); page.runTimers(1000); await flush(page);
  assert.equal(count, 2); assert.ok(button(page, 'Save status'));
});

for (const mode of ['browser', 'native']) {
  test(`${mode}: facts for an uncalculated distance plan show fresh jobs without rank, ETA or a suggested next action`, async () => {
    const page = create(mode, (path) => path.startsWith('/api/jobs') ? { body: { jobs: [{ ...JOB, status: 'Assigned', distanceKm: null, etaMinutes: null }, { ...JOB, key: 'FV-2', summary: 'Second fresh job' }], order: 'best', planning: true, version: 4, trip: null } } : undefined,
      { me: { ...ME, jobOrder: 'best' }, geolocation: { getCurrentPosition() {}, watchPosition() { return 1; } } });
    await flush(page);
    assert.match(page.byId('jobs').textContent, /FV-1/); assert.match(page.byId('jobs').textContent, /FV-2/);
    assert.doesNotMatch(page.byId('jobs').textContent, /#1|#2|km|min|Start trip|arrived/);
    assert.equal(button(page, 'Complete job', 'jobs'), undefined);
    assert.equal(page.byId('captionLeft').textContent, '');
  });

  test(`${mode}: stale form load, submit and draft save never replace or close a newer sheet`, async () => {
    for (const action of ['load', 'submit', 'draft']) {
      for (const fail of [false, true]) {
        const response = defer();
        const page = create(mode, (path, method) => {
          if (path.endsWith('/transitions')) return { body: { transitions: [{ ...TRANSITION, checks: { forms: { items: [{ id: 'f1', name: 'Checklist' }] } } }] } };
          if (path.endsWith('/forms/f1')) return action === 'load' || method === 'POST' ? response.promise : { body: { form: { name: 'Checklist', questions: [] } } };
          if (path.endsWith('/transition')) return response.promise;
        });
        await flush(page); button(page, 'Update status', 'jobs').onclick(); await flush(page);
        if (action === 'draft') {
          button(page, 'Fill in').onclick(); await flush(page);
          button(page, 'Save draft').onclick();
        } else {
          button(page, 'Fill in').onclick(); await flush(page);
          if (action === 'submit') { button(page, 'Submit form').onclick(); button(page, 'Submit form').onclick(); }
        }
        dismiss(page); openNote(page);
        response.resolve(fail ? { status: 400, body: { error: 'OLD FORM ERROR' } } : { body: { form: { name: 'Old checklist', questions: [] } } });
        await flush(page);
        assert.ok(button(page, 'Add note to FV-1'));
        assert.doesNotMatch(page.byId('sheetText').textContent, /OLD FORM ERROR/);
        if (action !== 'load') assert.equal(page.calls.filter((call) => call.path.endsWith('/forms/f1') && call.method === 'POST').length, 1);
      }
    }
  });

  test(`${mode}: an attachment batch starts once and cannot upload more files after its sheet closes`, async () => {
    const readers = [];
    class Reader { constructor() { readers.push(this); } readAsDataURL() {} }
    const attached = defer();
    const page = create(mode, (path) => {
      if (path.endsWith('/transitions')) return { body: { transitions: [{ ...TRANSITION, fields: [{ id: 'attachment', name: 'Files', kind: 'attachment' }] }] } };
      if (path.endsWith('/attachments')) return attached.promise;
    }, { fileReader: Reader });
    await flush(page); button(page, 'Update status', 'jobs').onclick(); await flush(page);
    const picker = all(page.byId('sheetContent'), (node) => node.type === 'file')[0];
    const pick = () => { picker.files = [{ name: 'proof.pdf', type: 'application/pdf', size: 8 }]; picker.onchange(); };
    pick(); pick();
    assert.equal(readers.length, 1);
    readers[0].result = 'data:application/pdf;base64,AA=='; readers[0].onload(); await flush(page);
    assert.equal(page.calls.filter((call) => call.path.endsWith('/attachments')).length, 1);
    dismiss(page); openNote(page); attached.resolve({ body: { attachment: { filename: 'proof.pdf' } } }); await flush(page);
    assert.ok(button(page, 'Add note to FV-1'));
  });

  test(`${mode}: a failed full plan restores Refresh and stops claiming that calculation is still running`, async () => {
    const page = create(mode, (path) => path.startsWith('/api/jobs') && !path.includes('facts=1') ? { status: 503, body: { error: 'Road service busy', retryAfter: 20 } } : undefined);
    await flush(page);
    assert.equal(page.byId('refresh').disabled, false);
    assert.match(page.byId('banner').textContent, /Road service busy/);
    assert.doesNotMatch(page.byId('tripLine').textContent, /Calculating/);
    assert.match(page.byId('tripLine').textContent, /unavailable|Refresh/i);
  });

  test(`${mode}: day buttons reject repeated activation while a write is pending`, async () => {
    for (const action of ['start', 'end']) {
      const response = defer();
      const page = create(mode, (path) => path === `/api/day/${action}` ? response.promise : undefined,
        { geolocation: { getCurrentPosition(success) { success({ coords: { latitude: 12.9, longitude: 77.5, accuracy: 5 }, timestamp: Date.now() }); }, watchPosition() { return 1; } } });
      await flush(page);
      const control = page.byId(action === 'start' ? 'startDay' : 'endDay');
      control.listeners.click[0](); control.listeners.click[0](); await flush(page);
      assert.equal(page.calls.filter((call) => call.path === `/api/day/${action}`).length, 1);
      response.resolve({ body: {} }); await flush(page);
      assert.equal(control.disabled, false);
    }
  });

  test(`${mode}: dismissed saved-location requests cannot alter the next sheet`, async () => {
    const places = defer();
    const page = create(mode, (path) => path === '/api/places' ? places.promise : undefined);
    await flush(page);
    choose(page, 'distance');
    all(page.byId('tripMode'), (node) => node.tagName === 'input' && node.value === 'round')[0].onchange();
    dismiss(page); openNote(page);
    places.resolve({ body: { places: [{ id: 'office', name: 'Old office' }] } }); await flush(page);
    assert.ok(button(page, 'Add note to FV-1'));
    assert.doesNotMatch(page.byId('sheetContent').textContent, /Old office/);
  });
}

test('browser: a server refusal to sign out preserves the session and restores the button', async () => {
  const page = create('browser', (path) => path === '/api/signout' ? { status: 409, body: { error: 'End your trip first.' } } : undefined, { me: { ...ME, onDuty: false } });
  await flush(page); page.byId('signOut').listeners.click[0](); await flush(page);
  assert.equal(page.localStorage.getItem('fs_session'), TOKEN);
  assert.equal(page.byId('signedIn').classList.contains('hidden'), false);
  assert.equal(page.byId('signOut').disabled, false);
  assert.match(page.byId('banner').textContent, /End your trip first/);
});

for (const mode of ['browser', 'native']) {
  test(`${mode}: status save validates Jira fields and a late write cannot close a newer sheet`, async () => {
    const response = defer();
    const page = create(mode, (path) => {
      if (path.endsWith('/transitions')) return { body: { transitions: [{ ...TRANSITION, fields: [{ id: 'work', name: 'Work done', kind: 'text', required: true, value: null }] }] } };
      if (path.endsWith('/transition')) return response.promise;
    });
    await flush(page); button(page, 'Update status', 'jobs').onclick(); await flush(page);
    const save = button(page, 'Save status'); save.onclick();
    assert.match(page.byId('sheetText').textContent, /Work done/);
    const work = all(page.byId('sheetContent'), (node) => node.tagName === 'input' && node.type !== 'checkbox')[0];
    work.value = 'Inspected'; work.oninput(); save.onclick(); save.onclick(); await flush(page);
    assert.equal(page.calls.filter((call) => call.path.endsWith('/transition')).length, 1);
    assert.equal(page.calls.find((call) => call.path.endsWith('/transition')).body.fields.work, 'Inspected');
    dismiss(page); openNote(page); response.resolve({ body: { closed: false } }); await flush(page);
    assert.ok(button(page, 'Add note to FV-1'));
  });

  test(`${mode}: closing Save location while GPS is pending prevents a stale save and keeps the next editor`, async () => {
    let fix;
    const page = create(mode, () => undefined, { geolocation: { getCurrentPosition(success) { fix = success; }, watchPosition() { return 1; } } });
    await flush(page); page.byId('savePlace').listeners.click[0]();
    all(page.byId('sheetContent'), (node) => node.tagName === 'input' && node.type === 'text')[0].value = 'Office';
    button(page, 'Save').onclick();
    dismiss(page); openNote(page);
    fix({ coords: { latitude: 12.9, longitude: 77.5, accuracy: 5 }, timestamp: Date.now() }); await flush(page);
    assert.equal(page.calls.some((call) => call.path === '/api/places' && call.method === 'POST'), false);
    assert.ok(button(page, 'Add note to FV-1'));
  });
}

for (const mode of ['browser', 'native']) {
  test(`${mode}: focus returns to a page control when a background job update replaces the original opener`, async () => {
    const page = create(mode); await flush(page);
    const opener = button(page, 'Add note', 'jobs'); opener.focus(); opener.onclick();
    page.byId('refresh').listeners.click[0](); await flush(page);
    dismiss(page);
    assert.equal(page.document.contains(page.document.activeElement), true);
    assert.equal(page.byId('appContent').contains(page.document.activeElement), true);
  });

  test(`${mode}: Save location validates its name, saves fresh coordinates once, and reports success`, async () => {
    const page = create(mode, (path, method, body) => path === '/api/places' && method === 'POST' ? { body: { places: [{ id: 'office', name: body.name }], saved: { id: 'office', name: body.name } } } : undefined,
      { geolocation: { getCurrentPosition(success) { success({ coords: { latitude: 12.9, longitude: 77.5, accuracy: 5 }, timestamp: Date.now() }); }, watchPosition() { return 1; } } });
    await flush(page); page.byId('savePlace').listeners.click[0]();
    const save = button(page, 'Save'); save.onclick(); assert.match(page.byId('sheetText').textContent, /name first/);
    all(page.byId('sheetContent'), (node) => node.tagName === 'input' && node.type === 'text')[0].value = 'Office';
    save.onclick(); save.onclick(); await flush(page);
    const writes = page.calls.filter((call) => call.path === '/api/places' && call.method === 'POST');
    assert.equal(writes.length, 1); assert.equal(writes[0].body.latitude, 12.9);
    assert.match(page.byId('banner').textContent, /Office saved/);
    assert.equal(page.byId('sheet').classList.contains('hidden'), true);
  });
}
