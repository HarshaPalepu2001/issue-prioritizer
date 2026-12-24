// Tickets from every configured space (lib/tickets.js), the "technician in
// any space" sign-in check and the trip routes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MGTECHDEMO_SPACES as SPACES } from './fixtures/mgtechdemo-settings.js';
import { hasAddressJql, isFieldVisit, isOpenJob, isOpenVisit, jqlField, openJobsJql, spaceTicketsJql, ticketFields, toTicket } from '../src/lib/tickets.js';
import { combineSpaceAccess } from '../src/lib/oauth.js';
import { matchRoute } from '../src/lib/http.js';
import { visitFieldsToRead, visitSpacesFrom } from '../src/field-visit-config.js';
import { visitPolicy } from '../src/lib/visit-destination.js';

const DIST = SPACES[11920];
const FV = SPACES[11924];

test('one field list covers every space, without duplicates', () => {
  const fields = ticketFields(SPACES);
  assert.equal(new Set(fields).size, fields.length);
  for (const id of ['project', 'status', DIST.addressField, DIST.urgencyField, FV.addressField, FV.visit.fields.siteCoordinates, FV.visit.fields.tripStartedAt]) {
    assert.ok(fields.includes(id), id);
  }
  for (const sla of [...DIST.slaFields, ...FV.slaFields]) assert.ok(fields.includes(sla.id));
  assert.ok(!fields.includes(FV.visit.fields.customerRating), 'rule-only fields are not loaded for the job list');
});

test('JQL uses project ids and each space\'s own address field', () => {
  assert.equal(jqlField('customfield_13631'), 'cf[13631]');
  assert.throws(() => jqlField('summary'));
  assert.equal(
    hasAddressJql(SPACES),
    '((project = 11920 AND cf[13631] IS NOT EMPTY) OR (project = 11924 AND cf[13636] IS NOT EMPTY))'
  );
  assert.equal(hasAddressJql({}), null);
  assert.equal(
    openJobsJql('712020:abc-1', SPACES),
    '((project = 11920 AND cf[13631] IS NOT EMPTY) OR (project = 11924 AND cf[13636] IS NOT EMPTY AND status NOT IN (10894)))' +
      ' AND assignee = "712020:abc-1" AND statusCategory != Done ORDER BY created ASC'
  );
  assert.equal(openJobsJql('712020:abc', {}), null);
  assert.equal(spaceTicketsJql(FV, { openOnly: true }), 'project = 11924 AND cf[13636] IS NOT EMPTY AND statusCategory != Done ORDER BY created DESC');
});

test('a field visit leaves the technician\'s list at Visit Complete; other jobs when done', () => {
  const assignee = { accountId: '712020:abc' };
  const visit = (statusId, statusCategory = 'indeterminate') =>
    ({ projectId: '11924', assignee, address: 'Site', statusId, statusCategory });

  assert.equal(isOpenJob(visit('10842'), SPACES), true, 'Assigned');
  assert.equal(isOpenJob(visit('10005'), SPACES), true, 'In Progress');
  assert.equal(isOpenJob(visit('10894'), SPACES), false, 'Visit Complete: the office takes over');
  assert.equal(isOpenJob(visit('6', 'done'), SPACES), false, 'Closed');
  // A space without visits keeps a job until its status is done.
  assert.equal(isOpenJob({ ...visit('10894'), projectId: '11920' }, SPACES), true);
  assert.equal(isOpenJob({ ...visit('10005'), assignee: null }, SPACES), false, 'no assignee');
  assert.equal(isOpenJob({ ...visit('10005'), address: '' }, SPACES), false, 'no address');
  assert.equal(isOpenJob(null, SPACES), false);
});

test('an open field visit has its site located whether or not anyone is assigned', () => {
  const visit = (statusId, statusCategory = 'indeterminate', assignee = null) =>
    ({ projectId: '11924', assignee, address: 'Site', statusId, statusCategory });

  // FV-19..FV-28 (8 Dec 2026): created Open with nobody assigned, and no
  // Site Coordinates were written until someone ran Assign technician.
  assert.equal(isOpenVisit(visit('1', 'new'), SPACES), true, 'Open, nobody assigned');
  assert.equal(isOpenVisit(visit('10842', 'indeterminate', { accountId: '712020:abc' }), SPACES), true, 'Assigned');
  assert.equal(isOpenVisit(visit('10005'), SPACES), true, 'In Progress, assignee cleared');
  assert.equal(isOpenVisit(visit('10894'), SPACES), false, 'Visit Complete: the visit is over');
  assert.equal(isOpenVisit(visit('10035', 'done'), SPACES), false, 'Cancelled');
  assert.equal(isOpenVisit({ ...visit('1', 'new'), address: '' }, SPACES), false, 'no address');
  assert.equal(isOpenVisit({ ...visit('1', 'new'), projectId: '11920' }, SPACES), false, 'a space without visits');
  assert.equal(isOpenVisit({ ...visit('1', 'new'), projectId: '99999' }, SPACES), false, 'an unconfigured space');
  assert.equal(isOpenVisit(null, SPACES), false);
});

test('an account id that could break out of the JQL string is refused', () => {
  for (const bad of ['a" OR project = X', '', null, 'x y']) {
    assert.throws(() => openJobsJql(bad, SPACES), /account id/);
  }
});

test('toTicket reads each space with its own fields', () => {
  const dist = toTicket({
    id: '1', key: 'DIST-1',
    fields: { project: { id: '11920' }, status: { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } }, [DIST.addressField]: '12 MG Road\nBengaluru', [DIST.urgencyField]: { value: 'High' } }
  }, SPACES, 100);
  assert.equal(dist.space, 'DIST');
  assert.equal(dist.address, '12 MG Road, Bengaluru');
  assert.equal(dist.urgency, 'High');
  assert.equal(dist.statusId, '3');
  assert.equal(dist.siteCoordinates, null);

  const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '4 CMH Road, Indiranagar' }] }] };
  const fv = toTicket({
    id: '2', key: 'FV-3',
    fields: { project: { id: 11924 }, status: { id: 10842, name: 'Assigned' }, [FV.addressField]: adf, [FV.visit.fields.siteCoordinates]: '12.978400, 77.640800' }
  }, SPACES, 100);
  assert.equal(fv.projectId, '11924');
  assert.equal(fv.statusId, '10842');
  assert.equal(fv.address, '4 CMH Road, Indiranagar');
  assert.equal(fv.urgency, null);
  assert.deepEqual(fv.siteCoordinates, { latitude: 12.9784, longitude: 77.6408 });

  const junk = toTicket({ key: 'FV-4', fields: { project: { id: '11924' }, [FV.visit.fields.siteCoordinates]: 'next to the temple' } }, SPACES, 100);
  assert.equal(junk.siteCoordinates, null);
  assert.equal(junk.siteCoordinatesText, 'next to the temple');

  assert.equal(toTicket({ key: 'HR-1', fields: { project: { id: '99' } } }, SPACES, 100), null);
  assert.equal(toTicket(null, SPACES, 100), null);
});

test('technician access: any one space is enough; a failure is not a "no"', () => {
  const outage = new Error('503');
  assert.equal(combineSpaceAccess([false, true]), true);
  assert.equal(combineSpaceAccess([outage, true]), true);
  assert.equal(combineSpaceAccess([false, false]), false);
  assert.equal(combineSpaceAccess([]), false);
  assert.throws(() => combineSpaceAccess([false, outage]), /503/);
});

test('trip routes', () => {
  assert.deepEqual(matchRoute('POST', '/api/jobs/FV-12/start-trip'), { name: 'startTrip', issueKey: 'FV-12' });
  assert.deepEqual(matchRoute('POST', '/api/jobs/FV-12/end-trip/'), { name: 'endTrip', issueKey: 'FV-12' });
  assert.deepEqual(matchRoute('GET', '/api/jobs/FV-12/end-trip'), { name: 'methodNotAllowed' });
  assert.deepEqual(matchRoute('POST', '/api/jobs/fv-12/end-trip'), { name: 'notFound' });
});

test('toTicket carries its space\'s country, for the address lookup', () => {
  const issue = (projectId) => ({ id: '9', key: 'X-1', fields: { project: { id: projectId } } });
  assert.equal(toTicket(issue('11924'), SPACES, 100).country, 'in');
  const gb = { 777: { ...FV, id: '777', key: 'UK', country: 'gb' } };
  assert.equal(toTicket(issue('777'), gb, 100).country, 'gb');
  const none = { 778: { ...FV, id: '778', key: 'NC', country: undefined } };
  assert.equal(toTicket(issue('778'), none, 100).country, null);
});

// Which visits get the address-first destination is decided from the issue's
// id and creation time, and the address is checked again at Start and End.
test('a ticket keeps the issue id as text and the creation time as Jira wrote it', () => {
  const issue = (id, fields = {}) => ({ id, key: 'FV-1', fields: { project: { id: '11924' }, ...fields } });
  const ticket = toTicket(issue(10001, { created: '2026-12-28T05:30:00.000+0530' }), SPACES, 100);
  assert.equal(ticket.id, '10001', 'one storage key whether the id came as a number or as text');
  assert.equal(toTicket(issue('10001'), SPACES, 100).id, '10001');
  assert.equal(ticket.created, '2026-12-28T05:30:00.000+0530');
  assert.equal(toTicket(issue(undefined), SPACES, 100).id, null);
  assert.equal(toTicket(issue('10001'), SPACES, 100).created, null);
  assert.ok(ticketFields(SPACES).includes('created'));
});

test('missing creation evidence is reported as unknown, not as a new or an old visit', () => {
  const ticket = toTicket({ id: '1', key: 'FV-1', fields: { project: { id: '11924' } } }, SPACES, 100);
  const activatedAt = '2026-12-28T00:00:00Z';
  assert.equal(visitPolicy({ created: ticket.created, activatedAt, configuredVisit: isFieldVisit(ticket, SPACES) }), 'unknown');
  const job = toTicket({ id: '2', key: 'DIST-1', fields: { project: { id: '11920' } } }, SPACES, 100);
  assert.equal(visitPolicy({ created: job.created, activatedAt, configuredVisit: isFieldVisit(job, SPACES) }), 'legacy');
  assert.equal(isFieldVisit({ projectId: '99999' }, SPACES), false, 'an unconfigured space');
  assert.equal(isFieldVisit(null, SPACES), false);
});

test('the trip and validator read has each visit space\'s address field and the creation time', () => {
  const other = { ...FV, id: '11999', key: 'HV', addressField: 'customfield_19999' };
  const visitSpaces = visitSpacesFrom({ ...SPACES, 11999: other });
  assert.equal(visitSpaces[11924].addressField, FV.addressField);
  assert.equal(visitSpaces[11999].addressField, 'customfield_19999');
  const fields = visitFieldsToRead(visitSpaces);
  for (const id of ['created', FV.addressField, 'customfield_19999']) assert.ok(fields.includes(id), id);
  assert.ok(!fields.includes(DIST.addressField), 'a plain job space has no visit to check');
  assert.equal(new Set(fields).size, fields.length);
  assert.ok(!visitFieldsToRead({ 1: { fields: {} } }).includes(undefined), 'no address field configured');
});
