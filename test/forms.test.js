import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildFormAnswers, describeForm, isSubmitted } from '../src/lib/forms.js';

// Part of the FV "On-site completion checklist" design, as Jira stores it
// (read 2026-12-05), with the layout in a different order than the ids.
const YES_NO = [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }];
const CHECKLIST = {
  id: 'form-uuid',
  design: {
    settings: { name: 'On-site completion checklist', submit: { lock: true } },
    questions: {
      1: { type: 'cs', label: 'Safety check done before starting work', validation: { rq: true }, choices: YES_NO },
      2: { type: 'ts', label: 'Fault diagnosed', validation: { rq: true } },
      3: { type: 'pg', label: 'Work performed', validation: { rq: true } },
      10: { type: 'pg', label: 'Follow-up details', validation: { rq: false } },
      11: { type: 'us', label: 'Supervisor', validation: { rq: false } }
    },
    layout: [{
      version: 1,
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Fill in on site.' }] },
        { type: 'extension', attrs: { extensionKey: 'question', parameters: { id: 2 } } },
        { type: 'extension', attrs: { extensionKey: 'question', parameters: { id: 1 } } },
        { type: 'extension', attrs: { extensionKey: 'question', parameters: { id: 3 } } },
        { type: 'extension', attrs: { extensionKey: 'question', parameters: { id: 10 } } }
      ]
    }]
  },
  state: { status: 'o', answers: { 2: { text: 'Capacitor failed' } } }
};

describe('describing a form', () => {
  const form = describeForm(CHECKLIST);

  test('lists questions in layout order, then any not in the layout', () => {
    assert.deepEqual(form.questions.map((q) => q.id), ['2', '1', '3', '10', '11']);
  });

  test('maps types, required flags, choices and saved answers', () => {
    const [fault, safety] = form.questions;
    assert.deepEqual(fault, { id: '2', label: 'Fault diagnosed', description: '', kind: 'text', required: true, value: 'Capacitor failed' });
    assert.equal(safety.kind, 'single');
    assert.deepEqual(safety.choices, YES_NO);
    assert.equal(form.questions[4].kind, 'unsupported');
    assert.equal(form.name, 'On-site completion checklist');
    assert.equal(form.submitted, false);
  });

  test('knows a submitted form', () => {
    assert.equal(isSubmitted({ state: { status: 's' } }), true);
    assert.equal(isSubmitted({ state: { status: 'l' } }), true);
    assert.equal(isSubmitted({ submitted: false }), false);
  });
});

describe('building answers', () => {
  const { questions } = describeForm(CHECKLIST);

  test('turns page answers into the Forms API format', () => {
    assert.deepEqual(buildFormAnswers(questions, { 1: '1', 2: ' Capacitor failed ', 3: 'Replaced it', 10: '' }), {
      ok: true,
      answers: { 1: { choices: ['1'] }, 2: { text: 'Capacitor failed' }, 3: { text: 'Replaced it' } }
    });
  });

  test('names the first required question left empty when submitting', () => {
    assert.deepEqual(buildFormAnswers(questions, { 2: 'x' }), { ok: false, error: 'Answer "Safety check done before starting work" and 1 more.' });
  });

  test('a draft may leave required questions empty', () => {
    assert.deepEqual(buildFormAnswers(questions, { 2: 'x' }, { requireAll: false }), { ok: true, answers: { 2: { text: 'x' } } });
  });

  test('refuses an unknown choice', () => {
    assert.equal(buildFormAnswers(questions, { 1: '9', 2: 'x', 3: 'y' }).ok, false);
  });

  test('dates, times and numbers', () => {
    const qs = [
      { id: 'a', label: 'Day', kind: 'date', required: true, value: null },
      { id: 'b', label: 'When', kind: 'datetime', required: false, value: null },
      { id: 'c', label: 'Count', kind: 'number', required: false, value: null }
    ];
    assert.deepEqual(buildFormAnswers(qs, { a: '2026-12-05', b: '2026-12-05T10:30', c: '3' }).answers, {
      a: { date: '2026-12-05' }, b: { date: '2026-12-05', time: '10:30' }, c: { text: '3' }
    });
    assert.equal(buildFormAnswers(qs, { a: '2026-12-05', c: 'three' }).ok, false);
  });
});
