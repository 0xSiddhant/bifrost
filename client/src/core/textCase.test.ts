import { describe, expect, it } from 'vitest';
import { camelCase, splitWords } from './textCase';

describe('splitWords', () => {
  it('splits every convention into the same words', () => {
    const expected = ['http', 'response', 'code'];
    for (const input of [
      'httpResponseCode',
      'HttpResponseCode',
      'http_response_code',
      'http-response-code',
      'HTTP_RESPONSE_CODE',
      'http response code',
    ]) {
      expect(splitWords(input).map((w) => w.toLowerCase())).toEqual(expected);
    }
  });

  it('keeps a run of capitals together and cuts only its tail', () => {
    expect(splitWords('HTTPResponse')).toEqual(['HTTP', 'Response']);
    expect(splitWords('parseXMLFile')).toEqual(['parse', 'XML', 'File']);
    expect(splitWords('IOError')).toEqual(['IO', 'Error']);
  });

  it('keeps digits attached to their word', () => {
    expect(splitWords('base64Encode')).toEqual(['base64', 'Encode']);
    expect(splitWords('utf8')).toEqual(['utf8']);
  });

  it('drops punctuation runs instead of emitting empty words', () => {
    expect(splitWords('  hello___world -- again ')).toEqual(['hello', 'world', 'again']);
    expect(splitWords('')).toEqual([]);
    expect(splitWords('---')).toEqual([]);
  });

  it('does not split a word on its own accent', () => {
    expect(splitWords('Crème Brûlée')).toEqual(['Crème', 'Brûlée']);
    expect(splitWords('naïveApproach')).toEqual(['naïve', 'Approach']);
  });
});

describe('camelCase', () => {
  it('joins the words, the first in lower case and the rest capitalized', () => {
    expect(camelCase('Runed Draupnir')).toBe('runedDraupnir');
    expect(camelCase('Golden Fleece of Colchis')).toBe('goldenFleeceOfColchis');
    expect(camelCase('JSON API notes')).toBe('jsonApiNotes');
    expect(camelCase('package-lock')).toBe('packageLock');
  });

  it('leaves camelCase as it is, and lowers a leading capital', () => {
    expect(camelCase('calculateTotal')).toBe('calculateTotal');
    expect(camelCase('ShoppingCart')).toBe('shoppingCart');
  });

  it('keeps combining marks with their letter', () => {
    expect(camelCase('नमस्ते दुनिया')).toBe('नमस्तेदुनिया');
    expect(camelCase('Cre\u0300me bru\u0302le\u0301e')).toBe('cre\u0300meBru\u0302le\u0301e');
  });

  it('is empty when there are no words', () => {
    expect(camelCase('')).toBe('');
    expect(camelCase(' -- / . ')).toBe('');
  });
});
