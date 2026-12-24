// The pin's part of the issue panel (static/hello-world/src/FieldTripPanel.js),
// really rendered, with a made-up server. Needs the Custom UI's own packages
// (npm install in static/hello-world, which every build does); skipped where
// they are not installed.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const ui = createRequire(new URL('../static/hello-world/package.json', import.meta.url));
const NEEDED = ['react', 'react-dom', 'react-dom/test-utils', 'jsdom', '@babel/core', '@babel/preset-env', '@babel/preset-react'];
const missing = NEEDED.filter((name) => { try { ui.resolve(name); return false; } catch { return true; } });
const skip = missing.length ? `not installed: ${missing.join(', ')}` : false;

const REFUSED = 'The address has changed. Check it, then try again.';
const pinOf = (more = {}) => ({
  text: 'The maps could not be reached.', isWarning: true, canRetry: true, canConfirm: true,
  revision: 'r1', runId: 'run-1', coordinates: '12.500000, 77.500000', ...more
});

/** React on a DOM, one for this file: React looks for both when it is loaded. */
function load() {
  const { JSDOM } = ui('jsdom');
  const { window } = new JSDOM('<!doctype html>', { pretendToBeVisual: true });
  Object.assign(globalThis, { window, document: window.document });
  // React would keep one open, and this process with it.
  delete globalThis.MessageChannel;
  after(() => window.close());
  return { React: ui('react'), ReactDOM: ui('react-dom'), act: ui('react-dom/test-utils').act };
}
const page = skip ? null : load();

/** The panel on the page, answering from `server`. */
async function panel(t, server) {
  const { React, ReactDOM, act } = page;
  const root = document.body.appendChild(document.createElement('div'));
  t.after(() => { ReactDOM.unmountComponentAtNode(root); root.remove(); });

  const calls = [];
  let changed;
  const nothing = () => null;
  const modules = {
    react: React,
    '@forge/bridge': {
      events: { on: async (name, callback) => {
        assert.equal(name, 'JIRA_ISSUE_CHANGED');
        changed = callback;
        return { unsubscribe: () => { changed = null; } };
      } },
      invoke: async (name, payload) => { calls.push([name, payload]); return server[name]?.(payload) ?? { success: true, mode: 'none' }; },
      rovo: { isEnabled: async () => false }, router: {}, view: {}
    },
    './App': { Avatar: nothing }, './Manager': { AssignBar: nothing, StateIcon: nothing }, './LiveTrip': { __esModule: true, default: nothing },
    './pinWords': { PRECISION_TEXT: { area: 'an area' }, EXACT_PIN_HINT: 'hint' }, './RovoBoard': { RovoPicks: nothing },
    './rovoRows': {}, './useRovoRun': { useRovoRun: () => ({}) }, './agentPrompts.generated': {}, './RovoBoard.css': {}
  };
  const { code } = ui('@babel/core').transformSync(readFileSync(new URL('../static/hello-world/src/FieldTripPanel.js', import.meta.url), 'utf8'), {
    babelrc: false, configFile: false,
    presets: [[ui.resolve('@babel/preset-env'), { targets: { node: 'current' }, modules: 'commonjs' }], ui.resolve('@babel/preset-react')]
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)((name) => {
    assert.ok(name in modules, `the panel imports ${name}: give this test one`);
    return modules[name];
  }, module, module.exports);

  await act(async () => { ReactDOM.render(React.createElement(module.exports.default), root); });
  const button = (label) => [...root.querySelectorAll('button')].find((one) => one.textContent === label);
  return {
    calls,
    edit: () => act(async () => { await changed({ changes: [{ changeType: 'updated' }] }); }),
    text: () => root.textContent,
    alerts: () => [...root.querySelectorAll('[role=alert]')].map((one) => one.textContent),
    button,
    click: (label) => act(async () => { button(label).click(); }),
    show: () => act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); })
  };
}

test('a native Jira edit refreshes the pin and En Route shows the lock without another editor', { skip }, async (t) => {
  let result = { success: true, pin: pinOf() };
  const w = await panel(t, { getSitePin: () => result });
  assert.ok(!w.button('Confirm pin'));
  result = { success: true, pin: pinOf({ text: 'Exact pin · Set in Jira', canRetry: false }) };
  await w.edit();
  assert.match(w.text(), /Set in Jira/);
  result = { success: true, locked: true, precision: 'exact' };
  await w.edit();
  assert.match(w.text(), /locked.*En Route/);
});

test('the reason of a refusal stays although the pin it was about is replaced', { skip }, async (t) => {
  for (const [label, action] of [['Retry lookup', 'retryPinLookup']]) {
    for (const changed of [{ revision: 'r2', runId: 'run-2', coordinates: null }, { runId: 'run-2' }, { coordinates: '12.600000, 77.600000' }, {}]) {
      let pin = pinOf();
      const w = await panel(t, {
        getSitePin: () => ({ success: true, precision: null, locked: false, pin }),
        [action]: () => { pin = pinOf({ text: 'Checking the customer address…', ...changed }); return { success: false, message: REFUSED }; }
      });
      assert.deepEqual(w.alerts(), []);
      assert.ok(!w.button('Confirm pin'));
      await w.click(label);
      assert.match(w.text(), /Checking the customer address/, 'the pin as it is now');
      assert.deepEqual(w.alerts(), [REFUSED], `${label} ${JSON.stringify(changed)}`);
      await w.show();
      assert.deepEqual(w.alerts(), [REFUSED], 'coming back to the tab is no answer to it');
    }
  }
});

test('the reason goes with the next action, and does not come back after a success', { skip }, async (t) => {
  let pin = pinOf();
  let answer = { success: false, message: REFUSED };
  let release;
  const w = await panel(t, {
    getSitePin: () => ({ success: true, precision: null, locked: false, pin }),
    retryPinLookup: async () => {
      if (answer.success) await new Promise((resolve) => { release = resolve; });
      pin = pinOf({ runId: 'run-2' });
      return answer;
    }
  });
  await w.click('Retry lookup');
  assert.deepEqual(w.alerts(), [REFUSED]);
  answer = { success: true };
  await w.click('Retry lookup');
  assert.deepEqual([w.alerts(), w.button('Retry lookup').disabled], [[], true], 'while it is asked');
  release();
  await w.show();
  assert.deepEqual([w.alerts(), w.button('Retry lookup').disabled], [[], false]);
  assert.deepEqual(w.calls.filter(([name]) => name === 'retryPinLookup').map(([, payload]) => payload), [{ revision: 'r1', runId: 'run-1' }, { revision: 'r1', runId: 'run-2' }]);
});

test('the reason is told also when the trip has started and the pin can no longer be set', { skip }, async (t) => {
  for (const [precision, note] of [['exact', false], [null, false], ['area', true]]) {
    let answer = { success: true, precision: null, locked: false, pin: pinOf() };
    const w = await panel(t, {
      getSitePin: () => answer,
      retryPinLookup: () => { answer = { success: true, precision, locked: true }; throw new Error('The trip has started.'); }
    });
    await w.click('Retry lookup');
    assert.deepEqual([w.alerts(), w.button('Retry lookup')], [['The trip has started.'], undefined]);
    assert.equal(/Approximate pin/.test(w.text()), note);
  }
});

test('an older visit shows what it always did', { skip }, async (t) => {
  const w = await panel(t, { getSitePin: () => ({ success: true, precision: 'area', locked: false }) });
  assert.deepEqual([/Approximate pin/.test(w.text()), w.alerts(), w.calls.filter(([name]) => name === 'getSitePin').length], [true, [], 1]);
  const exact = await panel(t, { getSitePin: () => ({ success: true, precision: 'exact', locked: false }) });
  assert.equal(exact.text(), '');
});
