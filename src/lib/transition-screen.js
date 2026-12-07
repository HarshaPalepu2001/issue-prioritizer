// A Jira transition screen, for the technician web app.
//
// The web app is the technician's way of doing what Jira asks of them, so a
// transition run from the phone must show what the same transition shows in
// Jira: the fields on its screen, which of them the workflow requires, and
// whether it needs files or forms. Everything here is read from Jira, never
// hard-coded per space:
//   - screen fields: GET /issue/{key}/transitions?expand=transitions.fields
//   - required fields, forms: the workflow's validators
//     (POST /rest/api/3/workflows → transitions[].validators)
//
// No Forge imports, so it is unit tested with plain Node.

// Field kinds the page knows how to draw. Anything else is 'unsupported':
// shown by name with a link to Jira, and listed when it is required.
//   text        one-line text            paragraph   multi-line text
//   number      number                   date        YYYY-MM-DD
//   datetime    date and time            select      one option
//   multiselect several options          attachment  files (uploaded apart)
const CUSTOM_KINDS = {
  'com.atlassian.jira.plugin.system.customfieldtypes:textarea': 'paragraph',
  'com.atlassian.jira.plugin.system.customfieldtypes:textfield': 'text',
  'com.atlassian.jira.plugin.system.customfieldtypes:url': 'text',
  'com.atlassian.jira.plugin.system.customfieldtypes:float': 'number',
  'com.atlassian.jira.plugin.system.customfieldtypes:datepicker': 'date',
  'com.atlassian.jira.plugin.system.customfieldtypes:datetime': 'datetime',
  'com.atlassian.jira.plugin.system.customfieldtypes:select': 'select',
  'com.atlassian.jira.plugin.system.customfieldtypes:radiobuttons': 'select',
  'com.atlassian.jira.plugin.system.customfieldtypes:multiselect': 'multiselect',
  'com.atlassian.jira.plugin.system.customfieldtypes:multicheckboxes': 'multiselect',
};

// System fields that can sit on a transition screen and that the page can
// fill. The comment box is the page's own note, so it is not listed twice.
const SYSTEM_KINDS = {
  summary: 'text',
  description: 'paragraph',
  environment: 'paragraph',
  duedate: 'date',
  resolution: 'select',
  priority: 'select',
  attachment: 'attachment',
};
const SKIPPED_FIELDS = new Set(['comment']);

const MAX_TEXT = 32000; // Jira's own limit for text fields

/** The page's kind for one field from the transitions API. */
export function kindOf(field) {
  const schema = field?.schema || {};
  if (schema.system && SYSTEM_KINDS[schema.system]) return SYSTEM_KINDS[schema.system];
  if (schema.custom && CUSTOM_KINDS[schema.custom]) return CUSTOM_KINDS[schema.custom];
  if (schema.type === 'string' && schema.custom) return 'text';
  return 'unsupported';
}

/** Plain text of an ADF document (description, environment), for prefill. */
function adfText(node) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text') return node.text || '';
  const inner = (node.content || []).map(adfText).join('');
  return node.type === 'paragraph' || node.type === 'heading' ? `${inner}\n` : inner;
}

/** The issue's current value of a field, in the page's form. */
function currentValue(kind, value) {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case 'text':
    case 'number':
    case 'date':
    case 'datetime':
      return value;
    case 'paragraph':
      return typeof value === 'string' ? value : adfText(value).trim() || null;
    case 'select':
      return value.id ? String(value.id) : null;
    case 'multiselect':
      return Array.isArray(value) ? value.map((option) => String(option.id)) : null;
    default:
      return null;
  }
}

/**
 * The fields of one transition's screen, in the order Jira lists them.
 *   jiraFields    transition.fields from the transitions API
 *   requiredIds   field ids the workflow requires on this transition
 *   issueFields   the issue's current values (to prefill), optional
 * Returns [{ id, name, kind, required, options?, value }].
 */
export function describeScreenFields(jiraFields, requiredIds = [], issueFields = {}) {
  const required = new Set(requiredIds);
  return Object.entries(jiraFields || {})
    .filter(([id]) => !SKIPPED_FIELDS.has(id))
    .map(([id, field]) => {
      const kind = kindOf(field);
      const entry = {
        id,
        name: field.name || id,
        kind,
        required: Boolean(field.required) || required.has(id),
        value: currentValue(kind, issueFields?.[id]),
      };
      if (kind === 'select' || kind === 'multiselect') {
        entry.options = (field.allowedValues || []).map((option) => ({
          id: String(option.id),
          label: option.value ?? option.name ?? String(option.id),
        }));
      }
      return entry;
    });
}

/** Text of a value as typed on the page, trimmed; '' when empty. */
const textOf = (value) => (typeof value === 'string' ? value.trim() : '');

/** A Jira date-time ("2026-12-05T10:30:00.000+0000") from an ISO string. */
function jiraDateTime(value) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace('Z', '+0000');
}

/**
 * ADF for plain text. REST v3 takes every multi-line text field (description,
 * environment and each "Paragraph" custom field) only as a document.
 */
function adfDocument(text) {
  return {
    type: 'doc',
    version: 1,
    content: text.split(/\n{2,}/).map((block) => ({
      type: 'paragraph',
      content: block.split('\n').flatMap((line, index) => [
        ...(index ? [{ type: 'hardBreak' }] : []),
        ...(line ? [{ type: 'text', text: line }] : []),
      ]),
    })),
  };
}

/**
 * Turn what the technician typed into Jira's `fields` for the transition.
 *   screen   describeScreenFields(...) for this transition
 *   values   { fieldId: value } from the page (untrusted)
 *   files    number of files already on the issue (for a required
 *            attachment field)
 * Only fields on the screen are sent; unknown ids are ignored. Returns
 * { ok: true, fields } or { ok: false, error } naming what is missing or
 * wrong, in the same words Jira's screen uses (the field names).
 */
export function buildTransitionFields(screen, values, { files = 0 } = {}) {
  const input = values && typeof values === 'object' ? values : {};
  const fields = {};
  const missing = [];
  const wrong = [];

  for (const field of screen) {
    const raw = input[field.id];
    let value;

    switch (field.kind) {
      case 'text':
      case 'paragraph': {
        const text = textOf(raw);
        if (text.length > MAX_TEXT) { wrong.push(`${field.name} is too long`); continue; }
        if (text) value = field.kind === 'paragraph' ? adfDocument(text) : text;
        break;
      }
      case 'number': {
        if (raw === '' || raw === null || raw === undefined) break;
        const number = Number(raw);
        if (!Number.isFinite(number)) { wrong.push(`${field.name} must be a number`); continue; }
        value = number;
        break;
      }
      case 'date': {
        const text = textOf(raw);
        if (!text) break;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) { wrong.push(`${field.name} must be a date`); continue; }
        value = text;
        break;
      }
      case 'datetime': {
        const text = textOf(raw);
        if (!text) break;
        value = jiraDateTime(text);
        if (!value) { wrong.push(`${field.name} must be a date and time`); continue; }
        break;
      }
      case 'select': {
        const id = textOf(raw);
        if (!id) break;
        if (!field.options.some((option) => option.id === id)) { wrong.push(`${field.name} has an unknown choice`); continue; }
        value = { id };
        break;
      }
      case 'multiselect': {
        const ids = Array.isArray(raw) ? raw.map(String) : [];
        if (ids.some((id) => !field.options.some((option) => option.id === id))) {
          wrong.push(`${field.name} has an unknown choice`);
          continue;
        }
        if (ids.length) value = ids.map((id) => ({ id }));
        break;
      }
      case 'attachment':
        // Files are uploaded one by one before the transition (Jira's REST
        // transition cannot carry files); the requirement is the count.
        if (field.required && files < 1) missing.push(field.name);
        continue;
      default:
        // Unsupported kinds keep the issue's value; a required one that is
        // empty must be filled in Jira.
        if (field.required && field.value === null) missing.push(field.name);
        continue;
    }

    if (value === undefined) {
      if (field.required) missing.push(field.name);
      continue;
    }
    fields[field.id] = value;
  }

  if (missing.length) return { ok: false, error: `Fill in ${listText(missing)}.` };
  if (wrong.length) return { ok: false, error: `${wrong[0]}.` };
  return { ok: true, fields };
}

/** "A", "A and B", "A, B and C". */
export function listText(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * What a workflow's validators ask of each transition, from
 * POST /rest/api/3/workflows (one workflow):
 *   { [transitionId]: { requiredFields: [ids], formsSubmitted: bool,
 *                       appCheck: bool, messages: [text] } }
 *   requiredFields   "Field required" validators (system:validate-field-value
 *                    with ruleType fieldRequired)
 *   formsSubmitted   JSM "Forms submitted" (system:proforma-forms-submitted)
 *   appCheck         this app's own validator is on the transition
 *   messages         the admins' error messages, shown as hints
 * `appKeyPart` is a piece of this app's validator key
 * (e.g. 'field-trip-visit-check').
 */
export function workflowRulesFrom(workflow, appKeyPart) {
  const rules = {};
  for (const transition of workflow?.transitions || []) {
    const rule = { requiredFields: [], formsSubmitted: false, appCheck: false, messages: [] };
    for (const validator of transition.validators || []) {
      const params = validator.parameters || {};
      if (validator.ruleKey === 'system:validate-field-value' && params.ruleType === 'fieldRequired') {
        for (const id of String(params.fieldsRequired || '').split(',')) {
          if (id.trim() && !rule.requiredFields.includes(id.trim())) rule.requiredFields.push(id.trim());
        }
        if (params.errorMessage) rule.messages.push(String(params.errorMessage));
      } else if (validator.ruleKey === 'system:proforma-forms-submitted') {
        rule.formsSubmitted = true;
      } else if (validator.ruleKey === 'forge:expression-validator' && String(params.key || '').includes(appKeyPart)) {
        rule.appCheck = true;
      }
    }
    rules[String(transition.id)] = rule;
  }
  return rules;
}

/**
 * Jira's reasons from an error body ({ errorMessages, errors }), as one
 * short text for the phone, or null. Validator refusals arrive here: their
 * message is what the technician needs to read.
 */
export function jiraErrorText(body, fieldNames = {}) {
  let parsed;
  try {
    parsed = typeof body === 'string' ? JSON.parse(body) : body;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const messages = [];
  for (const message of parsed.errorMessages || []) {
    if (typeof message === 'string' && message.trim()) messages.push(message.trim());
  }
  for (const [id, message] of Object.entries(parsed.errors || {})) {
    if (typeof message !== 'string' || !message.trim()) continue;
    const name = fieldNames[id];
    messages.push(name && !message.includes(name) ? `${name}: ${message.trim()}` : message.trim());
  }
  // Forms API errors: { errors: [{ title, detail }] }
  if (Array.isArray(parsed.errors)) {
    for (const entry of parsed.errors) {
      const text = entry?.detail || entry?.title;
      if (typeof text === 'string' && text.trim()) messages.push(text.trim());
    }
  }

  const unique = [...new Set(messages)];
  if (!unique.length) return null;
  const text = unique.join(' ');
  return text.length > 600 ? `${text.slice(0, 597)}…` : text;
}
