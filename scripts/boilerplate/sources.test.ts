import { describe, expect, it } from 'vitest';
import {
  SourceError,
  byCodePoint,
  catalogueContentLicense,
  gitignoreRepoLicense,
  licenseFromFile,
  rulesFromYaml,
  scanPlaceholders,
  templateFromFile,
  toLf,
} from './sources.js';

const MIT = `---
title: MIT License
spdx-id: MIT
featured: true
hidden: false

description: A short and simple permissive license.

how: Create a text file.

using:
  Babel: https://github.com/babel/babel/blob/master/LICENSE

permissions:
  - commercial-use
  - modifications

conditions:
  - include-copyright

limitations:
  - liability
  - warranty

---

MIT License

Copyright (c) [year] [fullname]

Permission is hereby granted.

`;

describe('templateFromFile', () => {
  it('reads a root template, keeping its text', () => {
    expect(templateFromFile('Swift.gitignore', '# Xcode\nbuild/\n')).toEqual({
      id: 'Swift',
      name: 'Swift',
      group: 'root',
      body: '# Xcode\nbuild/\n',
    });
  });

  it('gives a Global/ template its path as the id, so names cannot collide', () => {
    expect(templateFromFile('Global/macOS.gitignore', '.DS_Store\n')).toMatchObject({
      id: 'Global/macOS',
      name: 'macOS',
      group: 'global',
    });
  });

  it('keeps names with dots and pluses whole', () => {
    expect(templateFromFile('C++.gitignore', '*.o\n')?.id).toBe('C++');
    expect(templateFromFile('Global/JetBrains.gitignore', '.idea/\n')?.name).toBe('JetBrains');
  });

  it('turns only \\r\\n into \\n: macOS has a lone \\r inside a pattern', () => {
    const body = templateFromFile('Global/macOS.gitignore', 'Icon[\r]\r\n.DS_Store\r\n')?.body;
    expect(body).toBe('Icon[\r]\n.DS_Store\n');
  });

  it('ignores community/, deeper paths, other files and an extension alone', () => {
    expect(templateFromFile('community/AWS/CDK.gitignore', 'x')).toBeNull();
    expect(templateFromFile('Global/Sub/x.gitignore', 'x')).toBeNull();
    expect(templateFromFile('README.md', 'x')).toBeNull();
    expect(templateFromFile('.gitignore', 'x')).toBeNull();
  });
});

describe('toLf and byCodePoint', () => {
  it('leaves \\n alone', () => expect(toLf('a\nb\r\nc\r')).toBe('a\nb\nc\r'));
  it('orders by code point, not locale', () => {
    expect(['b', 'B', 'a', 'C++', 'C'].sort(byCodePoint)).toEqual(['B', 'C', 'C++', 'a', 'b']);
  });
});

describe('the source licences', () => {
  it('accepts github/gitignore only while it is CC0', () => {
    expect(gitignoreRepoLicense('CC0 1.0 Universal\n\nStatement of Purpose')).toBe('CC0-1.0');
    expect(gitignoreRepoLicense('MIT License\n')).toBeNull();
  });

  it('accepts the catalogue only while its README says the content is CC BY 3.0', () => {
    const readme =
      'The content of this project itself is licensed under the [Creative Commons Attribution 3.0 Unported license](https://creativecommons.org/licenses/by/3.0/), and the code under MIT.';
    expect(catalogueContentLicense(readme)).toBe('CC-BY-3.0');
    expect(catalogueContentLicense(readme.replace('3.0', '4.0'))).toBeNull();
  });
});

describe('licenseFromFile', () => {
  it('reads the front matter and the text', () => {
    expect(licenseFromFile('mit', MIT)).toEqual({
      key: 'mit',
      name: 'MIT License',
      spdxId: 'MIT',
      featured: true,
      description: 'A short and simple permissive license.',
      permissions: ['commercial-use', 'modifications'],
      conditions: ['include-copyright'],
      limitations: ['liability', 'warranty'],
      body: 'MIT License\n\nCopyright (c) [year] [fullname]\n\nPermission is hereby granted.\n',
    });
  });

  it("keeps a body's leading indentation and ends it with one newline", () => {
    const indented = MIT.replace('MIT License\n\nCopyright', '        Apache License\n\nCopyright');
    expect(licenseFromFile('x', indented).body.startsWith('        Apache License\n')).toBe(true);
  });

  it('reads a file with \\r\\n endings the same', () => {
    expect(licenseFromFile('mit', MIT.replace(/\n/g, '\r\n'))).toEqual(licenseFromFile('mit', MIT));
  });

  it('is not featured unless it says so, and has empty rule lists when none are given', () => {
    const plain = MIT.replace('featured: true\n', '').replace(/permissions:[\s\S]*?\n---/, '---');
    const record = licenseFromFile('plain', plain);
    expect(record.featured).toBe(false);
    expect(record.permissions).toEqual([]);
    expect(record.limitations).toEqual([]);
  });

  it('refuses a file without front matter, without a title or without text', () => {
    expect(() => licenseFromFile('a', 'MIT License\n')).toThrow(SourceError);
    expect(() => licenseFromFile('b', MIT.replace('title: MIT License\n', ''))).toThrow(/title/);
    expect(() => licenseFromFile('c', MIT.slice(0, MIT.lastIndexOf('---\n') + 4))).toThrow(
      /no licence text/,
    );
  });
});

describe('rulesFromYaml', () => {
  const RULES = `permissions:
- description: May be used commercially.
  label: Commercial use
  tag: commercial-use
conditions:
- description: Include the notice.
  label: License and copyright notice
  tag: include-copyright
limitations:
- description: No patent rights.
  label: Patent use
  tag: patent-use
`;

  it("reads each kind with GitHub's label and meaning", () => {
    expect(rulesFromYaml(RULES)).toEqual({
      permissions: [
        {
          key: 'commercial-use',
          label: 'Commercial use',
          description: 'May be used commercially.',
        },
      ],
      conditions: [
        {
          key: 'include-copyright',
          label: 'License and copyright notice',
          description: 'Include the notice.',
        },
      ],
      limitations: [{ key: 'patent-use', label: 'Patent use', description: 'No patent rights.' }],
    });
  });

  it('refuses a missing kind or a rule without a label', () => {
    expect(() => rulesFromYaml(RULES.replace(/limitations:[\s\S]*/, ''))).toThrow(/limitations/);
    expect(() => rulesFromYaml(RULES.replace('  label: Commercial use\n', ''))).toThrow(/label/);
  });
});

describe('scanPlaceholders', () => {
  it("names GitHub's fields in GitHub's order, and lists other bracketed tokens", () => {
    expect(scanPlaceholders('(c) [year] [fullname] for [project] at [projecturl] [email]')).toEqual(
      {
        fields: ['fullname', 'email', 'project', 'year', 'projecturl'],
        others: [],
      },
    );
    expect(scanPlaceholders('Copyright [yyyy] [name of copyright owner]')).toEqual({
      fields: [],
      others: ['name of copyright owner', 'yyyy'],
    });
  });

  it('finds nothing in a licence without placeholders', () => {
    expect(scanPlaceholders('This is free and unencumbered software.')).toEqual({
      fields: [],
      others: [],
    });
  });
});
