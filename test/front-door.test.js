// The front door's pure rules (src/lib/front-door.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LINK_PROPERTY,
  LINK_QUERY,
  nextPageStart,
  appIdOf,
  doorChoices,
  encodeChoices,
  frontDoorUrl,
  isTechnicianLink,
  jiraSites,
  linkSearchPath,
  linkValue,
  linksFromSearch
} from '../src/lib/front-door.js';

const APP = '3216065c-522b-4e0a-9134-31d9dd5e46ff';
const OTHER = '0f35827a-244b-4fd9-986f-9c8789200982';
const PROD = `https://${APP}.hello.atlassian.net/x1/AbCdEfGh123_-xyz`;
const DEV = `https://${APP}.hello.atlassian-dev.net/x1/YGqi2Ab4WsDrCuBe`;
const project = (name, value) => ({ id: name, name, properties: value === undefined ? {} : { [LINK_PROPERTY]: value } });
const site = (id, name, scopes = ['read:jira-work', 'write:jira-work']) => ({ id, name, url: `https://${name}.atlassian.net`, scopes });

test('appIdOf: the app id of an Atlassian web trigger link, else null', () => {
  assert.equal(appIdOf(PROD), APP);
  assert.equal(appIdOf(DEV), APP);
  assert.equal(appIdOf(`http://${APP}.hello.atlassian.net/x1/abcdefgh`), null, 'https only');
  assert.equal(appIdOf(`https://${APP}.hello.atlassian.net.evil.com/x1/abcdefgh`), null);
  assert.equal(appIdOf(`https://evil.com/${APP}.hello.atlassian.net`), null);
  assert.equal(appIdOf('not a url'), null);
});

test('isTechnicianLink: only this app\'s own link, nothing added', () => {
  assert.ok(isTechnicianLink(PROD, APP));
  assert.ok(isTechnicianLink(DEV, APP));
  assert.ok(!isTechnicianLink(`https://${OTHER}.hello.atlassian-dev.net/x1/1076DzJc7eJyBq`, APP), 'another app (Sachin\'s copy) is not ours');
  for (const bad of [`${PROD}/go`, `${PROD}?a=1`, `${PROD}#x`, `https://u:p@${APP}.hello.atlassian.net/x1/AbCdEfGh123`,
    `https://${APP}.hello.atlassian.net:444/x1/AbCdEfGh123`, `https://${APP}.hello.atlassian.net/x1/short`,
    `https://${APP}.hello.atlassian.net/x2/AbCdEfGh123`, 'javascript:alert(1)', null, 42, `${PROD}${'a'.repeat(300)}`]) {
    assert.ok(!isTechnicianLink(bad, APP), String(bad));
  }
  assert.ok(!isTechnicianLink(PROD, null), 'no app id, nothing is ours (fail closed)');
});

test('linkSearchPath: one project search for the spaces that carry a link', () => {
  const url = new URL(`https://x${linkSearchPath()}`);
  assert.equal(url.pathname, '/rest/api/3/project/search');
  assert.equal(url.searchParams.get('properties'), LINK_PROPERTY);
  assert.equal(url.searchParams.get('propertyQuery'), LINK_QUERY);
  assert.equal(LINK_QUERY, '[fieldtrip.technicianLink].v=1');
  assert.equal(url.searchParams.get('maxResults'), '50');
  assert.deepEqual(linkValue(PROD), { v: 1, url: PROD });
});

test('linksFromSearch: one entry per distinct link with its spaces; foreign or malformed values dropped', () => {
  const body = { values: [
    project('Field Visits', linkValue(DEV)),
    project('Customer Visit', linkValue(DEV)),
    project('Prod space', linkValue(PROD)),
    project('Sachin', linkValue(`https://${OTHER}.hello.atlassian-dev.net/x1/1076DzJc7eJyBq`)),
    project('Phish', linkValue('https://evil.example/x1/AbCdEfGh123')),
    project('Old version', { v: 0, url: DEV }),
    project('No property'),
    null
  ] };
  assert.deepEqual(linksFromSearch(body, APP), [
    { link: DEV, spaces: ['Field Visits', 'Customer Visit'] },
    { link: PROD, spaces: ['Prod space'] }
  ]);
  assert.deepEqual(linksFromSearch(null, APP), []);
  assert.deepEqual(linksFromSearch({ values: 'x' }, APP), []);
});

test('jiraSites: every Jira site the technician granted, nothing else', () => {
  const sites = [site('11111111-aaaa', 'one'), site('22222222-bbbb', 'conf', ['read:confluence-content.all']), { id: 'bad id!', scopes: ['read:jira-work'] }];
  assert.deepEqual(jiraSites(sites).map((item) => item.name), ['one']);
  const many = Array.from({ length: 60 }, (_, index) => site(`${String(index).padStart(8, '0')}-cccc`, `s${index}`));
  assert.equal(jiraSites(many).length, 60, 'no site is dropped');
  assert.deepEqual(jiraSites(null), []);
});

test('project search pages: every page is read; a bad answer cannot loop', () => {
  const page = new URL(`https://x${linkSearchPath(100)}`).searchParams;
  assert.equal(page.get('startAt'), '100');
  assert.equal(page.get('maxResults'), '50');
  assert.equal(nextPageStart({ isLast: false, values: [1, 2, 3] }, 100), 103);
  assert.equal(nextPageStart({ isLast: true, values: [1] }, 0), null);
  assert.equal(nextPageStart({ values: [1] }, 0), null, 'no isLast: stop');
  assert.equal(nextPageStart({ isLast: false, values: [] }, 0), null, 'empty page: stop');
  assert.equal(nextPageStart(null, 0), null);
});

// One card per site (Harsha, 21 Dec: "it should be per site"), so a site with
// two installations (development and production) is not shown twice.
test('doorChoices: one card per site; sites without a link left out', () => {
  const resources = [site('11111111-aaaa', 'kb5k'), site('22222222-bbbb', 'mgtechdemo'), site('33333333-cccc', 'none')];
  const links = new Map([
    ['11111111-aaaa', [{ link: PROD, spaces: ['Field Visits'] }]],
    ['22222222-bbbb', [{ link: DEV, spaces: ['Field Visits', 'Customer Visit'] }, { link: PROD, spaces: ['X'] }]]
  ]);
  assert.deepEqual(doorChoices(resources, links), [
    { site: 'kb5k', siteUrl: 'https://kb5k.atlassian.net', link: PROD, spaces: ['Field Visits'] },
    { site: 'mgtechdemo', siteUrl: 'https://mgtechdemo.atlassian.net', link: DEV, spaces: ['Field Visits', 'Customer Visit'] }
  ]);
  assert.deepEqual(doorChoices([], links), []);
});

test('doorChoices: a site with several links goes to the door\'s own link, naming only the spaces it opens', () => {
  const links = new Map([['22222222-bbbb', [{ link: DEV, spaces: ['Technician Trips', 'Technician Customer', 'More'] }, { link: PROD, spaces: ['Field Visits'] }]]]);
  assert.deepEqual(doorChoices([site('22222222-bbbb', 'mgtechdemo')], links, PROD), [
    { site: 'mgtechdemo', siteUrl: 'https://mgtechdemo.atlassian.net', link: PROD, spaces: ['Field Visits'] }
  ]);
});

test('doorChoices: without the door\'s own link, the link with the most spaces; a tie goes the same way every time', () => {
  const A = `https://${APP}.hello.atlassian.net/x1/AAAAAAAAAAAA`;
  const B = `https://${APP}.hello.atlassian.net/x1/BBBBBBBBBBBB`;
  const one = site('22222222-bbbb', 'mgtechdemo');
  const pick = (entries, own) => doorChoices([one], new Map([['22222222-bbbb', entries]]), own)[0].link;
  assert.equal(pick([{ link: A, spaces: ['x'] }, { link: B, spaces: ['y', 'z'] }], PROD), B, 'the door\'s link is not on this site');
  assert.equal(pick([{ link: B, spaces: ['y'] }, { link: A, spaces: ['x'] }]), A);
  assert.equal(pick([{ link: A, spaces: ['x'] }, { link: B, spaces: ['y'] }]), A, 'order of the answer does not matter');
});

test('encodeChoices: short keys in base64url, at most 5 space names each', () => {
  const encoded = encodeChoices([{ site: 'kb5k', siteUrl: 'https://kb5k.atlassian.net', link: PROD, spaces: ['a', 'b', 'c', 'd', 'e', 'f'] }]);
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')),
    [{ n: 'kb5k', u: 'https://kb5k.atlassian.net', l: PROD, s: ['a', 'b', 'c', 'd', 'e'] }]);
});

test('frontDoorUrl: only this app\'s own link ending in /go', () => {
  assert.equal(frontDoorUrl(`${PROD}/go`, APP), `${PROD}/go`);
  assert.equal(frontDoorUrl(PROD, APP), null, 'the door, not a site link');
  assert.equal(frontDoorUrl(`https://${OTHER}.hello.atlassian-dev.net/x1/1076DzJc7eJyBq/go`, APP), null);
  assert.equal(frontDoorUrl('', APP), null);
  assert.equal(frontDoorUrl(undefined, APP), null);
});
