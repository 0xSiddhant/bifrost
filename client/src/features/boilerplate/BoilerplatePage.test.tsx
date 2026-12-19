// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { BOILERPLATE_PANE_CHUNKS, BoilerplatePage } from './BoilerplatePage';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const saver = vi.hoisted(() => ({ saveText: vi.fn(), saveBlob: vi.fn() }));
vi.mock('../../core/saveBlob', () => saver);
const clipboard = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));
vi.mock('../../core/copy', () => clipboard);

/** The page keeps the file and the licence in the URL; this reads it back. */
let search = '';
function LocationProbe() {
  search = useLocation().search;
  return null;
}

describe('BoilerplatePage', () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = async (url = '/boilerplate') => {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={[url]}>
          <BoilerplatePage />
          <LocationProbe />
        </MemoryRouter>,
      ),
    );
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    search = '';
    saver.saveText.mockReset();
    clipboard.copyText.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  /** Lets the lazy pane's chunk (and its data) arrive. */
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    expect(ready()).toBe(true);
  };

  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (element) =>
        element.textContent?.trim() === label || element.getAttribute('aria-label') === label,
    );
  const checkbox = (name: string) =>
    [...container.querySelectorAll<HTMLLabelElement>('label.boil-check')]
      .find((label) => label.textContent?.trim() === name)
      ?.querySelector('input');
  const output = () => container.querySelector('pre.boil-output')?.textContent ?? '';
  const inputLabelled = (label: string) => {
    const element = [...container.querySelectorAll('label')].find((l) => l.textContent === label);
    return element ? (document.getElementById(element.htmlFor) as HTMLInputElement | null) : null;
  };
  const type = (input: HTMLInputElement | null | undefined, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(input, value);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const choose = (select: HTMLSelectElement | null, value: string) => {
    act(() => {
      if (select) select.value = value;
      select?.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  describe('the .gitignore pane', () => {
    beforeEach(async () => {
      await render();
      await until(() => checkbox('Swift') !== undefined);
    });

    it('lists the two groups, and filters as the visitor types', () => {
      const legends = [...container.querySelectorAll('legend')].map((l) => l.textContent ?? '');
      expect(legends[0]).toMatch(/^Languages and frameworks \(\d+\)$/);
      expect(legends[1]).toMatch(/^Global: operating systems, editors and tools \(\d+\)$/);

      type(container.querySelector<HTMLInputElement>('input[type="search"]'), 'xcod');
      const names = [...container.querySelectorAll('label.boil-check')].map((l) =>
        l.textContent?.trim(),
      );
      expect(names).toEqual(['Xcode']);
      expect(container.querySelectorAll('legend')).toHaveLength(1);

      type(container.querySelector<HTMLInputElement>('input[type="search"]'), 'no such template');
      expect(container.textContent).toContain('No template matches “no such template”.');
    });

    it('combines the templates in the order picked, shows them as ordered chips, and removes one', () => {
      act(() => checkbox('Swift')?.click());
      act(() => checkbox('macOS')?.click());
      act(() => checkbox('Xcode')?.click());

      const chips = [...container.querySelectorAll('.boil-chips li')].map((li) => li.textContent);
      expect(chips).toEqual(['Swift', 'macOS', 'Xcode']);
      const headers = output().match(/^### .+ ###$/gm);
      expect(headers).toEqual(['### Swift ###', '### macOS ###', '### Xcode ###']);
      expect(container.textContent).toContain('3 picked, in this order');
      // macOS's Icon[\r] is kept, and the pane says what a paste can do to it.
      expect(output()).toContain('Icon[\r]');
      expect(container.textContent).toContain('Download keeps it exact');

      act(() => button('Remove macOS')?.click());
      expect(output().match(/^### .+ ###$/gm)).toEqual(['### Swift ###', '### Xcode ###']);
      expect(checkbox('macOS')?.checked).toBe(false);

      act(() => button('Clear')?.click());
      expect(container.querySelector('pre.boil-output')).toBeNull();
      expect(container.textContent).toContain('None picked yet');
    });

    it('copies exactly the text shown and downloads it as .gitignore', async () => {
      expect(button('Copy')?.disabled).toBe(true);
      act(() => checkbox('Node')?.click());
      await act(async () => button('Copy')?.click());
      expect(clipboard.copyText).toHaveBeenCalledWith(output());

      act(() => button('Download')?.click());
      expect(saver.saveText).toHaveBeenCalledWith(
        output(),
        '.gitignore',
        'application/octet-stream',
      );
    });

    it('keeps the picks and the filter when the visitor switches to License and back', async () => {
      type(container.querySelector<HTMLInputElement>('input[type="search"]'), 'py');
      act(() => checkbox('Python')?.click());
      act(() => button('License')?.click());
      await until(() => container.querySelector('select') !== null);
      expect(search).toBe('?file=license');

      act(() => button('.gitignore')?.click());
      await until(() => checkbox('Python') !== undefined);
      expect(search).toBe('');
      expect(checkbox('Python')?.checked).toBe(true);
      expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('py');
    });

    it('states where the templates came from', () => {
      expect(container.querySelector('.boil-source')?.textContent).toMatch(
        /^Templates from github\/gitignore @ [0-9a-f]{7}, as of \d{4}-\d{2}-\d{2} \(CC0\)\./,
      );
    });
  });

  describe('the License pane', () => {
    beforeEach(async () => {
      await render();
      act(() => button('License')?.click());
      await until(() => output() !== '');
    });

    const select = () => container.querySelector('select');

    it("lists GitHub's featured licences first", () => {
      const groups = [...(select()?.querySelectorAll('optgroup') ?? [])];
      expect(groups.map((g) => g.label)).toEqual(['Featured by GitHub', 'More licences']);
      const [featured, more] = groups;
      expect([...(featured?.querySelectorAll('option') ?? [])].map((o) => o.value)).toEqual([
        'apache-2.0',
        'gpl-3.0',
        'mit',
      ]);
      expect(more?.querySelectorAll('option').length).toBeGreaterThan(20);
      expect(select()?.value).toBe('mit');
    });

    it('fills the year and the holder, announcing the holder until it is given', () => {
      expect(inputLabelled('Year')?.value).toBe(String(new Date().getFullYear()));
      expect(output()).toContain(`Copyright (c) ${new Date().getFullYear()} [fullname]`);
      const status = container.querySelector('[role="status"].boil-unfilled');
      expect(status?.textContent).toBe(
        'Not filled in yet: copyright holder. The text keeps [fullname] until you do.',
      );

      type(inputLabelled('Year') as HTMLInputElement, '2024');
      type(inputLabelled('Copyright holder') as HTMLInputElement, 'Ada Lovelace');
      expect(output()).toContain('Copyright (c) 2024 Ada Lovelace');
      expect(status?.textContent).toBe('');
    });

    it('keeps the licence in the URL and the fields across a switch to .gitignore', async () => {
      choose(select(), 'bsd-3-clause');
      expect(search).toBe('?file=license&license=bsd-3-clause');
      type(inputLabelled('Copyright holder') as HTMLInputElement, 'Ada');
      act(() => button('.gitignore')?.click());
      await until(() => checkbox('Swift') !== undefined);
      act(() => button('License')?.click());
      await until(() => output() !== '');
      expect(select()?.value).toBe('bsd-3-clause');
      expect(output()).toContain('Ada');
      // The default licence leaves the URL clean.
      choose(select(), 'mit');
      expect(search).toBe('?file=license');
    });

    it('shows no fields for a licence without placeholders, and names what another leaves', () => {
      choose(select(), 'unlicense');
      expect(inputLabelled('Year')).toBeNull();
      expect(container.querySelector('.boil-fields')).toBeNull();

      choose(select(), 'apache-2.0');
      expect(container.textContent).toContain(
        'Left as published: [yyyy], [name of copyright owner].',
      );
    });

    it('asks for every field GitHub fills that the licence has', () => {
      choose(select(), 'ncsa');
      const labels = [...container.querySelectorAll('.boil-fields label')].map(
        (l) => l.textContent,
      );
      expect(labels).toEqual(['Year', 'Copyright holder', 'Project name', 'Project URL']);
    });

    it("summarises the licence in GitHub's wording, as information only", () => {
      const titles = [...container.querySelectorAll('.boil-rules__title')].map(
        (h) => h.textContent,
      );
      expect(titles).toEqual(['Permissions', 'Conditions', 'Limitations']);
      const labels = [...container.querySelectorAll('.boil-rules__label')].map(
        (s) => s.textContent,
      );
      expect(labels).toContain('Commercial use');
      expect(labels).toContain('License and copyright notice');
      expect(container.textContent).toContain('not legal advice');
      expect(container.querySelector('.boil-source')?.textContent).toContain('CC BY 3.0');
    });

    it('copies the filled text and downloads it as LICENSE', async () => {
      type(inputLabelled('Copyright holder') as HTMLInputElement, 'Ada');
      await act(async () => button('Copy')?.click());
      expect(clipboard.copyText).toHaveBeenCalledWith(output());
      act(() => button('Download')?.click());
      expect(saver.saveText).toHaveBeenCalledWith(output(), 'LICENSE', 'application/octet-stream');
    });
  });

  it('opens the file and the licence a link names', async () => {
    await render('/boilerplate?file=license&license=ncsa');
    await until(() => output() !== '');
    expect(container.querySelector('select')?.value).toBe('ncsa');
    expect(output()).toContain('University of Illinois/NCSA Open Source License');
  });

  it('shows the page head and the switch, with .gitignore first', async () => {
    await render();
    expect(container.querySelector('h2')?.textContent).toBe('Boilerplate');
    expect(button('.gitignore')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('License')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('turns a pane whose chunk cannot be fetched into a retry, not a crashed page', async () => {
    const real = BOILERPLATE_PANE_CHUNKS.license;
    const failing = vi
      .spyOn(BOILERPLATE_PANE_CHUNKS, 'license')
      .mockRejectedValueOnce(
        new TypeError('Failed to fetch dynamically imported module: /assets/LicensePane.js'),
      );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await render();
    act(() => button('License')?.click());
    await until(() => button('Try again') !== undefined);
    expect(container.textContent).toContain('The License templates could not be loaded.');
    // The switch is still there: the page did not crash.
    expect(button('.gitignore')).toBeDefined();

    failing.mockImplementation(real);
    act(() => button('Try again')?.click());
    await until(() => output() !== '');
    expect(container.querySelector('select')?.value).toBe('mit');
  });
});
