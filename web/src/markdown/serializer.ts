import { stringify } from 'yaml';
import { serializeBlockAttributes } from './attributes';

import type {
  BlockquoteNode,
  DocumentData,
  DocumentNode,
  InlineNode,
  ListItemNode,
  Mark,
  TableCellNode,
  TableHeaderNode,
  TableNode,
} from '@/src/document/model';
import { slideDesignMetadataForMarkdown } from '@/src/document/slide-design';
import { syncReaderSupplementPositions } from '@/src/document/reader-supplement';
import { validateDocumentData } from '@/src/document/validation';
import {
  computeTableGridPositions,
  isTableCellBorders,
  splitTableHeaderRows,
} from '@/src/document/table';
import { isSafeResourceUrl } from '@/src/security/resource-url';

import {
  canonicalHardBreakMarker,
  inlineImageMarker,
  emptyParagraphMarker,
  isEscaped,
} from './syntax';

export class MarkdownSerializationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'MarkdownSerializationError';
    this.code = code;
  }
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_[\]$~{}():])/g, '\\$1');
}

function serializeInlineMath(latex: string): string {
  for (let index = 0; index < latex.length; index += 1) {
    if (latex[index] === '$' && !isEscaped(latex, index)) {
      throw new MarkdownSerializationError(
        'markdown.inline-math-delimiter',
        'インライン数式内の$は\\$としてエスケープしてください',
      );
    }
  }
  return `$${latex}$`;
}

function codeFence(code: string): string {
  const longestClosingRun = code.split('\n').reduce((longest, line) => {
    const run = /^ {0,3}(~+)\s*$/.exec(line)?.[1].length ?? 0;
    return Math.max(longest, run);
  }, 0);
  return '~'.repeat(Math.max(3, longestClosingRun + 1));
}

function escapeLinkTarget(value: string): string {
  return value
    .replace(/\s/g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

function serializeCodeSpan(value: string): string {
  const backtickRuns = value.match(/`+/g) ?? [];
  const fence = '`'.repeat(
    Math.max(1, ...backtickRuns.map((run) => run.length + 1)),
  );
  const needsPadding =
    value.startsWith('`') ||
    value.endsWith('`') ||
    /^\s/.test(value) ||
    /\s$/.test(value);
  return `${fence}${needsPadding ? ` ${value} ` : value}${fence}`;
}

function wrapMark(value: string, mark: Mark): string {
  switch (mark.type) {
    case 'bold':
      return `**${value}**`;
    case 'italic':
      return `*${value}*`;
    case 'strike':
      return `~~${value}~~`;
    case 'code':
      return serializeCodeSpan(value);
    case 'link':
      return mark.attrs?.href && isSafeResourceUrl(mark.attrs.href, 'link')
        ? `[${value}](${escapeLinkTarget(mark.attrs.href)})`
        : value;
  }
}

function serializeText(value: string, marks: Mark[] | undefined): string {
  if (!marks || marks.length === 0) return escapeText(value);

  const codeMark = marks.some((mark) => mark.type === 'code');
  let serialized = codeMark ? serializeCodeSpan(value) : escapeText(value);
  for (const mark of marks) {
    if (mark.type !== 'code') serialized = wrapMark(serialized, mark);
  }
  return serialized;
}

function serializeImage(
  src: string,
  alt: string,
  title: string | null,
): string {
  if (!isSafeResourceUrl(src, 'image')) {
    throw new MarkdownSerializationError(
      'markdown.image-url-unsafe',
      `安全でない画像URLは保存できません: ${src || '(empty)'}`,
    );
  }
  const escapedAlt = alt.replace(/([\]\\])/g, '\\$1');
  const serializedTitle = title
    ? ` "${title.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : '';
  return `![${escapedAlt}](${escapeLinkTarget(src)}${serializedTitle})`;
}

function serializeInline(nodes: InlineNode[] | undefined): string {
  return (nodes ?? [])
    .map(serializeInlineNode)
    .map((part, index, parts) =>
      // A literal caret directly before "[" would start a footnote.
      part.endsWith('^') && parts[index + 1]?.startsWith('[')
        ? `${part.slice(0, -1)}\\^`
        : part,
    )
    .join('');
}

function serializeInlineNode(node: InlineNode): string {
  switch (node.type) {
    case 'reference':
      return `[@${node.attrs.target}]`;
    case 'footnote': {
      const text = escapeText(node.attrs.text);
      // "^[@label]" keeps its older meaning: a caret before a reference.
      return `^[${text.startsWith('@') ? '\\' : ''}${text}]`;
    }
    case 'text':
      return serializeText(node.text, node.marks);
    case 'inlineMath':
      return serializeInlineMath(node.attrs.latex);
    case 'inlineImage':
      return serializeImage(node.attrs.src, node.attrs.alt, node.attrs.title);
    case 'hardBreak':
      return canonicalHardBreakMarker;
  }
}

function protectParagraphLine(line: string): string {
  if (/^(?: {4,}|\t)/.test(line)) {
    return line.startsWith('\t')
      ? `&#9;${line.slice(1)}`
      : `&#32;${line.slice(1)}`;
  }

  if (
    /^\s*:::\s+(?:pagebreak|slidebreak|kumi-table|kumi-chart|notes)\s*$/.test(
      line,
    )
  )
    return line.replace(':', '\\:');

  const match = /^( {0,3})(.*)$/.exec(line);
  if (!match) return line;
  const [, indentation, body] = match;

  if (/^#{1,6}(?:\s|$)/.test(body)) {
    return `${indentation}\\${body}`;
  }
  if (body.startsWith('>') || /^(?:[-+*])(?:\s|$)/.test(body)) {
    return `${indentation}\\${body}`;
  }
  if (/^\d+[.)](?:\s|$)/.test(body)) {
    return `${indentation}${body.replace(/^(\d+)([.)])/, '$1\\$2')}`;
  }
  if (/^~{3,}/.test(body)) {
    return `${indentation}\\${body}`;
  }
  if (/^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|=+\s*)$/.test(body)) {
    return `${indentation}\\${body}`;
  }
  if (body.startsWith('|')) {
    return `${indentation}\\${body}`;
  }
  if (/^(?::?-{1,}:?)(?:\s*\|\s*:?-{1,}:?)+\s*\|?\s*$/.test(body)) {
    return `${indentation}\\${body}`;
  }
  return line;
}

function protectParagraph(value: string): string {
  return value.split('\n').map(protectParagraphLine).join('\n');
}

function serializeListItem(item: ListItemNode, prefix: string): string {
  const content = serializeBlocks(item.content);
  const lines = content.split('\n');
  const continuation = ' '.repeat(prefix.length + 1);
  return lines
    .map((line, index) =>
      index === 0 ? `${prefix} ${line}` : `${continuation}${line}`,
    )
    .join('\n');
}

function serializeTableCellInline(nodes: InlineNode[] | undefined): string {
  return (nodes ?? [])
    .map((node) =>
      node.type === 'hardBreak' ? '<br>' : serializeInlineNode(node),
    )
    .map((part, index, parts) =>
      part.endsWith('^') && parts[index + 1]?.startsWith('[')
        ? `${part.slice(0, -1)}\\^`
        : part,
    )
    .join('');
}

function tableCellText(cell: TableCellNode | TableHeaderNode): string {
  if (cell.content.length !== 1) {
    throw new MarkdownSerializationError(
      'markdown.table-multiple-blocks',
      'Markdown表の各セルは1つの段落だけを含められます',
    );
  }
  const serialized = serializeTableCellInline(cell.content[0].content);
  if (serialized.includes('\n')) {
    throw new MarkdownSerializationError(
      'markdown.table-hard-break',
      'Markdown表のセル内では改行を保存できません',
    );
  }
  return serialized.replace(/\|/g, '\\|').trim();
}

function tableAlignmentMarker(
  alignment: 'left' | 'center' | 'right' | null,
): string {
  switch (alignment) {
    case 'center':
      return ':---:';
    case 'right':
      return '---:';
    case 'left':
      return ':---';
    default:
      return '---';
  }
}

interface PipeTablePlan {
  headerRows: number;
  hasMerge: boolean;
  alignments: Array<'left' | 'center' | 'right' | null>;
  rows: string[][];
}

function isPlainMergeSentinel(cell: TableCellNode | TableHeaderNode): boolean {
  if (cell.content.length !== 1) return false;
  const inline = cell.content[0].content;
  if (!inline || inline.length !== 1) return false;
  const first = inline[0];
  if (first.type !== 'text' || first.marks?.length) return false;
  const trimmed = first.text.trim();
  return trimmed === '<' || trimmed === '^';
}

function buildPipeTablePlan(table: TableNode): PipeTablePlan | null {
  const { headerRows, bodyRows } = splitTableHeaderRows(table.content);
  if (headerRows.length === 0) return null;

  // Ensure body rows contain no tableHeader cells.
  for (const row of bodyRows) {
    if ((row.content ?? []).some((cell) => cell.type === 'tableHeader')) {
      return null;
    }
  }

  const { positions, columnCount } = computeTableGridPositions(table.content);
  if (columnCount === 0) return null;

  const alignments: Array<'left' | 'center' | 'right' | null | undefined> =
    Array.from({ length: columnCount }, () => undefined);
  let hasMerge = false;

  for (const row of table.content) {
    for (const cell of row.content ?? []) {
      const placement = positions.get(cell.attrs.nodeId);
      if (!placement) return null;
      const colspan = placement.colspan;
      const rowspan = placement.rowspan;
      if (colspan > 1 || rowspan > 1) hasMerge = true;

      if (
        cell.attrs.align === 'decimal' ||
        cell.attrs.nowrap != null ||
        (cell.attrs.colwidth !== undefined && cell.attrs.colwidth !== null) ||
        (cell.attrs.borders !== undefined &&
          cell.attrs.borders !== null &&
          isTableCellBorders(cell.attrs.borders)) ||
        cell.attrs.fill != null ||
        cell.content.length !== 1 ||
        cell.content[0].attrs.textRuler != null ||
        cell.content[0].attrs.firstLineIndent != null ||
        cell.content[0].attrs.blockLayout != null
      ) {
        return null;
      }

      const align = cell.attrs.align ?? null;
      for (let offset = 0; offset < colspan; offset += 1) {
        const col = placement.col + offset;
        if (alignments[col] === undefined) alignments[col] = align;
        else if (alignments[col] !== align) return null;
      }
    }
  }

  if (hasMerge) {
    for (const row of table.content) {
      for (const cell of row.content ?? []) {
        if (isPlainMergeSentinel(cell)) return null;
      }
    }
  }

  const grid: string[][] = Array.from({ length: table.content.length }, () =>
    Array.from({ length: columnCount }, () => ''),
  );
  for (const row of table.content) {
    for (const cell of row.content ?? []) {
      const placement = positions.get(cell.attrs.nodeId)!;
      grid[placement.row][placement.col] = tableCellText(cell);
      for (let c = 1; c < placement.colspan; c += 1) {
        grid[placement.row][placement.col + c] = '<';
      }
      for (let r = 1; r < placement.rowspan; r += 1) {
        for (let c = 0; c < placement.colspan; c += 1) {
          grid[placement.row + r][placement.col + c] = '^';
        }
      }
    }
  }

  return {
    headerRows: headerRows.length,
    hasMerge,
    alignments: alignments.map((align) => align ?? null),
    rows: grid,
  };
}

function serializeAdvancedTable(table: TableNode): string {
  const serialized = JSON.stringify(
    table,
    (key, value) => (key === 'nodeId' ? undefined : value),
    2,
  );
  return ['::: kumi-table', serialized, ':::'].join('\n');
}

function serializeTable(table: TableNode, plan?: PipeTablePlan | null): string {
  const resolved = plan === undefined ? buildPipeTablePlan(table) : plan;
  if (!resolved) return serializeAdvancedTable(table);

  const [firstRow, ...restRows] = resolved.rows;
  const separator = resolved.alignments.map(tableAlignmentMarker);

  return [
    `| ${firstRow.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
    ...restRows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

/**
 * GitHub writes the marker and text in one paragraph. Only do so when the text
 * starts plainly; otherwise a separate paragraph keeps markers and figures intact.
 */
function calloutPrefix(node: BlockquoteNode): string {
  if (!node.attrs.callout) return '';
  const first = node.content[0];
  const compact =
    first?.type === 'paragraph' && first.content?.[0]?.type === 'text';
  return `[!${node.attrs.callout.toUpperCase()}]${compact ? '\n' : '\n\n'}`;
}

function serializeNode(node: DocumentNode): string {
  switch (node.type) {
    case 'heading':
      return `${'#'.repeat(node.attrs.level)} ${serializeInline(node.content)}`;
    case 'paragraph': {
      const inline = serializeInline(node.content);
      if (inline.length === 0) return emptyParagraphMarker;
      return protectParagraph(
        `${inline}${
          node.content?.length === 1 && node.content[0].type === 'inlineImage'
            ? inlineImageMarker
            : ''
        }`,
      );
    }
    case 'bulletList':
      return node.content
        .map((item) => serializeListItem(item, '-'))
        .join('\n');
    case 'orderedList':
      return node.content
        .map((item, index) =>
          serializeListItem(item, `${node.attrs.start + index}.`),
        )
        .join('\n');
    case 'listItem':
      return serializeBlocks(node.content);
    case 'blockquote':
      return (calloutPrefix(node) + serializeBlocks(node.content))
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    case 'speakerNotes':
      return ['::: notes', serializeBlocks(node.content), ':::'].join('\n');
    case 'codeBlock': {
      const language = node.attrs.language ?? '';
      const code = node.content?.map((text) => text.text).join('') ?? '';
      const fence = codeFence(code);
      return `${fence}${language}\n${code}\n${fence}`;
    }
    case 'figure':
      return serializeImage(node.attrs.src, node.attrs.alt, node.attrs.title);
    case 'chart':
      return ['::: kumi-chart', JSON.stringify(node), ':::'].join('\n');
    case 'blockMath':
      if (
        node.attrs.latex.split(/\r?\n/).some((line) => line.trim() === '$$')
      ) {
        throw new MarkdownSerializationError(
          'markdown.block-math-delimiter',
          'ブロック数式内に単独行の$$は保存できません',
        );
      }
      return `$$\n${node.attrs.latex}\n$$`;
    case 'pageBreak':
      return '::: pagebreak\n:::';
    case 'slideBreak':
      return '::: slidebreak\n:::';
    case 'horizontalRule':
      return '---';
    case 'table':
      return serializeTable(node);
    case 'tableRow':
      return (node.content ?? [])
        .map((cell) => tableCellText(cell))
        .join(' | ');
    case 'tableHeader':
    case 'tableCell':
      return tableCellText(node);
  }
}

function serializeBlocks(nodes: DocumentNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'table') {
        const plan = buildPipeTablePlan(node);
        const attributes = plan
          ? serializeBlockAttributes(node, {
              headerRows: plan.headerRows > 1 ? plan.headerRows : undefined,
              merge: plan.hasMerge || undefined,
            })
          : '';
        return serializeTable(node, plan) + attributes;
      }
      const attributes =
        node.type === 'chart' ? '' : serializeBlockAttributes(node);
      return serializeNode(node) + attributes;
    })
    .join('\n\n');
}

export function serializeDocument(document: DocumentData): string {
  validateDocumentData(document);
  const metadata = Object.fromEntries(
    Object.entries(
      slideDesignMetadataForMarkdown({
        ...document,
        metadata: syncReaderSupplementPositions(document),
      }),
    ).filter(([key, value]) => key !== 'type' && value !== undefined),
  );
  const frontMatter = stringify(
    {
      ...metadata,
      type: document.type,
    },
    {
      lineWidth: 0,
      aliasDuplicateObjects: false,
    },
  ).trimEnd();
  const body = serializeBlocks(document.children);

  return `---\n${frontMatter}\n---\n${body ? `\n${body}\n` : ''}`;
}

export { serializeBlocks };
