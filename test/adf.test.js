import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToText } from '../src/lib/adf.js';
import { extractAddressText } from '../src/lib/address.js';

test('adfToText keeps paragraphs and list items on their own lines', () => {
  const doc = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'AC is not cooling.' }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Unit 2' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Since Monday' }] }] }
        ]
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Call ' },
          { type: 'mention', attrs: { text: '@Ravi' } },
          { type: 'hardBreak' },
          { type: 'text', text: 'before visiting.' }
        ]
      }
    ]
  };

  assert.equal(adfToText(doc), 'AC is not cooling.\n\n• Unit 2\n\n• Since Monday\n\nCall @Ravi\nbefore visiting.');
});

test('adfToText accepts plain strings, ignores empty values and truncates', () => {
  assert.equal(adfToText('  hello  '), 'hello');
  assert.equal(adfToText(null), '');
  assert.equal(adfToText(42), '');
  assert.equal(adfToText('abcdefghij', 5), 'abcd…');
});

test('extractAddressText joins a multi-line address with commas', () => {
  assert.equal(extractAddressText('12, MG Road,\n  Indiranagar\n\nBengaluru 560038 '), '12, MG Road, Indiranagar, Bengaluru 560038');
});
