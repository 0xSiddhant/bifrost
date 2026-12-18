import { useMemo } from 'react';
import { copyText } from '../../core/copy';
import { notify } from '../../core/notify';
import { saveText } from '../../core/saveBlob';
import { Button } from '../../core/ui/Button';
import { Input, Select } from '../../core/ui/Field';
import { DownloadIcon } from '../../core/ui/icons';
import raw from './data/licenses.json?raw';
import type { LicenseData, RuleKind } from './data/types';
import {
  LICENSE_FIELDS,
  RULE_HEADINGS,
  describeRules,
  fillLicense,
  leftoverPlaceholders,
  licenseFields,
  orderLicenses,
  unfilledFields,
  type LicenseField,
  type LicenseValues,
} from './boilerplate';
import { SnapshotFooter } from './SnapshotFooter';

let parsed: LicenseData | null = null;

/** Parsed on first show and kept; see `GitignorePane`'s `snapshot`. */
function snapshot(): LicenseData {
  parsed ??= JSON.parse(raw) as LicenseData;
  return parsed;
}

const KINDS: RuleKind[] = ['permissions', 'conditions', 'limitations'];

const INPUT_TYPES: Partial<Record<LicenseField, string>> = { email: 'email', projecturl: 'url' };

const labelFor = (field: LicenseField) =>
  LICENSE_FIELDS.find((entry) => entry.key === field)?.label ?? field;

/** "copyright holder", "copyright holder and project name". */
function listOf(fields: LicenseField[]): string {
  const words = fields.map((field) => labelFor(field).toLowerCase());
  return words.length < 2
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

export interface LicensePaneProps {
  /** GitHub's key for the licence shown; an unknown one shows the first. */
  licenseKey: string;
  onLicense: (key: string) => void;
  values: LicenseValues;
  onValues: (values: LicenseValues) => void;
}

/**
 * The License pane (PLAN-47): GitHub's licences, featured first, filled where
 * GitHub fills them (`[year]`, `[fullname]` and the rest of its fields) and
 * otherwise verbatim. The summary is GitHub's own wording (CC BY 3.0), shown
 * for information, never as advice. The page holds the licence (in the URL)
 * and the fields, so switching files keeps them.
 */
export function LicensePane({
  licenseKey,
  onLicense: setKey,
  values,
  onValues: setValues,
}: LicensePaneProps) {
  const data = snapshot();
  const ordered = useMemo(() => orderLicenses(data.licenses), [data]);

  const license = ordered.find((entry) => entry.key === licenseKey) ?? ordered[0];
  if (!license) return null; // Unreachable: the data test holds the snapshot to 30 or more.

  const fields = licenseFields(license.body);
  const text = fillLicense(license.body, values);
  const unfilled = unfilledFields(license.body, values);
  const fieldTokens = new Set(fields.map((field) => `[${field}]`));
  const leftovers = leftoverPlaceholders(text).filter((token) => !fieldTokens.has(token));
  const rules = describeRules(license, data.rules);
  const featured = ordered.filter((entry) => entry.featured);
  const others = ordered.filter((entry) => !entry.featured);

  const setField = (field: LicenseField, value: string) => setValues({ ...values, [field]: value });

  const copy = async () => {
    if (await copyText(text)) notify.ok(`Copied the ${license.name}`);
    else notify.error('Could not reach the clipboard — select the text and copy it by hand.');
  };

  // octet-stream: Chromium saves a text/plain `LICENSE` as `LICENSE.txt`.
  const download = () => saveText(text, 'LICENSE', 'application/octet-stream');

  return (
    <div className="boil-pair">
      <div className="boil-picker">
        <Select
          label="License"
          value={license.key}
          onChange={(event) => setKey(event.target.value)}
        >
          <optgroup label="Featured by GitHub">
            {featured.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="More licences">
            {others.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.name}
              </option>
            ))}
          </optgroup>
        </Select>
        <p className="caption">
          {license.spdxId && <code className="boil-spdx">{license.spdxId}</code>}{' '}
          {license.description}
        </p>

        {fields.length > 0 && (
          <div className="boil-fields">
            {fields.map((field) => (
              <Input
                key={field}
                label={labelFor(field)}
                type={INPUT_TYPES[field] ?? 'text'}
                inputMode={field === 'year' ? 'numeric' : undefined}
                autoComplete={field === 'fullname' ? 'name' : field === 'email' ? 'email' : 'off'}
                value={values[field] ?? ''}
                onChange={(event) => setField(field, event.target.value)}
              />
            ))}
          </div>
        )}

        <div className="boil-rules">
          {KINDS.map((kind) => (
            <section key={kind} className={`boil-rules__group boil-rules__group--${kind}`}>
              <h4 className="boil-rules__title">{RULE_HEADINGS[kind]}</h4>
              {rules[kind].length === 0 ? (
                <p className="caption">None</p>
              ) : (
                <ul className="boil-rules__list">
                  {rules[kind].map((rule) => (
                    <li key={rule.key}>
                      <span className="boil-rules__label">{rule.label}</span>
                      {rule.description && (
                        <span className="boil-rules__meaning">{rule.description}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
        <p className="caption">
          A summary for information, not legal advice: the licence text is what counts.
        </p>
      </div>

      <div className="boil-result">
        <div className="boil-bar">
          <span className="boil-filename mono">LICENSE</span>
          <span className="boil-bar__spacer" />
          <Button size="sm" onClick={copy}>
            Copy
          </Button>
          <Button variant="ghost" size="sm" onClick={download}>
            <DownloadIcon size={16} /> Download
          </Button>
        </div>
        {/* Always in the page, empty when all is filled, so the line is announced as it changes. */}
        <p className="boil-unfilled" role="status">
          {unfilled.length > 0
            ? `Not filled in yet: ${listOf(unfilled)}. The text keeps ${unfilled.map((field) => `[${field}]`).join(', ')} until you do.`
            : ''}
        </p>
        <pre
          className="boil-output mono"
          role="region"
          tabIndex={0}
          aria-label={`The ${license.name} text`}
        >
          {text}
        </pre>
        {leftovers.length > 0 && (
          <p className="caption">
            Left as published:{' '}
            {leftovers.map((token, index) => (
              <span key={token}>
                {index > 0 && ', '}
                <code>{token}</code>
              </span>
            ))}
            . They belong to the licence’s own instructions, such as a notice for each source file,
            not to the <code>LICENSE</code> file.
          </p>
        )}
        <SnapshotFooter
          what="Licence texts, descriptions and rules"
          source={data.source}
          generatedAt={data.generatedAt}
          terms={
            <>
              descriptions and rules by GitHub, Inc. and contributors,{' '}
              <a
                href="https://creativecommons.org/licenses/by/3.0/"
                target="_blank"
                rel="noreferrer noopener"
              >
                CC BY 3.0
              </a>
            </>
          }
        />
      </div>
    </div>
  );
}
