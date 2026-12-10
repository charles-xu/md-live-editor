import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldSuppressWriteback,
  isRenderEquivalent,
  blankLineLayoutSignature,
  stripExtraBlankLines,
} from '../dist/sync.js';

/**
 * These pairs are what a WYSIWYG serializer loves to rewrite. None of them
 * changes what a reader sees, so the file must keep its original bytes.
 */
const cosmetic = [
  ['* a\n* b\n', '- a\n- b\n'], // bullet marker canonicalization
  ['+ a\n+ b\n', '- a\n- b\n'],
  // NOTE: `+ a` then `- b` really IS two separate lists under CommonMark, so
  // that pair must NOT be suppressed - the check refuses it, correctly.
  ['1. a\n2. b\n', '1. a\n1. b\n'], // ordered list renumbering
  ['- a\n  - b\n', '- a\n    - b\n'], // list indentation
  ['```js\nlet x = 1\n```\n', '~~~js\nlet x = 1\n~~~\n'], // fence character
  ['**bold**\n', '__bold__\n'], // emphasis marker
];

/**
 * Cosmetically equivalent in the rendered output, but the source line count
 * changes, so `preserve` mode cannot suppress them: the blank-line signature
 * differs. The write goes through and the block is rewritten once. Documented
 * here so the behaviour is a decision, not a surprise.
 */
const notSuppressibleInPreserveMode = [
  ['Title\n=====\n', '# Title\n'], // setext -> ATX drops a line
];

test('cosmetic round-trips are suppressed', () => {
  for (const [a, b] of cosmetic) {
    assert.ok(shouldSuppressWriteback(b, a, 'preserve'), `expected suppression for ${JSON.stringify([a, b])}`);
  }
});

test('setext to ATX is written through in preserve mode, suppressed in normalize mode', () => {
  for (const [a, b] of notSuppressibleInPreserveMode) {
    assert.ok(!shouldSuppressWriteback(b, a, 'preserve'), JSON.stringify([a, b]));
    assert.ok(shouldSuppressWriteback(b, a, 'normalize'), JSON.stringify([a, b]));
  }
});

test('real content edits are never suppressed', () => {
  const pairs = [
    ['# Title\n', '# Title2\n'],
    ['**bold**\n', 'bold\n'],
    ['[a](https://x.test)\n', '[a](https://y.test)\n'],
    ['```js\nconst a = 1\n```\n', '```js\nconst a = 2\n```\n'],
    ['- [ ] todo\n', '- [x] todo\n'],
    ['| a | b |\n|---|---|\n| 1 | 2 |\n', '| a | b |\n|---|---|\n| 1 | 3 |\n'],
    ['1. a\n2. b\n', '1. a\n1. a2\n'], // renumbering is cosmetic, content is not
    ['+ a\n- b\n', '- a\n- b\n'], // mixed markers really are two separate lists
  ];
  for (const [a, b] of pairs) {
    assert.ok(!shouldSuppressWriteback(b, a, 'preserve'), `must write through: ${JSON.stringify(b)}`);
  }
});

test('blank-line layout is a real edit in preserve mode', () => {
  const a = 'one\n\ntwo\n';
  const b = 'one\n\ntwo\n\n\nthree\n';
  assert.ok(!shouldSuppressWriteback(b, a, 'preserve'));
  assert.ok(shouldSuppressWriteback(a, a, 'preserve'));
});

test('blank-line signature counts newline runs', () => {
  assert.equal(blankLineLayoutSignature('a\n\nb\n'), '2,1');
  // CRLF must not be read as two runs of one
  assert.equal(blankLineLayoutSignature('a\r\n\r\nb\r\n'), '2,1');
});

test('raw HTML context is compared source-exactly', () => {
  const a = '<div style="white-space: pre">x  y</div>\n';
  const b = '<div style="white-space: pre">x y</div>\n';
  assert.ok(!isRenderEquivalent(a, b));
});

test('stripExtraBlankLines leaves fenced code alone', () => {
  const src = 'a\n\n\n\nb\n\n```js\nconst x = 1\n\n\nconst y = 2\n```\n\n\n';
  const out = stripExtraBlankLines(src);
  assert.match(out, /a\n\nb/);
  assert.ok(out.includes('const x = 1\n\n\nconst y = 2'), 'fence body must be untouched');
});
