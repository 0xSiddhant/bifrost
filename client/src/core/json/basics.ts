import { printParseErrorCode, type Node, type ParseError } from 'jsonc-parser';

/**
 * What `index.ts` (one-root JSON and JSONC) and `jsonl.ts` (JSON Lines,
 * PLAN-44) both need: one wording for a parse error and one way to measure a
 * parsed tree. Its own module so `jsonl.ts` never imports the index that
 * re-exports it.
 */

export interface JsonIssue {
  offset: number;
  length: number;
  message: string;
}

/** printParseErrorCode returns enum names ("PropertyNameExpected") — humanize them. */
const ERROR_MESSAGES: Record<string, string> = {
  InvalidSymbol: 'Unexpected token',
  InvalidNumberFormat: 'Malformed number',
  PropertyNameExpected: 'Expected a property name in double quotes',
  ValueExpected: 'Expected a value',
  ColonExpected: 'Expected ":" after the property name',
  CommaExpected: 'Expected "," between entries',
  CloseBraceExpected: 'Expected "}" to close the object',
  CloseBracketExpected: 'Expected "]" to close the array',
  EndOfFileExpected: 'Unexpected content after the end of the document',
  InvalidCommentToken: 'Comments are not valid JSON',
  UnexpectedEndOfComment: 'Unterminated comment',
  UnexpectedEndOfString: 'Unterminated string',
  UnexpectedEndOfNumber: 'Unterminated number',
  InvalidUnicode: 'Invalid unicode escape',
  InvalidEscapeCharacter: 'Invalid escape character in string',
  InvalidCharacter: 'Invalid character in string',
};

/** jsonc-parser's errors in the editor's words, each at least one character long. */
export function issuesOf(errors: readonly ParseError[]): JsonIssue[] {
  return errors.map((error) => {
    const code = printParseErrorCode(error.error);
    return {
      offset: error.offset,
      length: Math.max(error.length, 1),
      message: ERROR_MESSAGES[code] ?? code,
    };
  });
}

/** Value nodes and nesting depth of a parsed tree; a property's key is not a value. */
export function treeShape(tree: Node | undefined): { nodes: number; depth: number } {
  let nodes = 0;
  let depth = 0;
  const walk = (node: Node, level: number): void => {
    if (node.type === 'property') {
      // children are [keyString, value] — the key is not a value node
      const value = node.children?.[1];
      if (value) walk(value, level);
      return;
    }
    nodes += 1;
    if (level > depth) depth = level;
    for (const child of node.children ?? []) walk(child, level + 1);
  };
  if (tree) walk(tree, 1);
  return { nodes, depth };
}
