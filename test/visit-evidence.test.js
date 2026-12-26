// What the audit trail gives the Auditor beyond the eight answers
// (src/lib/visit-evidence.js): attachments, every other filled field, forms,
// comments, SLA clocks and who changed what.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trailAnswer } from '../src/lib/rovo-answers.js';
import { attachmentFacts, changeFacts, commentFacts, formFacts, otherFields, slaClockFacts } from '../src/lib/visit-evidence.js';

const times = {
  tripStartedAt: '2026-12-08T10:00:00.000+0530', tripEndedAt: '2026-12-08T10:30:00.000+0530',
  visitCompletedAt: '2026-12-08T11:00:00.000+0530', closedAt: '2026-12-08T12:00:00.000+0530'
};
const doc = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const file = (created, extra = {}) => ({ filename: 'a.jpg', mimeType: 'image/jpeg', size: 2048, created, author: { displayName: 'Tech One', accountId: 'acc-1' }, content: 'https://x.test/1', ...extra });

test('attachments: name, type, size, who, when and at which stage, oldest first; no link or account id', () => {
  const at = (clock) => `2026-12-08T${clock}:00.000+0530`;
  const facts = attachmentFacts(['12:30', '09:00', '10:10', '10:30', '11:30'].map((clock) => file(at(clock))), times);
  assert.deepEqual(facts.map((f) => f.stage), ['before the trip', 'on the way', 'on site', 'after completion', 'after closing']);
  assert.deepEqual(facts[0], { name: 'a.jpg', type: 'image/jpeg', sizeKb: 2, addedBy: 'Tech One', addedAt: at('09:00'), stage: 'before the trip', contents: 'not read' });
  assert.doesNotMatch(JSON.stringify(facts), /acc-1|https/);
  const [log] = attachmentFacts([file(at('10:30'), { text: 'Fault E5 at 12.958823, 77.651717' })], times);
  assert.equal(log.contents, 'Fault E5 at [location]');
});

test('attachments: a stage that cannot be told is null, never guessed', () => {
  assert.equal(attachmentFacts([file('2026-12-08T10:45:00.000+0530')], { ...times, tripEndedAt: null })[0].stage, null);
  assert.equal(attachmentFacts([file(null)], times)[0].stage, null);
  assert.equal(attachmentFacts([file(times.tripStartedAt)], {})[0].stage, 'before the trip');
  assert.deepEqual(attachmentFacts(undefined, times), []);
});

test('other fields: every filled field by its name; known ones, places, SLAs and app data left out', () => {
  const issue = {
    names: { customfield_1: 'Asset Serial', customfield_2: 'Site Coordinates', customfield_3: 'Work Summary', customfield_4: 'Time to arrive', customfield_5: 'App data', customfield_6: 'Notes', customfield_7: 'Rank', customfield_8: 'Site Address', customfield_9: 'Parts', customfield_10: 'Count', priority: 'Priority', description: 'Description', project: 'Project' },
    fields: {
      customfield_1: 'SN-9', customfield_2: '12.9, 77.6', customfield_3: 'known', customfield_4: { name: 'T', completedCycles: [] }, customfield_5: { a: 1 },
      customfield_6: doc('Meet at 12.958823, 77.651717 gate'), customfield_7: '0|i0', customfield_8: '1 Example Road', customfield_9: [{ value: 'Gasket' }, { value: 'Hose' }], customfield_10: 0,
      customfield_11: null, priority: { name: 'High' }, description: doc('No cooling'), project: { name: 'P' }
    }
  };
  const { fields, placesLeftOut } = otherFields(issue, ['customfield_3']);
  assert.deepEqual(fields, { 'Asset Serial': 'SN-9', Notes: 'Meet at [location] gate', Parts: 'Gasket, Hose', Count: 0, Priority: 'High', Description: 'No cooling' });
  assert.deepEqual(placesLeftOut, ['Site Coordinates', 'Site Address']);
  assert.deepEqual(otherFields({}, []), { fields: {}, placesLeftOut: [] });
});

test('SLA clocks: each one with its state', () => {
  const clocks = slaClockFacts({ customfield_4: { name: 'Time to arrive', completedCycles: [{ breached: true }] }, customfield_1: 'x' });
  assert.deepEqual(clocks.map(({ name, state }) => ({ name, state })), [{ name: 'Time to arrive', state: 'missed' }]);
});

test('forms: each question with its answer in words; places left out, unreadable kinds said', () => {
  const form = { id: '1', state: { status: 's', answers: { 1: { choices: ['2'] }, 2: { text: 'Road 1' }, 4: { choices: ['1', '2'] } } }, design: { settings: { name: 'Checklist' }, questions: {
    1: { type: 'cs', label: 'Left safe?', choices: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }] }, 2: { type: 'tl', label: 'Site Address' }, 3: { type: 'ts', label: 'Follow-up' }, 4: { type: 'cm', label: 'Done', choices: [{ id: '1', label: 'A' }, { id: '2', label: 'B' }] }, 5: { type: 'us', label: 'Person' } } } };
  assert.deepEqual(formFacts([form]), [{ name: 'Checklist', submitted: true, answers: [
    { question: 'Left safe?', answer: 'No' }, { question: 'Follow-up', answer: null }, { question: 'Done', answer: 'A, B' }, { question: 'Person', answer: null, notRead: true }] }]);
});

test('comments: who, when, internal or public, text without coordinates; newest 20, total said', () => {
  const comments = Array.from({ length: 25 }, (_, i) => ({ created: `2026-12-08T10:${10 + i}:00.000+0530`, author: { displayName: 'Agent' }, jsdPublic: i % 2 === 0, body: doc(`c${i} 12.958823,77.651717`) }));
  const facts = commentFacts({ comments, total: 40 });
  assert.equal(facts.total, 40);
  assert.equal(facts.latest.length, 20);
  assert.deepEqual(facts.latest.at(-1), { at: comments[24].created, by: 'Agent', public: true, text: 'c24 [location]' });
  assert.deepEqual(commentFacts(undefined), { total: 0, latest: [] });
});

test('changes: status moves with from and to, other edits by field name only, oldest first; none read is null', () => {
  const histories = [
    { created: '2026-12-08T11:00:00.000+0530', author: { displayName: 'B' }, items: [{ field: 'Site Coordinates', toString: '12.9,77.6' }, { field: 'Rank' }] },
    { created: '2026-12-08T10:00:00.000+0530', author: { displayName: 'A' }, items: [{ field: 'status', fromString: 'Open', toString: 'Assigned' }] }
  ];
  assert.deepEqual(changeFacts(histories), [
    { at: histories[1].created, by: 'A', field: 'status', from: 'Open', to: 'Assigned' },
    { at: histories[0].created, by: 'B', field: 'Site Coordinates' }
  ]);
  assert.equal(changeFacts(null), null);
});

test('trailAnswer carries the evidence, and says photos were not looked at', () => {
  const issue = { key: 'FV-1', names: { customfield_1: 'Asset Serial' }, fields: { customfield_1: 'SN-9', attachment: [file('2026-12-08T10:45:00.000+0530')] } };
  const { evidence } = trailAnswer({ issue, space: { visit: { fields: {} } }, forms: { error: 'Jira answered 403 reading the forms.' } });
  assert.equal(evidence.attachments.length, 1);
  assert.equal(evidence.attachments[0].contents, 'not read');
  assert.deepEqual(evidence.otherFields, { 'Asset Serial': 'SN-9' });
  assert.deepEqual(evidence.forms, []);
  assert.match(evidence.formsError, /403/);
});

test('the Auditor reads between the lines from evidence, as questions to check, and never describes a photo', () => {
  const prompt = readFileSync(new URL('../rovo/auditor-prompt.md', import.meta.url), 'utf8');
  for (const name of ['attachments', 'otherFields', 'forms', 'comments', 'changes', 'slaClocks']) assert.match(prompt, new RegExp(`\`${name}\``), name);
  const part = prompt.slice(prompt.indexOf('# Between the lines'), prompt.indexOf('# How to answer'));
  assert.match(part, /at least two/i);
  assert.match(prompt, /never describe what a photo shows/i);
});

// Live on FV-10, 24 Dec: with the checklist in evidence, Rovo gave the empty
// proof time as the completion time.
test('trailAnswer names every time that is empty, and the Auditor may not fill one from evidence', () => {
  const space = { visit: { fields: { visitCompletedAt: 'customfield_1', proofSubmittedAt: 'customfield_2' } } };
  const trail = trailAnswer({ issue: { key: 'FV-1', fields: { customfield_1: times.visitCompletedAt } }, space });
  assert.ok(trail.emptyTimes.includes('proofSubmittedAt') && trail.emptyTimes.includes('closedAt'));
  assert.ok(!trail.emptyTimes.includes('visitCompletedAt'));
  const prompt = readFileSync(new URL('../rovo/auditor-prompt.md', import.meta.url), 'utf8');
  assert.match(prompt, /`emptyTimes`[^\n]*never fill/i);
});
