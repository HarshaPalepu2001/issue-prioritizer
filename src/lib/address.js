// Helpers for reading the "Customer Address" custom field.
//
// The field can come back from Jira in several shapes depending on how it was
// configured: a plain string, an object with `value`/`text`, or rich text in
// Atlassian Document Format (ADF), which is a tree of nodes with `content`
// arrays. This module flattens all of those into a single line of text.
// It has no Forge imports so it can be unit tested with plain Node.

/**
 * Turn any supported address field value into a trimmed string.
 * Returns '' when nothing usable is found.
 */
export function extractAddressText(value) {
  if (!value) return '';

  if (typeof value === 'string') {
    // A multi-line address ("Paragraph" field) becomes one line, with the
    // line breaks turned into commas: "12 MG Road, Bengaluru 560001".
    return value
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/,+$/, ''))
      .filter(Boolean)
      .join(', ')
      .replace(/\s{2,}/g, ' ');
  }

  if (typeof value === 'object') {
    if (typeof value.value === 'string') {
      return value.value.trim();
    }

    if (typeof value.text === 'string') {
      return value.text.trim();
    }

    // ADF: walk every child node and join their text with spaces.
    if (Array.isArray(value.content)) {
      return value.content
        .map((item) => extractAddressText(item))
        .filter(Boolean)
        .join(' ')
        .trim();
    }
  }

  return '';
}
