import { describe, expect, it } from 'vitest';
import { convertCase, slugify } from './textCase';

describe('convertCase', () => {
  it('produces every form from one input', () => {
    expect(convertCase('http response code')).toEqual({
      camel: 'httpResponseCode',
      pascal: 'HttpResponseCode',
      snake: 'http_response_code',
      kebab: 'http-response-code',
      constant: 'HTTP_RESPONSE_CODE',
      title: 'Http Response Code',
      sentence: 'Http response code',
      slug: 'http-response-code',
      lower: 'http response code',
      upper: 'HTTP RESPONSE CODE',
    });
  });

  it('is idempotent — converting a form back to itself round-trips', () => {
    const first = convertCase('userIdToken');
    expect(convertCase(first.snake).camel).toBe('userIdToken');
    expect(convertCase(first.constant).camel).toBe('userIdToken');
    expect(convertCase(first.kebab).pascal).toBe('UserIdToken');
  });

  it('returns empty forms for empty input rather than stray separators', () => {
    const forms = convertCase('   ');
    expect(forms.camel).toBe('');
    expect(forms.snake).toBe('');
    expect(forms.title).toBe('');
    expect(forms.sentence).toBe('');
  });
});

describe('slugify', () => {
  it('folds diacritics to ASCII instead of dropping the letters', () => {
    expect(slugify('Crème Brûlée')).toBe('creme-brulee');
    expect(slugify('naïve café')).toBe('naive-cafe');
  });

  it('uses the same word split as every other form', () => {
    // Slugging the raw string would give "httpresponsecode" — there are no
    // separators in a camelCase input to slug on.
    expect(slugify('HTTPResponseCode')).toBe('http-response-code');
    expect(slugify('userIdToken')).toBe('user-id-token');
  });

  it('returns empty for a script that has no ASCII form', () => {
    expect(slugify('日本語')).toBe('');
  });

  it('collapses runs and trims the ends', () => {
    expect(slugify('  Hello,   World!!  ')).toBe('hello-world');
    expect(slugify('--already--slugged--')).toBe('already-slugged');
  });

  it('keeps digits and returns empty when nothing survives', () => {
    expect(slugify('Plan 18 — Toolbox')).toBe('plan-18-toolbox');
    expect(slugify('!!!')).toBe('');
  });
});
