// Local preview of the Set up wizard, outside Jira: a fake server so the
// screens can be clicked through. Never part of what Jira loads: index.js
// imports this only when built with REACT_APP_PREVIEW=setup
// (`npm run preview:setup`). Nothing here talks to Jira.
//
// Add ?fail=workflow to the URL to see a failed step and Retry,
// ?admin=no for a non-admin, ?resume=1 for an unfinished run.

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
  let run = params.get('resume')
    ? { runId: 'r0', inputs: { name: 'Field Visits', key: 'FV', people: ['p1'], country: 'in', timeZone: 'Asia/Kolkata' }, done: ['check', 'project', 'fields'], failed: null, warnings: [] }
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
    async runSetupStep() {
      const step = SETUP_STEPS.find((item) => !run.done.includes(item.id)).id;
      await wait(step === 'fields' || step === 'workflow' ? 1400 : 700);
      // ?ready=no: the readiness check finds what a fresh site still lacks.
      if (step === 'ready' && params.get('ready') === 'no') {
        const item = (id, label, detail) => ({ id, label, ok: !detail, detail: detail || null });
        const readiness = [
          item('fields', 'Fields'), item('screens', 'Screens and tabs'), item('workflow', 'Workflow and visit checks'), item('form', 'On-site checklist'),
          item('portal', 'Request type on the portal', '"Book a field visit" is not on the customer portal; the portal form doesn\'t ask for Site Address and Visit Type.'),
          item('people', 'Assignable technicians'),
          item('queues', 'Queues', 'Missing queues: All field visits, Unassigned visits, Waiting to start trip, Technicians en route, Technicians on site, Awaiting feedback call, Audit exceptions, SLA breached.'),
          item('slas', 'SLAs', 'SLAs not as Field Trip needs: Time to dispatch (missing), Time to start trip (missing), Time to arrive on site (missing), Time to resolution (set differently), Time to collect feedback (missing), On-site time (missing).'),
          item('app', 'Field Trip panel and technician app'), item('dispatcher', 'Rovo Dispatcher'),
          item('auditor', 'Field Visit Auditor', 'Not added to Field Trip yet.')
        ];
        run = { ...run, readiness, failed: { step, message: 'Not ready yet: 4 of 11 checks need work.' } };
        return run;
      }
      if (failOnce === step) {
        failOnce = null;
        run = { ...run, failed: { step, message: 'Workflow validation failed: the rule "forge:expression-validator" refers to an extension that is not installed on this site.' } };
        return run;
      }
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
