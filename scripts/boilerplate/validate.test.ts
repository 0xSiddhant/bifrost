import { describe, expect, it } from 'vitest';
import type {
  GitignoreData,
  LicenseData,
  LicenseRecord,
} from '../../client/src/features/boilerplate/data/types.js';
import { MIN_LICENSES, MIN_TEMPLATES, validateGitignore, validateLicenses } from './validate.js';

const COMMIT = 'a'.repeat(40);

function gitignore(): GitignoreData {
  const templates: GitignoreData['templates'] = ['Swift', 'Node', 'Python'].map((name) => ({
    id: name,
    name,
    group: 'root',
    body: `# ${name}\n`,
  }));
  templates.push({ id: 'Global/macOS', name: 'macOS', group: 'global', body: '.DS_Store\n' });
  for (let i = templates.length; i < MIN_TEMPLATES; i += 1) {
    templates.push({ id: `T${i}`, name: `T${i}`, group: 'root', body: 'x\n' });
  }
  return {
    generatedAt: '2026-12-17',
    source: { repo: 'github/gitignore', commit: COMMIT, license: 'CC0-1.0' },
    templates,
  };
}

function license(key: string, over: Partial<LicenseRecord> = {}): LicenseRecord {
  return {
    key,
    name: key.toUpperCase(),
    spdxId: key.toUpperCase(),
    featured: false,
    description: 'A licence.',
    permissions: ['commercial-use'],
    conditions: [],
    limitations: ['patent-use'],
    body: 'Text\n',
    ...over,
  };
}

function licenses(): LicenseData {
  const list = ['mit', 'apache-2.0', 'gpl-3.0'].map((key) => license(key, { featured: true }));
  for (let i = list.length; i < MIN_LICENSES; i += 1) list.push(license(`l${i}`));
  return {
    generatedAt: '2026-12-17',
    source: { repo: 'github/choosealicense.com', commit: COMMIT, license: 'CC-BY-3.0' },
    rules: {
      permissions: [{ key: 'commercial-use', label: 'Commercial use', description: 'Yes.' }],
      conditions: [{ key: 'include-copyright', label: 'Notice', description: 'Keep it.' }],
      limitations: [{ key: 'patent-use', label: 'Patent use', description: 'None.' }],
    },
    licenses: list,
  };
}

describe('validateGitignore', () => {
  it('passes a whole snapshot', () => expect(validateGitignore(gitignore())).toEqual([]));

  it('lists every problem at once', () => {
    const data = gitignore();
    data.generatedAt = '2026-13-45';
    data.source.commit = 'abc';
    data.templates = data.templates.filter((t) => t.id !== 'Swift');
    data.templates.push({ ...data.templates[0]!, body: '  \n' });
    expect(validateGitignore(data)).toEqual([
      'gitignore: generatedAt "2026-13-45"',
      'gitignore: source.commit "abc"',
      'gitignore: "Node" twice',
      'gitignore: "Node" is empty',
      'gitignore: "Swift" is missing',
    ]);
  });

  it('refuses too few templates and an id that disagrees with its group', () => {
    const data = gitignore();
    data.templates = data.templates.slice(0, 10);
    data.templates.push({ id: 'macOS', name: 'macOS', group: 'global', body: 'x\n' });
    expect(validateGitignore(data)).toEqual([
      `gitignore: 11 templates, expected at least ${MIN_TEMPLATES}`,
      'gitignore: "macOS" id, name and group disagree',
    ]);
  });
});

describe('validateLicenses', () => {
  it('passes a whole snapshot', () => expect(validateLicenses(licenses())).toEqual([]));

  it('refuses a rule key the wording lacks, per kind', () => {
    const data = licenses();
    // patent-use is a limitation here, not a permission: the kinds are separate.
    data.licenses[3] = license('l3', { permissions: ['patent-use'] });
    expect(validateLicenses(data)).toEqual([
      'licenses: "l3" names permissions rule "patent-use", which rules.yml lacks',
    ]);
  });

  it('refuses a missing required licence, none featured, too few and an empty text', () => {
    const data = licenses();
    data.licenses = data.licenses
      .filter((l) => l.key !== 'gpl-3.0')
      .map((l) => ({ ...l, featured: false }))
      .slice(0, 5);
    data.licenses[0] = { ...data.licenses[0]!, body: '\n' };
    expect(validateLicenses(data)).toEqual([
      `licenses: 5 licences, expected at least ${MIN_LICENSES}`,
      'licenses: "mit" has no text',
      'licenses: none is featured',
      'licenses: "gpl-3.0" is missing',
    ]);
  });

  it('refuses an empty or repeated rule list', () => {
    const data = licenses();
    data.rules.conditions = [];
    data.rules.permissions.push(data.rules.permissions[0]!);
    expect(validateLicenses(data)).toEqual([
      'licenses: permissions rule "commercial-use" twice',
      'licenses: no conditions rules',
    ]);
  });
});
