import { describe, expect, it } from 'vitest';
import { scriptName } from './name';

describe('scriptName', () => {
  it('names a script after its first function', () => {
    expect(scriptName('function add(a, b) { return a + b; }')).toBe('add');
    expect(scriptName('export default async function load() {}')).toBe('load');
    expect(scriptName('function* ids() { yield 1; }')).toBe('ids');
  });

  it('counts a function or arrow bound to a name as a function', () => {
    expect(scriptName('const add = (a, b) => a + b;')).toBe('add');
    expect(scriptName('export const fetchUser = async (id) => id;')).toBe('fetchUser');
    expect(scriptName('let double = n => n * 2;')).toBe('double');
    expect(scriptName('var parse = function inner() {};')).toBe('parse');
  });

  it('names a script after a class', () => {
    expect(scriptName('class Cart { total() { return 0; } }')).toBe('Cart');
    expect(scriptName('const A = class extends Base {}; class Basket {}')).toBe('Basket');
  });

  it('takes whichever function or class comes first', () => {
    expect(scriptName('class Cart {}\nfunction helper() {}')).toBe('Cart');
    expect(scriptName('function helper() {}\nclass Cart {}')).toBe('helper');
  });

  it('prefers a function to a variable declared before it', () => {
    expect(scriptName('const TAX = 0.2;\nfunction total(items) {}')).toBe('total');
  });

  it('falls back to the first top-level variable', () => {
    expect(scriptName('const prices = [1, 2];\nconsole.log(prices);')).toBe('prices');
    expect(scriptName('for (let i = 0; i < 3; i++) {}\nlet sum = 0;')).toBe('sum');
    expect(scriptName('items.forEach((x) => { const local = x; });')).toBeNull();
  });

  it('reads no names from comments, strings, templates or regexes', () => {
    expect(
      scriptName(
        [
          '// function commented() {}',
          '/* class Hidden {} */',
          'log("function quoted() {}", `${"const templated = 1"}`);',
          'const re = /function regexed/;',
        ].join('\n'),
      ),
    ).toBe('re');
  });

  it('passes over one-character names', () => {
    expect(scriptName('const x = 1; const total = x;')).toBe('total');
    expect(scriptName('function f() {} function run() {}')).toBe('run');
  });

  it('reads unicode names', () => {
    expect(scriptName('function grüße() {}')).toBe('grüße');
  });

  it('gives null when the code names nothing', () => {
    expect(scriptName('')).toBeNull();
    expect(scriptName('console.log("from the hearth"); 6 * 7')).toBeNull();
    expect(scriptName('(async () => { const res = await fetch(url); })();')).toBeNull();
    expect(scriptName('const { a, b } = obj;')).toBeNull();
  });

  it('copes with a regex still being typed', () => {
    expect(scriptName('/')).toBeNull();
    expect(scriptName('const pattern = /')).toBe('pattern');
  });

  it('reads only the head of a very long script', () => {
    const filler = `/*${'x'.repeat(70 * 1024)}*/\n`;
    expect(scriptName(`${filler}function late() {}`)).toBeNull();
    expect(scriptName(`function early() {}\n${filler}`)).toBe('early');
  });
});
