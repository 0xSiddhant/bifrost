<div align="center">

# 🌈 GitHub Markdown, every piece

**A tour of everything GitHub renders in a Markdown file. Open it in Edda and flip the preview between Bifrost and GitHub.**

![Markdown](https://img.shields.io/badge/Markdown-GFM-000000?logo=markdown&logoColor=white) ![Callouts](https://img.shields.io/badge/callouts-5_kinds-8250DF) ![Diagrams](https://img.shields.io/badge/diagrams-Mermaid-FF3670?logo=mermaid&logoColor=white) ![Math](https://img.shields.io/badge/math-LaTeX-008080) ![Licence](https://img.shields.io/badge/license-MIT-green)

[Text](#text) · [Links](#links) · [Lists](#lists) · [Callouts](#callouts) · [Code](#code) · [Tables](#tables) · [Diagrams and math](#diagrams-and-math) · [HTML](#html-github-allows)

</div>

---

## Text

A paragraph wraps however wide the window is. **Bold**, *italic*, ***both at once***, ~~struck through~~, `inline code`, and <ins>underlined</ins> through HTML.

H<sub>2</sub>O and E = mc<sup>2</sup> use `<sub>` and `<sup>`; <kbd>⌘</kbd> + <kbd>K</kbd> uses `<kbd>`.

A line ending in a backslash\
breaks here, and so does one ending in two spaces.  
These two lines have neither,
so a `.md` file on github.com joins them into one paragraph (comment style keeps the break).

A backslash escapes a character: \*not italic\*, \# not a heading, \`not code\`.

### Headings go six levels deep

#### Level four

##### Level five

###### Level six

## Links

- An inline link: [CommonMark](https://commonmark.org)
- A reference link: [the GFM spec][gfm], defined at the bottom of this section
- Autolinks: https://commonmark.org and www.example.com
- An email address: someone@example.com
- A heading in this file: [jump to Tables](#tables)
- A relative link, which resolves only inside a repository: [the example deck](local-first-lan.md)

[gfm]: https://github.github.com/gfm/ "GitHub Flavored Markdown"

## Images

![A badge used as an image](https://img.shields.io/badge/an-image-2088FF)

<img src="https://img.shields.io/badge/sized-with_HTML-success" alt="An image sized with HTML" width="200">

## Lists

- Unordered, with `-`
  - Nested two spaces in
    - And once more
- Back out again

1. Ordered
2. The numbers count up
   1. Nested and ordered
   2. Still nested
3. Third

A list can start at any number, and counts on from there:

7. Seventh
8. Eighth

- [x] A finished task
- [ ] An open task
  - [ ] A nested task
- [x] ~~Done and struck through~~

## Blockquotes

> A quote.
>
> > A quote inside a quote.
>
> It can hold **formatting**, `code` and [links](https://commonmark.org).

## Callouts

> [!NOTE]
> Useful information users should know, even when skimming.

> [!TIP]
> Helpful advice for doing things better or more easily.

> [!IMPORTANT]
> Key information users need to know to achieve their goal.

> [!WARNING]
> Urgent information that needs immediate attention to avoid problems.

> [!CAUTION]
> Advice about the risks or negative outcomes of an action.

## Code

```js
// JavaScript, highlighted by language
const bridge = new Map([['asgard', 'midgard']]);
console.log(`${bridge.size} realm joined`);
```

```ts
interface Realm {
  name: string;
  ruler?: string;
}
```

```json
{ "port": 4646, "profile": "local", "features": ["edda", "saga"] }
```

```yaml
services:
  hub:
    ports: ['4646:4646']
```

```bash
npm run build && npm start
```

```diff
- const port = 3000;
+ const port = 4646;
```

```
A fence with no language is plain text.
```

## Tables

| Left aligned                   |   Centred    | Right aligned |
| :----------------------------- | :----------: | ------------: |
| `code`                         |   **bold**   |         1,024 |
| [a link](https://example.com)  |  ~~struck~~  |            42 |
| a \| pipe, escaped             |      ✅      |          3.14 |

## Diagrams and math

```mermaid
graph LR
  A[Write] --> B{Preview}
  B -->|Bifrost| C[Live render]
  B -->|GitHub| D[GitHub's API]
```

Inline math: $e^{i\pi} + 1 = 0$, and a block:

$$
\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}
$$

github.com draws math and diagrams with scripts of its own; through the API the math stays as text, and Edda draws the diagram itself.

## Footnotes

Bifrost runs on a LAN[^lan], and GitHub numbers footnotes for you[^named].

[^lan]: A local area network: the devices in one home or office.
[^named]: A footnote can have a name instead of a number; it still shows as a number.

## HTML GitHub allows

<details>
<summary>A collapsible section: click to open</summary>

Hidden until opened. **Markdown** works inside it, after a blank line.

```js
console.log('even code');
```

</details>

<dl>
  <dt>A definition list</dt>
  <dd>A term, then what it means.</dd>
</dl>

<p align="center">A centred paragraph, through <code>align="center"</code>.</p>

<!-- An HTML comment: invisible once rendered. -->

## Emoji

Shortcodes: :tada: :rocket: :sparkles: :+1: and plain Unicode: 🌈 🐙 ⚡

## Comment-style extras

These belong to issues and pull requests; in a file, and through the API, they stay as written:

- A colour in backticks, such as `#0969DA`, `rgb(9, 105, 218)` or `hsl(212, 92%, 45%)`, gets a swatch beside it in an issue
- A mention and a reference, written `@username` and `#123`, are linked only where GitHub knows the repository

---

<div align="center">
<sub>Rendered by whichever engine you are reading this in. Switch Edda's preview between <b>Bifrost</b> and <b>GitHub</b> to compare.</sub>
</div>
