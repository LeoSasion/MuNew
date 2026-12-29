import { parseAst } from 'vite';
import { expect, it } from 'vitest';
import { packLocale } from './packLocale';
import { EN_TEXT } from './recipes';

function pack(source: string) {
  const stmt = parseAst('({' + source + '})').body[0];
  if (stmt.type === 'ExpressionStatement' && stmt.expression.type === 'ObjectExpression')
    return packLocale(stmt.expression);
  throw new Error('Invalid test fixture');
}

it('keeps translated text, original order and gaps without padding missing keys', () => {
  const [a, b, , d] = Object.keys(EN_TEXT);
  expect(pack(JSON.stringify({ [d]: 'À🔥\n%s', [a]: '{n}', [b]: '' }).slice(1, -1)))
    .toEqual([3, 'À🔥\n%s', 0, '{n}', '']);
});

it('leaves unfamiliar or non-literal tables untouched', () => {
  for (const text of [
    "'new.key':'x'", "'common.ok':'a','common.ok':'b'", "...other",
    "'common.ok': read()", "'common.ok': 3", "[key]: 'z'", "'__proto__': {}",
  ]) expect(pack(text)).toBeUndefined();
});
