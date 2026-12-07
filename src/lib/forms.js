// Jira forms (JSM "Forms", formerly ProForma) for the technician web app:
// read a form's design into questions the page can draw, and turn the
// technician's answers back into the Forms REST API's answer format.
//
// Form design (GET /forms/issue/{key}/form/{formId} → { design, state }):
//   design.questions  { "<id>": { type, label, description?, validation: { rq },
//                                 choices?: [{ id, label }] } }
//   design.layout     ADF documents; each question appears as an extension
//                     node { extensionKey: 'question', parameters: { id } },
//                     which gives the order the form shows them in
//   design.settings   { name, submit: { lock } }
//   state             { status: 'o' open | 's' submitted | 'l' locked, answers }
//
// Answers (PUT /forms/issue/{key}/form/{formId} { answers }):
//   text kinds     { text }            choice kinds  { choices: [id] }
//   date           { date: 'YYYY-MM-DD' }
//   datetime       { date, time: 'HH:MM' }        time  { time }
//
// No Forge imports, so it is unit tested with plain Node.

// Question type codes → what the page draws.
const QUESTION_KINDS = {
  ts: 'text', // short text
  te: 'text', // email
  tu: 'text', // URL
  tl: 'paragraph', // long text
  pg: 'paragraph', // paragraph
  no: 'number',
  da: 'date',
  dt: 'datetime',
  ti: 'time',
  cs: 'single', // radio buttons
  cd: 'single', // dropdown
  cm: 'multiple', // checkboxes
  cl: 'multiple', // multi-select dropdown
};

const MAX_ANSWER = 5000;

/** Question ids in the order the form's layout shows them. */
function layoutOrder(layout) {
  const ids = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'extension' && node.attrs?.extensionKey === 'question') {
      const id = node.attrs?.parameters?.id;
      if (id !== undefined && id !== null) ids.push(String(id));
    }
    visit(node.content);
  };
  visit(layout);
  return ids;
}

/** True when the form has been submitted (and maybe locked). */
export function isSubmitted(form) {
  if (typeof form?.submitted === 'boolean') return form.submitted;
  const status = form?.state?.status;
  return status === 's' || status === 'l';
}

/** The answer the form holds for a question, in the page's form. */
function answerValue(kind, answer) {
  if (!answer || typeof answer !== 'object') return null;
  switch (kind) {
    case 'single':
      return Array.isArray(answer.choices) && answer.choices.length ? String(answer.choices[0]) : null;
    case 'multiple':
      return Array.isArray(answer.choices) ? answer.choices.map(String) : null;
    case 'date':
      return answer.date || null;
    case 'datetime':
      return answer.date && answer.time ? `${answer.date}T${answer.time}` : null;
    case 'time':
      return answer.time || null;
    default:
      return typeof answer.text === 'string' ? answer.text : null;
  }
}

/**
 * A form as the page draws it:
 *   { id, name, submitted, questions: [{ id, label, description, kind,
 *     required, choices?, value }] }
 * Questions the page cannot answer (users, files, …) have kind
 * 'unsupported' and must be answered in Jira.
 */
export function describeForm(form) {
  const design = form?.design || {};
  const questions = design.questions || {};
  const answers = form?.state?.answers || {};

  const order = layoutOrder(design.layout);
  for (const id of Object.keys(questions)) if (!order.includes(id)) order.push(id);

  return {
    id: String(form?.id ?? ''),
    name: design.settings?.name || form?.name || 'Form',
    submitted: isSubmitted(form),
    questions: order
      .filter((id) => questions[id])
      .map((id) => {
        const question = questions[id];
        const kind = QUESTION_KINDS[question.type] || 'unsupported';
        const entry = {
          id,
          label: question.label || `Question ${id}`,
          description: question.description || '',
          kind,
          required: question.validation?.rq === true,
          value: answerValue(kind, answers[id]),
        };
        if (kind === 'single' || kind === 'multiple') {
          entry.choices = (question.choices || []).map((choice) => ({ id: String(choice.id), label: choice.label || '' }));
        }
        return entry;
      }),
  };
}

/**
 * Turn the page's answers into the Forms API's `answers`.
 *   questions  describeForm(...).questions
 *   input      { questionId: value } from the page (untrusted)
 *   requireAll true when submitting: every required question must be
 *              answered (saving a draft may leave them empty)
 * Returns { ok: true, answers } or { ok: false, error } naming the first
 * required question left empty or the first wrong answer.
 */
export function buildFormAnswers(questions, input, { requireAll = true } = {}) {
  const values = input && typeof input === 'object' ? input : {};
  const answers = {};
  const missing = [];

  for (const question of questions) {
    const raw = values[question.id];
    let answer = null;

    switch (question.kind) {
      case 'text':
      case 'paragraph':
      case 'number': {
        const text = typeof raw === 'string' ? raw.trim() : (typeof raw === 'number' ? String(raw) : '');
        if (text.length > MAX_ANSWER) return { ok: false, error: `"${question.label}" is too long.` };
        if (question.kind === 'number' && text && !Number.isFinite(Number(text))) {
          return { ok: false, error: `"${question.label}" must be a number.` };
        }
        if (text) answer = { text };
        break;
      }
      case 'single': {
        const id = typeof raw === 'string' ? raw : '';
        if (id && !question.choices.some((choice) => choice.id === id)) {
          return { ok: false, error: `"${question.label}" has an unknown choice.` };
        }
        if (id) answer = { choices: [id] };
        break;
      }
      case 'multiple': {
        const ids = Array.isArray(raw) ? raw.map(String) : [];
        if (ids.some((id) => !question.choices.some((choice) => choice.id === id))) {
          return { ok: false, error: `"${question.label}" has an unknown choice.` };
        }
        if (ids.length) answer = { choices: ids };
        break;
      }
      case 'date': {
        const text = typeof raw === 'string' ? raw.trim() : '';
        if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return { ok: false, error: `"${question.label}" must be a date.` };
        if (text) answer = { date: text };
        break;
      }
      case 'datetime': {
        const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(typeof raw === 'string' ? raw : '');
        if (raw && !match) return { ok: false, error: `"${question.label}" must be a date and time.` };
        if (match) answer = { date: match[1], time: match[2] };
        break;
      }
      case 'time': {
        const text = typeof raw === 'string' ? raw.trim() : '';
        if (text && !/^\d{2}:\d{2}$/.test(text)) return { ok: false, error: `"${question.label}" must be a time.` };
        if (text) answer = { time: text };
        break;
      }
      default:
        // Answered in Jira; a required one still empty blocks submitting.
        if (question.required && question.value === null) missing.push(question.label);
        continue;
    }

    if (answer) answers[question.id] = answer;
    else if (question.required) missing.push(question.label);
  }

  if (missing.length && requireAll) {
    return { ok: false, error: `Answer "${missing[0]}"${missing.length > 1 ? ` and ${missing.length - 1} more` : ''}.` };
  }
  return { ok: true, answers };
}
