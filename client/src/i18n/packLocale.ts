import type { ObjectExpression } from 'estree';
import type { Plugin } from 'vite';
import { EN_TEXT } from './recipes';

const indices = new Map(Object.keys(EN_TEXT).map((key, i) => [key, i]));

// Keep source order. A number starts a new run of consecutive English keys.
// Leave unexpected expressions and user-defined extensions completely intact.
export function packLocale(strings: ObjectExpression) {
  const packed: (string | number)[] = [];
  const seen = new Set<number>();
  let cursor = 0;
  for (const p of strings.properties) {
    if (p.type !== 'Property' || p.computed || p.kind !== 'init' ||
        p.key.type !== 'Literal' || typeof p.key.value !== 'string') return;
    const index = indices.get(p.key.value);
    if (index === undefined || seen.has(index)) return;
    seen.add(index);
    const v = p.value;
    const text = v.type === 'Literal' ? v.value
      : v.type === 'TemplateLiteral' && !v.expressions.length ? v.quasis[0].value.cooked : null;
    if (typeof text !== 'string') return;
    if (cursor !== index) packed.push(index);
    packed.push(text);
    cursor = index + 1;
  }
  return packed;
}

// Only pack final ES chunks loaded exclusively through layers.ts. No new
// runtime imports, and no changes to authoring, direct imports or tests.
export const compactLocales: Plugin = {
  name: 'compact-locales',
  apply: 'build',
  renderChunk(code, chunk, options) {
    const id = chunk.facadeModuleId;
    if (!id || !chunk.isDynamicEntry || !/\/src\/i18n\/\w+\.ts$/.test(id) ||
        options.sourcemap || this.meta.watchMode) return;
    const info = this.getModuleInfo(id);
    if (!info || info.importers.length || info.dynamicImporters.length !== 1 ||
        !info.dynamicImporters[0].endsWith('/src/i18n/layers.ts')) return;
    for (const stmt of this.parse(code).body) {
      if (stmt.type !== 'VariableDeclaration') continue;
      for (const { init } of stmt.declarations) {
        if (init?.type !== 'ObjectExpression') continue;
        for (const p of init.properties) {
          if (p.type !== 'Property' || p.computed || p.key.type !== 'Identifier' ||
              p.key.name !== 'strings' || p.value.type !== 'ObjectExpression') continue;
          const packed = packLocale(p.value);
          if (!packed) return;
          const { start, end } = p.value as ObjectExpression & { start: number; end: number };
          return code.slice(0, start) + JSON.stringify(packed) + code.slice(end);
        }
      }
    }
  },
};
