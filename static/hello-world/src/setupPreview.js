// Local preview of the Set up wizard, outside Jira: a fake server so the
// screens can be clicked through. Never part of what Jira loads: index.js
// imports this only when built with REACT_APP_PREVIEW=setup
// (`npm run preview:setup`). Nothing here talks to Jira.
//
// Add ?fail=workflow to the URL to see a failed step and Retry,
// ?admin=no for a non-admin, ?resume=1 for an unfinished run,
// ?finished=1 for a finished one (start screen: another space, summary),
// ?finish=done to pass Finish in Jira on the first check.

import React from 'react';
import { SETUP_STEPS } from './setupSteps';
import SetupWizard from './SetupWizard';

const params = new URLSearchParams(window.location.search);
const PEOPLE = [
  { accountId: 'p1', displayName: 'Harsha Reddy' },
  { accountId: 'p2', displayName: 'Priya Sharma' },
  { accountId: 'p3', displayName: 'Arjun Mehta' },
  { accountId: 'p4', displayName: 'Divya Rao' },
  { accountId: 'p5', displayName: 'Kiran Kumar' },
  { accountId: 'p6', displayName: 'Sana Fatima' }
];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeServer() {
  let failOnce = params.get('fail');
  let savedSettings = null;
  let finishChecked = false;
  const previewInputs = { name: 'Field Visits', key: 'FV', people: ['p1'], country: 'in', timeZone: 'Asia/Kolkata' };
  let run = params.get('finished')
    ? { runId: 'r0', inputs: previewInputs, ids: { projectId: '10151' }, done: SETUP_STEPS.map((step) => step.id), failed: null, warnings: [] }
    : params.get('resume')
    ? { runId: 'r0', inputs: previewInputs, done: ['check', 'project', 'fields'], failed: null, warnings: [] }
    : null;

  const handlers = {
    async getSetupState() {
      await wait(400);
      return {
        isAdmin: params.get('admin') !== 'no',
        configured: false,
        run,
        technicianUrl: 'https://example.hello.atlassian-dev.net/x1/preview-technician-link',
        defaults: { name: 'Field Visits', key: 'FV', country: 'in', timeZone: 'Asia/Kolkata' },
        me: PEOPLE[0]
      };
    },
    async searchPeople({ query }) {
      await wait(250);
      const text = query.toLowerCase();
      return { people: PEOPLE.filter((person) => person.displayName.toLowerCase().includes(text)) };
    },
    async checkSpaceKey({ key }) {
      await wait(300);
      return key === 'FVX' ? { free: false, message: 'FVX is already used by the space "Field Visits (old)".' } : { free: true };
    },
    async startSetup(inputs) {
      await wait(500);
      run = { runId: 'r1', inputs, done: [], failed: null, warnings: [] };
      return run;
    },
    async discardSetup() {
      await wait(300);
      if (run?.ids?.projectId) return { success: false, message: 'Jira already has the space. Continue its setup instead.' };
      run = null;
      return { discarded: true };
    },
    async runSetupStep() {
      const step = SETUP_STEPS.find((item) => !run.done.includes(item.id)).id;
      await wait(step === 'fields' || step === 'workflow' ? 1400 : 700);
      // ?ready=no: the readiness check finds what a fresh site still lacks.
      if (step === 'ready' && params.get('ready') === 'no') {
        const item = (id, label, detail) => ({ id, label, ok: !detail, detail: detail || null });
        const readiness = [
          item('workType', 'Field Visit work type'), item('fields', 'Fields'), item('screens', 'Screens and tabs'), item('workflow', 'Workflow and visit checks'), item('form', 'On-site checklist'),
          item('people', 'Assignable technicians'), item('app', 'Field Trip panel and technician app'),
          item('dispatcher', 'Rovo Dispatcher', 'Rovo is off on this site.'),
          item('auditor', 'Field Trip Auditor', 'Rovo is off on this site.')
        ];
        run = { ...run, readiness, failed: { step, message: 'Not ready yet: 2 of 8 checks need work.' } };
        return run;
      }
      // Finish: fails until Check again has been pressed (?finish=done skips it).
      if (step === 'finish' && params.get('finish') !== 'done' && !finishChecked) {
        finishChecked = true;
        const key = run.inputs.key;
        run = {
          ...run,
          finish: [
            {
              id: 'portal', label: 'Book a field visit on the customer portal', ok: false,
              detail: '"Book a field visit" isn\'t in the General portal group; the form doesn\'t ask for Site Address, Visit Type.',
              steps: ['Put "Book a field visit" in the General portal group.', 'Open its form and make it ask, after Summary: Site Address (required), Visit Type (required), Preferred Visit Date, Description, Attachment.'],
              link: { label: 'Open request types', path: `/jira/servicedesk/projects/${key}/settings/request-types` },
              rovo: { skill: '/manage-request-type', prompt: `/manage-request-type In the Jira Service Management space ${key} (${run.inputs.name}), edit the request type "Book a field visit" for the Field Visit work type. Put it in the "General" portal group. Make its request form ask, after Summary and in this order: Site Address (customfield_10001, required), Visit Type (customfield_10002, required), Preferred Visit Date (customfield_10003), Description (description), Attachment (attachment). Do not delete anything.` }
            },
            {
              id: 'slas', label: 'SLAs', ok: false, detail: 'Field Trip checks the SLAs on an Open visit, and the space has none. Create a test visit, then Re-check.',
              steps: ['Add one SLA for each line below. If one with the same name already exists (Time to resolution), change it instead of adding another.', 'If the space has no Open visit, create a test visit, then Re-check.'],
              list: ['Time to dispatch: starts at Issue created; stops at Assigned or Cancelled; never pauses; goal 2 h on the Sample 9-5 Calendar.',
                'Time to start trip: starts at Assigned; stops at En Route or Cancelled; never pauses; goal 1 h on the Sample 9-5 Calendar.'],
              link: { label: 'Open SLAs', path: `/jira/servicedesk/projects/${key}/settings/sla` },
              rovo: { skill: '/manage-sla', prompt: `/manage-sla In the Jira Service Management space ${key} (${run.inputs.name}), add one SLA for each line below, with no pause conditions and the Sample 9-5 Calendar. If one with the same name already exists, change it instead of adding another.\n- Time to dispatch: starts at Issue created; stops at Assigned or Cancelled; never pauses; goal 2 h on the Sample 9-5 Calendar.\n- Time to start trip: starts at Assigned; stops at En Route or Cancelled; never pauses; goal 1 h on the Sample 9-5 Calendar.` },
              note: "Field Trip checks the SLAs on the space's newest Open visit: all six there, the right ones running, no pause, and each running one's goal. Jira doesn't show an app where an SLA stops, so copy the stop statuses exactly."
            }
          ],
          failed: { step, message: '2 things are left to do in Jira.' }
        };
        return run;
      }
      if (failOnce === step) {
        failOnce = null;
        run = { ...run, failed: { step, message: 'Workflow validation failed: the rule "forge:expression-validator" refers to an extension that is not installed on this site.' } };
        return run;
      }
      // What a passed readiness check leaves on the run, as the server does.
      if (step === 'ready') {
        const ok = (id, label) => ({ id, label, ok: true, detail: null });
        run = {
          ...run,
          ids: { projectId: '10151', requestTypeId: '207', fields: { siteAddress: { id: 'customfield_11084' }, visitType: { id: 'customfield_11085' } } },
          readiness: [
            ok('workType', 'Field Visit work type'), ok('fields', 'Fields'), ok('screens', 'Screens and tabs'), ok('workflow', 'Workflow and visit checks'), ok('form', 'On-site checklist'),
            ok('people', 'Assignable technicians'), ok('app', 'Field Trip panel and technician app'), ok('dispatcher', 'Rovo Dispatcher'), ok('auditor', 'Field Trip Auditor')
          ]
        };
      }
      // A passed Finish shows both items done on the summary.
      if (step === 'finish' && run.finish) run = { ...run, finish: run.finish.map((item) => ({ ...item, ok: true, detail: null })) };
      const warnings = step === 'requestType' ? ['Add Site Address to the "Book a field visit" portal form (see instructions).'] : run.warnings;
      run = { ...run, done: [...run.done, step], failed: null, warnings: params.get('warn') ? warnings : run.warnings };
      return run;
    },
    async createTestVisit({ address }) {
      await wait(600);
      return address ? { issueKey: `${run?.inputs?.key || 'FV'}-1` } : { message: 'Enter an address.' };
    },
    async exportSettings() {
      await wait(300);
      return { settings: savedSettings };
    },
    async importSettings({ settings }) {
      await wait(400);
      try {
        const record = JSON.parse(settings);
        if (!record.timeZone) return { success: false, errors: ['timeZone is missing.'] };
        savedSettings = settings;
        return { success: true, spaces: Object.keys(record.spaces || {}).length };
      } catch {
        return { success: false, errors: ['The file is not valid JSON.'] };
      }
    }
  };

  return {
    rovoEnabled: async () => params.get('rovo') !== 'off',
    // ?rovochat=fail: Rovo chat refuses to open, so the copy fallback shows.
    openRovo: async (prompt) => {
      if (params.get('rovochat') === 'fail') throw new Error('Unable to open Rovo Chat');
      window.__rovoPrompt = prompt;
    },
    invoke: (name, payload) => {
      if (!handlers[name]) return Promise.reject(new Error(`No preview handler for ${name}`));
      return handlers[name](payload || {});
    }
  };
}

const NAV = {
  open: (url) => window.alert(`Would open ${url}`),
  navigate: (path) => window.alert(`Would go to ${path}`)
};

export default function SetupPreview() {
  const api = React.useMemo(fakeServer, []);
  return <SetupWizard api={api} nav={NAV} onClose={() => window.alert('Would close')} onDone={() => window.alert('Would go back to the Field Trip page')} />;
}
