import { resolveDocumentTheme } from './metadata';
import type { PageSettings } from './page-settings';
import type { ReportSettings } from './report-settings';
import type {
  TableCellBorders,
  TableColumnAlignment,
  TableHeaderAlignment,
} from './table';
import type { TextRuler } from './text-ruler';
import type { FirstLineIndent } from './paragraph-format';
import type { FigureEdit } from './figure-edit';
import type { BlockLayout } from './block-layout';
import type { ChartPlot } from './chart';

export type DocumentType = 'report' | 'slide';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface DocumentMetadata {
  title?: string;
  subtitle?: string;
  author?: string;
  date?: string;
  theme?: string;
  page_settings?: PageSettings;
  report_settings?: ReportSettings;
  [key: string]: JsonValue | undefined;
}

export interface Mark {
  type: 'bold' | 'italic' | 'strike' | 'code' | 'link';
  attrs?: {
    href?: string;
    target?: string;
    rel?: string;
  };
}

export interface TextNode {
  type: 'text';
  text: string;
  marks?: Mark[];
}

export interface InlineMathNode {
  type: 'inlineMath';
  attrs: {
    latex: string;
  };
}

export interface InlineImageNode {
  type: 'inlineImage';
  attrs: {
    nodeId: string;
    src: string;
    alt: string;
    title: string | null;
  };
}

export interface HardBreakNode {
  type: 'hardBreak';
}

export interface ReferenceNode {
  type: 'reference';
  attrs: { target: string };
}

/** Plain-text note, numbered in document order and listed at the end of its page. */
export interface FootnoteNode {
  type: 'footnote';
  attrs: { text: string };
}

export const maximumFootnoteLength = 2000;

/** Footnote text is one line: collapse whitespace and enforce the stored limit. */
export function normalizeFootnoteText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximumFootnoteLength)
    .trim();
}

export const calloutTypes = [
  'note',
  'tip',
  'important',
  'warning',
  'caution',
] as const;
export type CalloutType = (typeof calloutTypes)[number];

export function isCalloutType(value: unknown): value is CalloutType {
  return calloutTypes.includes(value as CalloutType);
}

export interface SemanticAttributes {
  label?: string | null;
  caption?: string | null;
  tocCaption?: string | null;
  numbered?: boolean | null;
}

export type InlineNode =
  | TextNode
  | InlineMathNode
  | InlineImageNode
  | ReferenceNode
  | FootnoteNode
  | HardBreakNode;

interface IdentifiedNode {
  attrs: SemanticAttributes & {
    nodeId: string;
    blockLayout?: BlockLayout | null;
    [key: string]: unknown;
  };
}

export interface ParagraphNode extends IdentifiedNode {
  type: 'paragraph';
  attrs: IdentifiedNode['attrs'] & {
    textRuler?: TextRuler | null;
    firstLineIndent?: FirstLineIndent | null;
  };
  content?: InlineNode[];
}

export interface HeadingNode extends IdentifiedNode {
  type: 'heading';
  attrs: IdentifiedNode['attrs'] & {
    level: 1 | 2 | 3 | 4 | 5 | 6;
    textRuler?: TextRuler | null;
    toc?: boolean | null;
    appendix?: boolean | null;
  };
  content?: InlineNode[];
}

export interface BulletListNode extends IdentifiedNode {
  type: 'bulletList';
  content: ListItemNode[];
}

export interface OrderedListNode extends IdentifiedNode {
  type: 'orderedList';
  attrs: IdentifiedNode['attrs'] & {
    start: number;
  };
  content: ListItemNode[];
}

export interface ListItemNode extends IdentifiedNode {
  type: 'listItem';
  content: DocumentNode[];
}

export interface BlockquoteNode extends IdentifiedNode {
  type: 'blockquote';
  /** A GitHub-style alert (`> [!NOTE]`); a plain quote when absent. */
  attrs: IdentifiedNode['attrs'] & { callout?: CalloutType | null };
  content: DocumentNode[];
}

export interface CodeBlockNode extends IdentifiedNode {
  type: 'codeBlock';
  attrs: IdentifiedNode['attrs'] & {
    language: string | null;
  };
  content?: TextNode[];
}

/** A percentage-based rectangle on a 16:9 Slide canvas. */
export interface SlideImagePlacement {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FigureNode extends IdentifiedNode {
  type: 'figure';
  attrs: IdentifiedNode['attrs'] & {
    src: string;
    alt: string;
    title: string | null;
    width: number;
    align: 'left' | 'center' | 'right';
    /** Optional PowerPoint-style position used only when the document is a Slide. */
    slidePlacement?: SlideImagePlacement | null;
    /** Source image, crop, overlay annotations and citation remain independently editable. */
    figureEdit?: FigureEdit | null;
  };
}

export interface BlockMathNode extends IdentifiedNode {
  type: 'blockMath';
  attrs: IdentifiedNode['attrs'] & {
    latex: string;
  };
}

export interface ChartNode extends IdentifiedNode {
  type: 'chart';
  attrs: IdentifiedNode['attrs'] & {
    chartType: 'line' | 'scatter' | 'bar';
    plot?: ChartPlot | null;
    data: { label: string; x: number; y: number }[];
    xLabel: string;
    yLabel: string;
    series: string;
    alt: string;
    width: number;
  };
}

export interface HorizontalRuleNode extends IdentifiedNode {
  type: 'horizontalRule';
}

export interface DocumentBreakNode extends IdentifiedNode {
  type: 'pageBreak' | 'slideBreak';
}

/** Presenter-only text for the slide it is on; never part of the audience output. */
export interface SpeakerNotesNode extends IdentifiedNode {
  type: 'speakerNotes';
  content: ParagraphNode[];
}

export interface TableNode extends IdentifiedNode {
  type: 'table';
  attrs: IdentifiedNode['attrs'] & {
    sourceReferenceId?: string | null;
    width?: number | null;
    colWidths?: number[] | null;
    colAlign?: TableColumnAlignment[] | null;
    headerAlign?: TableHeaderAlignment | null;
    nowrapCols?: number[] | null;
  };
  content: TableRowNode[];
}

export interface TableRowNode extends IdentifiedNode {
  type: 'tableRow';
  /** ProseMirror omits this property when a row is entirely covered by row-spanning cells. */
  content?: Array<TableHeaderNode | TableCellNode>;
}

export interface TableHeaderNode extends IdentifiedNode {
  type: 'tableHeader';
  attrs: IdentifiedNode['attrs'] & {
    align: 'left' | 'center' | 'right' | null;
    nowrap?: boolean | null;
    borders?: TableCellBorders | null;
    fill?: string | null;
    colspan?: number;
    rowspan?: number;
    colwidth?: number[] | null;
  };
  content: ParagraphNode[];
}

export interface TableCellNode extends IdentifiedNode {
  type: 'tableCell';
  attrs: IdentifiedNode['attrs'] & {
    align: TableColumnAlignment | null;
    nowrap?: boolean | null;
    borders?: TableCellBorders | null;
    fill?: string | null;
    colspan?: number;
    rowspan?: number;
    colwidth?: number[] | null;
  };
  content: ParagraphNode[];
}

export type DocumentNode =
  | ParagraphNode
  | HeadingNode
  | BulletListNode
  | OrderedListNode
  | ListItemNode
  | BlockquoteNode
  | CodeBlockNode
  | FigureNode
  | BlockMathNode
  | ChartNode
  | HorizontalRuleNode
  | DocumentBreakNode
  | SpeakerNotesNode
  | TableNode
  | TableRowNode
  | TableHeaderNode
  | TableCellNode;

export interface DocumentData {
  schemaVersion: 1 | 2;
  type: DocumentType;
  metadata: DocumentMetadata;
  children: DocumentNode[];
}

export interface EditorDocument {
  type: 'doc';
  content: DocumentNode[];
}

export type IdFactory = () => string;

let fallbackId = 0;

export function createNodeId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  fallbackId += 1;
  return `node-${Date.now().toString(36)}-${fallbackId.toString(36)}`;
}

export function createDefaultDocument(
  type: DocumentType = 'report',
  idFactory: IdFactory = createNodeId,
): DocumentData {
  return {
    schemaVersion: 2,
    type,
    metadata: {
      title: type === 'report' ? '無題のレポート' : '無題のスライド',
      theme: resolveDocumentTheme(type),
    },
    children: [
      {
        type: 'heading',
        attrs: { nodeId: idFactory(), level: 1 },
        content: [{ type: 'text', text: 'タイトル' }],
      },
      {
        type: 'paragraph',
        attrs: { nodeId: idFactory() },
        content: [{ type: 'text', text: '本文を入力してください。' }],
      },
    ],
  };
}

export function toEditorDocument(document: DocumentData): EditorDocument {
  return {
    type: 'doc',
    content: document.children,
  };
}

export function withEditorDocument(
  document: DocumentData,
  editorDocument: EditorDocument,
): DocumentData {
  return {
    ...document,
    children: editorDocument.content,
  };
}

export function inlineText(content: InlineNode[] | undefined): string {
  return (content ?? [])
    .map((node) => {
      if (node.type === 'text') return node.text;
      if (node.type === 'inlineMath') return node.attrs.latex;
      if (node.type === 'inlineImage') return node.attrs.alt;
      if (node.type === 'reference') return `@${node.attrs.target}`;
      if (node.type === 'footnote') return '';
      return '\n';
    })
    .join('');
}

export function documentTitle(document: DocumentData): string {
  if (typeof document.metadata.title === 'string' && document.metadata.title) {
    return document.metadata.title;
  }

  const heading = document.children.find(
    (node): node is HeadingNode =>
      node.type === 'heading' && node.attrs.level === 1,
  );
  return heading ? inlineText(heading.content) : '無題の文書';
}
