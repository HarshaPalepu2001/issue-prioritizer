import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTransitionFields,
  describeScreenFields,
  jiraErrorText,
  listText,
  workflowRulesFrom
} from '../src/lib/transition-screen.js';
import { matchRoute } from '../src/lib/http.js';
import { validateUpload } from '../src/lib/validate.js';

// FV "Complete visit" (41) as GET /transitions?expand=transitions.fields
// returned it for FV-6 on 2026-12-05.
const COMPLETE_VISIT_FIELDS = {
  customfield_13659: { required: false, schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea' }, name: 'Work Summary', operations: ['set'] },
  attachment: { required: false, schema: { type: 'array', items: 'attachment', system: 'attachment' }, name: 'Attachment', operations: ['set', 'copy'] },
  customfield_13661: {
    required: false, schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select' }, name: 'Customer Signed Off',
    allowedValues: [{ value: 'Yes', id: '19264' }, { value: 'No', id: '19265' }]
  },
  customfield_13660: { required: false, schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' }, name: 'Customer Sign-off Name' },
  customfield_13662: {
    required: false, schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select' }, name: 'Revisit Required',
    allowedValues: [{ value: 'No', id: '19266' }, { value: 'Yes', id: '19267' }]
  }
};
const REQUIRED_41 = ['customfield_13659', 'customfield_13660', 'customfield_13661', 'customfield_13662'];

// The FV workflow's validators on Complete visit, as POST /rest/api/3/workflows returns them.
const FV_WORKFLOW = {
  transitions: [
    { id: '1', validators: [] },
    {
      id: '41',
      validators: [
        {
          ruleKey: 'system:validate-field-value',
          parameters: { ruleType: 'fieldRequired', fieldsRequired: REQUIRED_41.join(','), errorMessage: 'Fill in the work summary and customer sign-off before completing the visit.' }
        },
        { ruleKey: 'system:proforma-forms-submitted', parameters: {} },
        { ruleKey: 'forge:expression-validator', parameters: { key: 'ari:cloud:ecosystem::extension/app/env/static/field-trip-visit-check', config: '{}' } }
      ]
    },
    { id: '51', validators: [{ ruleKey: 'system:validate-field-value', parameters: { ruleType: 'fieldChanged', fieldsRequired: 'customfield_1' } }] }
  ]
};

describe('workflow rules', () => {
  test('reads required fields, forms submitted and the app check per transition', () => {
    const rules = workflowRulesFrom(FV_WORKFLOW, 'field-trip-visit-check');
    assert.deepEqual(rules['41'], {
      requiredFields: REQUIRED_41,
      formsSubmitted: true,
      appCheck: true,
      messages: ['Fill in the work summary and customer sign-off before completing the visit.']
    });
    assert.deepEqual(rules['1'], { requiredFields: [], formsSubmitted: false, appCheck: false, messages: [] });
  });

  test('ignores field validators that are not "required"', () => {
    assert.deepEqual(workflowRulesFrom(FV_WORKFLOW, 'x')['51'].requiredFields, []);
  });

  test('tolerates a missing workflow', () => {
    assert.deepEqual(workflowRulesFrom(undefined, 'x'), {});
  });
});

describe('screen fields', () => {
  test('describes the Complete visit screen with the workflow\'s required fields', () => {
    const screen = describeScreenFields(COMPLETE_VISIT_FIELDS, REQUIRED_41, {});
    assert.deepEqual(screen.map((field) => [field.id, field.kind, field.required]), [
      ['customfield_13659', 'paragraph', true],
      ['attachment', 'attachment', false],
      ['customfield_13661', 'select', true],
      ['customfield_13660', 'text', true],
      ['customfield_13662', 'select', true]
    ]);
    assert.deepEqual(screen[2].options, [{ id: '19264', label: 'Yes' }, { id: '19265', label: 'No' }]);
  });

  test('prefills the issue\'s current values', () => {
    const screen = describeScreenFields(COMPLETE_VISIT_FIELDS, REQUIRED_41, {
      customfield_13659: 'Replaced capacitor',
      customfield_13661: { id: '19264', value: 'Yes' }
    });
    assert.equal(screen[0].value, 'Replaced capacitor');
    assert.equal(screen[2].value, '19264');
    assert.equal(screen[3].value, null);
  });

  test('leaves out the comment box and marks unknown kinds unsupported', () => {
    const screen = describeScreenFields({
      comment: { schema: { type: 'comments-page', system: 'comment' }, name: 'Comment' },
      customfield_1: { schema: { type: 'user', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker' }, name: 'Approver' }
    });
    assert.deepEqual(screen.map((field) => [field.id, field.kind]), [['customfield_1', 'unsupported']]);
  });
});

describe('building the transition fields', () => {
  const screen = describeScreenFields(COMPLETE_VISIT_FIELDS, REQUIRED_41, {});
  const complete = {
    customfield_13659: '  Replaced the capacitor ',
    customfield_13660: 'Ravi',
    customfield_13661: '19264',
    customfield_13662: '19266'
  };

  test('sends Jira the typed values in its own shapes', () => {
    assert.deepEqual(buildTransitionFields(screen, complete), {
      ok: true,
      fields: {
        // REST v3 takes multi-line text fields only as a document (ADF);
        // a plain string is refused ("Operation value must be an Atlassian
        // Document"), as Work Summary was on FV-10 on 7 Dec 2026.
        customfield_13659: {
          type: 'doc',
          version: 1,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Replaced the capacitor' }] }]
        },
        customfield_13660: 'Ravi',
        customfield_13661: { id: '19264' },
        customfield_13662: { id: '19266' }
      }
    });
  });

  test('multi-line text keeps its lines and paragraphs in the document', () => {
    const result = buildTransitionFields(screen, { ...complete, customfield_13659: 'Line one\nLine two\n\nNext part' });
    assert.deepEqual(result.fields.customfield_13659.content, [
      { type: 'paragraph', content: [{ type: 'text', text: 'Line one' }, { type: 'hardBreak' }, { type: 'text', text: 'Line two' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Next part' }] }
    ]);
  });

  test('one-line text stays a plain string', () => {
    assert.equal(buildTransitionFields(screen, complete).fields.customfield_13660, 'Ravi');
  });

  test('names every required field left empty, as Jira\'s screen does', () => {
    const result = buildTransitionFields(screen, { customfield_13659: 'Done' });
    assert.deepEqual(result, { ok: false, error: 'Fill in Customer Signed Off, Customer Sign-off Name and Revisit Required.' });
  });

  test('refuses a choice that is not on the field', () => {
    const result = buildTransitionFields(screen, { ...complete, customfield_13661: '99999' });
    assert.equal(result.ok, false);
    assert.match(result.error, /Customer Signed Off has an unknown choice/);
  });

  test('ignores fields that are not on the screen', () => {
    const result = buildTransitionFields(screen, { ...complete, customfield_13650: '2026-01-01T00:00:00Z' });
    assert.equal('customfield_13650' in result.fields, false);
  });

  test('a required attachment field needs a file on the issue', () => {
    const files = describeScreenFields({ attachment: COMPLETE_VISIT_FIELDS.attachment }, ['attachment']);
    assert.deepEqual(buildTransitionFields(files, {}, { files: 0 }), { ok: false, error: 'Fill in Attachment.' });
    assert.deepEqual(buildTransitionFields(files, {}, { files: 2 }), { ok: true, fields: {} });
  });

  test('date-times go to Jira with an offset; numbers as numbers; multi-selects as ids', () => {
    const fields = describeScreenFields({
      customfield_1: { name: 'When', schema: { type: 'datetime', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:datetime' } },
      customfield_2: { name: 'Km', schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' } },
      customfield_3: {
        name: 'Parts', schema: { type: 'array', items: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multicheckboxes' },
        allowedValues: [{ id: '1', value: 'A' }, { id: '2', value: 'B' }]
      }
    });
    assert.deepEqual(buildTransitionFields(fields, {
      customfield_1: '2026-12-05T05:00:00.000Z', customfield_2: '6.5', customfield_3: ['2']
    }).fields, {
      customfield_1: '2026-12-05T05:00:00.000+0000', customfield_2: 6.5, customfield_3: [{ id: '2' }]
    });
  });
});

describe('Jira error text', () => {
  test('passes a validator refusal through', () => {
    const body = JSON.stringify({ errorMessages: ['Upload at least 2 photos taken on site (0 so far) and attach and submit the On-site completion checklist before completing the visit.'], errors: {} });
    assert.match(jiraErrorText(body), /^Upload at least 2 photos/);
  });

  test('joins field errors, naming the field', () => {
    const body = JSON.stringify({ errorMessages: [], errors: { customfield_13659: 'is required' } });
    assert.equal(jiraErrorText(body, { customfield_13659: 'Work Summary' }), 'Work Summary: is required');
  });

  test('reads Forms API errors and ignores non-JSON', () => {
    assert.equal(jiraErrorText(JSON.stringify({ errors: [{ title: 'Bad', detail: 'Question 2 is required' }] })), 'Question 2 is required');
    assert.equal(jiraErrorText('<html>'), null);
  });
});

test('listText', () => {
  assert.equal(listText(['A']), 'A');
  assert.equal(listText(['A', 'B']), 'A and B');
  assert.equal(listText(['A', 'B', 'C']), 'A, B and C');
});

describe('routes for files and forms', () => {
  test('upload and form routes carry the form id', () => {
    assert.deepEqual(matchRoute('POST', '/api/jobs/FV-6/attachments'), { name: 'uploadFile', issueKey: 'FV-6' });
    assert.deepEqual(matchRoute('POST', '/api/jobs/FV-6/forms'), { name: 'addForm', issueKey: 'FV-6' });
    const id = '0b0a8d5e-1f7a-4f6e-9a55-6f3d2a1c9b77';
    assert.deepEqual(matchRoute('GET', `/api/jobs/FV-6/forms/${id}`), { name: 'getForm', issueKey: 'FV-6', formId: id });
    assert.deepEqual(matchRoute('POST', `/api/jobs/FV-6/forms/${id}`), { name: 'saveForm', issueKey: 'FV-6', formId: id });
    assert.equal(matchRoute('GET', '/api/jobs/FV-6/forms/../x').name, 'notFound');
  });
});

describe('upload checks', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');

  test('accepts a photo and keeps a plain name', () => {
    const result = validateUpload({ filename: '../../etc/IMG_1.jpg', contentType: 'image/jpeg', data: jpeg });
    assert.equal(result.ok, true);
    assert.equal(result.value.filename, 'IMG_1.jpg');
    assert.equal(result.value.bytes.length, 7);
  });

  test('refuses other types, bad base64 and files over 2 MB', () => {
    assert.equal(validateUpload({ contentType: 'text/html', data: jpeg }).ok, false);
    assert.equal(validateUpload({ contentType: 'image/png', data: 'not base64!' }).ok, false);
    const big = Buffer.alloc(2_300_000).toString('base64');
    assert.equal(validateUpload({ contentType: 'image/png', data: big }).ok, false);
  });

  test('names an unnamed photo', () => {
    assert.match(validateUpload({ contentType: 'image/png', data: jpeg }).value.filename, /^photo-\d+\.png$/);
  });
});
