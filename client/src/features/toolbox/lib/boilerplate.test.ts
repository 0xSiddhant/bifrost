import { describe, expect, it } from 'vitest';
import type { GitignoreTemplate, LicenseRecord } from '../data/types';
import {
  composeGitignore,
  currentYear,
  describeRules,
  fillLicense,
  filterTemplates,
  groupTemplates,
  hasLoneCarriageReturn,
  leftoverPlaceholders,
  licenseFields,
  orderLicenses,
  unfilledFields,
} from './boilerplate';

const t = (id: string, body: string): GitignoreTemplate => {
  const global = id.startsWith('Global/');
  return { id, name: global ? id.slice(7) : id, group: global ? 'global' : 'root', body };
};

const TEMPLATES = [
  t('Swift', '# Xcode\nbuild/\n.DS_Store\n'),
  t('Global/macOS', '# General\n.DS_Store\nIcon[\r]\n\n\n'),
  t('Global/Xcode', '## User settings\nxcuserdata/\n!default.xcworkspace\n'),
  t('Node', 'node_modules/\n'),
  t('Global/JetBrains', '.idea/\n'),
];

describe('composeGitignore', () => {
  it('keeps the order picked, not the list order, each under its name', () => {
    expect(composeGitignore(['Global/Xcode', 'Swift'], TEMPLATES)).toBe(
      '### Xcode ###\n## User settings\nxcuserdata/\n!default.xcworkspace\n\n### Swift ###\n# Xcode\nbuild/\n.DS_Store\n',
    );
  });

  it('never removes a repeated line: order can change what a .gitignore means', () => {
    const text = composeGitignore(['Swift', 'Global/macOS'], TEMPLATES);
    expect(text.match(/^\.DS_Store$/gm)).toHaveLength(2);
  });

  it('keeps bodies verbatim, a lone \\r included, with one blank line between sections', () => {
    const text = composeGitignore(['Global/macOS', 'Node'], TEMPLATES);
    expect(text).toBe(
      '### macOS ###\n# General\n.DS_Store\nIcon[\r]\n\n### Node ###\nnode_modules/\n',
    );
    expect(text).not.toContain('\n\n\n');
    expect(hasLoneCarriageReturn(text)).toBe(true);
    expect(hasLoneCarriageReturn('a\r\nb\n')).toBe(false);
  });

  it('is empty for nothing picked, and skips an id the snapshot no longer has', () => {
    expect(composeGitignore([], TEMPLATES)).toBe('');
    expect(composeGitignore(['Gone', 'Node'], TEMPLATES)).toBe('### Node ###\nnode_modules/\n');
  });
});

describe('filterTemplates and groupTemplates', () => {
  it('matches every word against the path, ignoring case', () => {
    expect(filterTemplates('MAC', TEMPLATES).map((x) => x.id)).toEqual(['Global/macOS']);
    expect(filterTemplates('global x', TEMPLATES).map((x) => x.id)).toEqual(['Global/Xcode']);
    expect(filterTemplates('  ', TEMPLATES)).toHaveLength(TEMPLATES.length);
    expect(filterTemplates('cobol', TEMPLATES)).toEqual([]);
  });

  it('splits the two groups and sorts each by name, ignoring case', () => {
    const groups = groupTemplates(TEMPLATES);
    expect(groups.root.map((x) => x.id)).toEqual(['Node', 'Swift']);
    expect(groups.global.map((x) => x.id)).toEqual([
      'Global/JetBrains',
      'Global/macOS',
      'Global/Xcode',
    ]);
  });
});

const MIT = 'MIT License\n\nCopyright (c) [year] [fullname]\n\nPermission is hereby granted.\n';
const NCSA =
  'Copyright (c) [year] [fullname]. All rights reserved.\n\nDeveloped by: [project]\n[fullname]\n[projecturl]\n';
const APACHE = 'Apache License\n\nAPPENDIX\n\n   Copyright [yyyy] [name of copyright owner]\n';

describe('the licence fill', () => {
  it('fills the year and the holder, and nothing else', () => {
    expect(fillLicense(MIT, { year: '2026', fullname: 'Ada Lovelace' })).toBe(
      'MIT License\n\nCopyright (c) 2026 Ada Lovelace\n\nPermission is hereby granted.\n',
    );
    expect(fillLicense(APACHE, { year: '2026', fullname: 'Ada' })).toBe(APACHE);
  });

  it('fills every occurrence of each field GitHub fills', () => {
    const filled = fillLicense(NCSA, {
      year: '2026',
      fullname: 'Ada',
      project: 'Engine',
      projecturl: 'https://e.example',
    });
    expect(filled).toBe(
      'Copyright (c) 2026 Ada. All rights reserved.\n\nDeveloped by: Engine\nAda\nhttps://e.example\n',
    );
  });

  it('keeps an empty field as its token, and says which are unfilled', () => {
    expect(fillLicense(MIT, { year: '2026', fullname: '  ' })).toContain('2026 [fullname]');
    expect(unfilledFields(MIT, { year: '2026', fullname: '' })).toEqual(['fullname']);
    expect(unfilledFields(MIT, { year: '2026', fullname: 'Ada' })).toEqual([]);
  });

  it('asks only for the fields a licence has, in a fixed order', () => {
    expect(licenseFields(MIT)).toEqual(['year', 'fullname']);
    expect(licenseFields(NCSA)).toEqual(['year', 'fullname', 'project', 'projecturl']);
    expect(licenseFields('This is free and unencumbered software.\n')).toEqual([]);
  });

  it('lists the placeholders left in the text, once each, in order', () => {
    expect(leftoverPlaceholders(APACHE)).toEqual(['[yyyy]', '[name of copyright owner]']);
    expect(
      leftoverPlaceholders('  <one line>\n Copyright (C) <year>  <name of author>\n <year>'),
    ).toEqual(['<one line>', '<year>', '<name of author>']);
    expect(leftoverPlaceholders(fillLicense(MIT, { year: '2026' }))).toEqual(['[fullname]']);
  });

  it("does not take a licence's own bracketed letters for a placeholder", () => {
    expect(
      leftoverPlaceholders('Ce[a] C[nrs] I[nria] L[ogiciel] L[ibre]; see [1] and [ISO]'),
    ).toEqual([]);
  });

  it("defaults the year to this browser's", () => {
    expect(currentYear(new Date(2031, 5, 1))).toBe('2031');
  });
});

const licence = (key: string, name: string, featured = false): LicenseRecord => ({
  key,
  name,
  spdxId: null,
  featured,
  description: '',
  permissions: ['commercial-use', 'patent-use'],
  conditions: [],
  limitations: ['patent-use', 'mystery'],
  body: '',
});

describe('orderLicenses and describeRules', () => {
  it('puts the featured licences first, each part by name', () => {
    const ordered = orderLicenses([
      licence('zlib', 'zlib License'),
      licence('mit', 'MIT License', true),
      licence('bsd', 'BSD 2-Clause'),
      licence('apache-2.0', 'Apache License 2.0', true),
    ]);
    expect(ordered.map((l) => l.key)).toEqual(['apache-2.0', 'mit', 'bsd', 'zlib']);
  });

  it('words each key by its own kind, and shows an unknown one as itself', () => {
    const rules = {
      permissions: [
        { key: 'patent-use', label: 'Patent use', description: 'Grants patent rights.' },
      ],
      conditions: [],
      limitations: [
        { key: 'patent-use', label: 'Patent use', description: 'Grants no patent rights.' },
      ],
    };
    const described = describeRules(licence('x', 'X'), rules);
    expect(described.permissions.map((r) => r.description)).toEqual(['', 'Grants patent rights.']);
    expect(described.limitations).toEqual([
      { key: 'patent-use', label: 'Patent use', description: 'Grants no patent rights.' },
      { key: 'mystery', label: 'mystery', description: '' },
    ]);
  });
});
