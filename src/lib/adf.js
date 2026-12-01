// Turning Atlassian Document Format (ADF), the rich text Jira uses for
// descriptions and comments, into plain text the technician page can show
// safely with `textContent`. Pure functions, no Forge imports.
//
// ADF is a tree: { type: 'doc', content: [ { type: 'paragraph', content: [
// { type: 'text', text: 'Hello' } ] } ] }. Block nodes (paragraphs, headings,
// list items, ...) become separate lines; inline nodes are joined.

// Nodes that start a new line of text.
const BLOCK_NODES = new Set([
  'paragraph',
  'heading',
  'listItem',
  'blockquote',
  'codeBlock',
  'panel',
  'rule',
  'tableRow',
  'mediaSingle',
  'mediaGroup',
  'expand',
  'decisionItem',
  'taskItem'
]);

/** Text for an inline node that is not plain text (mentions, emoji, links). */
function inlineText(node) {
  const attrs = node.attrs || {};

  switch (node.type) {
    case 'text':
      return node.text || '';
    case 'hardBreak':
      return '\n';
    case 'mention':
    case 'emoji':
    case 'status':
      return attrs.text || '';
    case 'inlineCard':
    case 'blockCard':
      return attrs.url || '';
    case 'date':
      return Number.isFinite(Number(attrs.timestamp))
        ? new Date(Number(attrs.timestamp)).toISOString().slice(0, 10)
        : '';
    default:
      return '';
  }
}

function walk(node, out) {
  if (!node || typeof node !== 'object') return;

  if (Array.isArray(node.content)) {
    const isBlock = BLOCK_NODES.has(node.type);
    if (isBlock) out.push('\n');
    if (node.type === 'listItem') out.push('• ');

    for (const child of node.content) walk(child, out);

    if (isBlock) out.push('\n');
    return;
  }

  out.push(inlineText(node));
}

/**
 * Plain text of an ADF document (or a plain string, which some fields use).
 * Runs of blank lines are collapsed and the result is cut to `maxLength`
 * characters, ending with "…" when shortened. Returns '' for empty values.
 */
export function adfToText(value, maxLength = 2000) {
  let text;

  if (typeof value === 'string') {
    text = value;
  } else if (value && typeof value === 'object') {
    const out = [];
    walk(value, out);
    text = out.join('');
  } else {
    return '';
  }

  text = text
    .replace(/\r\n?/g, '\n')
    // A list item's text sits in its own paragraph; keep it next to the bullet.
    .replace(/• *\n+/g, '• ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}
