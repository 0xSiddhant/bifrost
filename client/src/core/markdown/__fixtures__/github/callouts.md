Case 1: each type

> [!NOTE]
> note body

> [!TIP]
> tip body

> [!IMPORTANT]
> important body

> [!WARNING]
> warning body

> [!CAUTION]
> caution body

Case 2: lower case

> [!note]
> lower body

Case 3: mixed case

> [!Warning]
> mixed body

Case 4: trailing spaces

> [!TIP]   
> trailing body

Case 5: text after marker

> [!NOTE] same line text
> next line

Case 6: marker not first

> first line
> [!NOTE]
> after

Case 7: unknown type

> [!FOO]
> unknown body

Case 8: empty body

> [!NOTE]

Case 9: inside list

- item
  > [!NOTE]
  > in list

Case 10: nested in blockquote

> outer
>
> > [!NOTE]
> > nested

Case 11: callout with list, code and table

> [!IMPORTANT]
> - one
> - two
>
> ```js
> let a = 1;
> ```
>
> | h1 | h2 |
> | -- | -- |
> | c1 | c2 |

Case 12: multiple paragraphs

> [!TIP]
> para one
>
> para two

Case 13: escaping

> [!CAUTION]
> <b>bold html</b> & ampersand < less

Case 14: space before the marker

>  [!NOTE]
> leading space

Case 15: lazy continuation

> [!NOTE]
lazy continuation line

Case 16: blank line after the marker

> [!NOTE]
>
> body after blank

Case 17: marker then hard tab

> [!NOTE]	
> tab after marker

Case 18: two callouts back to back without a gap

> [!NOTE]
> first
> [!TIP]
> second
