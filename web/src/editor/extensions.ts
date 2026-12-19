import { ParagraphFormat } from './paragraph-format';
import { tableFillTextColor } from '@/src/document/table-fill';
import {
  Extension,
  Node,
  mergeAttributes,
  type Extensions,
} from '@tiptap/core';
import { Image } from '@tiptap/extension-image';
import {
  readFigureEdit,
  svgDataUrl,
  editableFigureSvgSource,
} from '@/src/document/figure-edit';
import { sanitizeSvgSource } from '@/src/security/svg-source';
import { Mathematics } from '@tiptap/extension-mathematics';
import { TableKit } from '@tiptap/extension-table';
import { NodeSelection, Plugin } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';

import {
  createNodeId,
  isCalloutType,
  normalizeFootnoteText,
} from '@/src/document/model';
import { blockLayoutSchema } from '@/src/document/block-layout';
import { isTextRuler, textRulerStyle } from '@/src/document/text-ruler';
import { validateDocumentData } from '@/src/document/validation';
import {
  isSlideImagePlacement,
  parseSlideImagePlacement,
  serializeSlideImagePlacement,
} from '@/src/document/slide-layout';
import {
  isTableCellBorders,
  isTableColAlign,
  isTableColWidths,
  isTableColumnAlignment,
  isTableHeaderAlignment,
  isTableNowrapCols,
  maximumTableColumnWidth,
  parseTableCellBorders,
  tableCellBordersToCss,
} from '@/src/document/table';
import {
  safeResourceUrl,
  resolveSafeImageUrl,
} from '@/src/security/resource-url';
import { UndoSafeTableView } from './table-view';

export interface MathSelection {
  nodeId?: string;
  type: 'inlineMath' | 'blockMath';
  position: number;
  latex: string;
}

interface EditorExtensionsOptions {
  onMathSelect: (selection: MathSelection) => void;
  resolveImageUrl?: (source: string) => string;
}

const identifiedTypes = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'pageBreak',
  'slideBreak',
  'speakerNotes',
  'inlineImage',
  'figure',
  'blockMath',
  'chart',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
];

const unmarkedInlineTypes = [
  'footnote',
  'reference',
  'inlineMath',
  'inlineImage',
];

/** Tiptap's default shortcuts for block types that notes cannot contain. */
const blockShortcuts = [
  'Mod-Alt-1',
  'Mod-Alt-2',
  'Mod-Alt-3',
  'Mod-Alt-4',
  'Mod-Alt-5',
  'Mod-Alt-6',
  'Mod-Alt-c',
  'Mod-Shift-7',
  'Mod-Shift-8',
  'Mod-Shift-b',
];

const DocumentAttributes = Extension.create({
  name: 'documentAttributes',

  addGlobalAttributes() {
    return [
      {
        types: [
          'paragraph',
          'heading',
          'figure',
          'table',
          'chart',
          'blockMath',
          'blockquote',
          'codeBlock',
          'bulletList',
          'orderedList',
          'horizontalRule',
        ],
        attributes: {
          blockLayout: {
            default: null,
            parseHTML: (element) => {
              try {
                const result = blockLayoutSchema.safeParse(
                  JSON.parse(
                    element.getAttribute('data-kumi-block-layout') ?? 'null',
                  ),
                );
                return result.success ? result.data : null;
              } catch {
                return null;
              }
            },
            renderHTML: (attrs) =>
              blockLayoutSchema.safeParse(attrs.blockLayout).success
                ? {
                    'data-kumi-block-layout': JSON.stringify(attrs.blockLayout),
                    'data-block-role': attrs.blockLayout.role,
                  }
                : {},
          },
        },
      },
      {
        types: ['paragraph', 'heading'],
        attributes: {
          textRuler: {
            default: null,
            parseHTML: (element) => {
              const source = element.getAttribute('data-kumi-text-ruler');
              if (!source) return null;
              try {
                const value: unknown = JSON.parse(source);
                return isTextRuler(value) ? value : null;
              } catch {
                return null;
              }
            },
            renderHTML: (attributes) => {
              if (!isTextRuler(attributes.textRuler)) return {};
              const style = textRulerStyle(attributes.textRuler)!;
              return {
                'data-kumi-text-ruler': JSON.stringify(attributes.textRuler),
                style: `margin-left:${style.marginLeft};margin-right:${style.marginRight};text-indent:${style.textIndent}`,
              };
            },
          },
        },
      },
      {
        types: ['heading', 'figure', 'table', 'blockMath'],
        attributes: {
          label: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-label'),
            renderHTML: (attrs) =>
              attrs.label ? { 'data-label': attrs.label } : {},
          },
          numbered: {
            default: null,
            parseHTML: (element) =>
              element.hasAttribute('data-numbered')
                ? element.getAttribute('data-numbered') === 'true'
                : null,
            renderHTML: (attrs) =>
              attrs.numbered != null
                ? { 'data-numbered': String(attrs.numbered) }
                : {},
          },
        },
      },
      {
        types: ['figure', 'table', 'blockMath'],
        attributes: {
          caption: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-caption'),
            renderHTML: (attrs) =>
              attrs.caption != null ? { 'data-caption': attrs.caption } : {},
          },
        },
      },
      {
        types: ['heading'],
        attributes: Object.fromEntries(
          ['toc', 'appendix'].map((key) => [
            key,
            {
              default: null,
              parseHTML: (element: HTMLElement) => {
                const value = element.getAttribute(`data-kumi-${key}`);
                return value === 'true'
                  ? true
                  : value === 'false'
                    ? false
                    : null;
              },
              renderHTML: (attrs: Record<string, unknown>) =>
                typeof attrs[key] === 'boolean'
                  ? { [`data-kumi-${key}`]: String(attrs[key]) }
                  : {},
            },
          ]),
        ),
      },
      {
        types: ['figure', 'table'],
        attributes: {
          tocCaption: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-toc-caption'),
            renderHTML: (attrs) =>
              attrs.tocCaption != null
                ? { 'data-toc-caption': attrs.tocCaption }
                : {},
          },
        },
      },
      {
        types: ['table'],
        attributes: {
          sourceReferenceId: {
            default: null,
            parseHTML: (element) =>
              element.getAttribute('data-source-reference-id'),
            renderHTML: (attrs) =>
              attrs.sourceReferenceId
                ? { 'data-source-reference-id': attrs.sourceReferenceId }
                : {},
          },
          width: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute('data-kumi-table-width');
              if (!raw) return null;
              const value = Number(raw);
              return Number.isFinite(value) && value >= 10 && value <= 100
                ? value
                : null;
            },
            renderHTML: (attrs) =>
              typeof attrs.width === 'number' &&
              attrs.width >= 10 &&
              attrs.width <= 100
                ? { 'data-kumi-table-width': String(attrs.width) }
                : {},
          },
          colWidths: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute('data-kumi-col-widths');
              if (!raw) return null;
              try {
                const parsed: unknown = JSON.parse(raw);
                return isTableColWidths(parsed) ? parsed : null;
              } catch {
                return null;
              }
            },
            renderHTML: (attrs) =>
              isTableColWidths(attrs.colWidths)
                ? { 'data-kumi-col-widths': JSON.stringify(attrs.colWidths) }
                : {},
          },
          colAlign: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute('data-kumi-col-align');
              if (!raw) return null;
              try {
                const parsed: unknown = JSON.parse(raw);
                return isTableColAlign(parsed) ? parsed : null;
              } catch {
                return null;
              }
            },
            renderHTML: (attrs) =>
              isTableColAlign(attrs.colAlign)
                ? { 'data-kumi-col-align': JSON.stringify(attrs.colAlign) }
                : {},
          },
          headerAlign: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute('data-kumi-header-align');
              return isTableHeaderAlignment(raw) ? raw : null;
            },
            renderHTML: (attrs) =>
              isTableHeaderAlignment(attrs.headerAlign)
                ? { 'data-kumi-header-align': attrs.headerAlign }
                : {},
          },
          nowrapCols: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute('data-kumi-nowrap-cols');
              if (!raw) return null;
              try {
                const parsed: unknown = JSON.parse(raw);
                return isTableNowrapCols(parsed) ? parsed : null;
              } catch {
                return null;
              }
            },
            renderHTML: (attrs) =>
              isTableNowrapCols(attrs.nowrapCols)
                ? { 'data-kumi-nowrap-cols': JSON.stringify(attrs.nowrapCols) }
                : {},
          },
        },
      },
      {
        types: ['blockquote'],
        attributes: {
          callout: {
            default: null,
            parseHTML: (element) => {
              const callout = element.getAttribute('data-callout');
              return isCalloutType(callout) ? callout : null;
            },
            renderHTML: (attrs) =>
              isCalloutType(attrs.callout)
                ? { 'data-callout': attrs.callout }
                : {},
          },
        },
      },
      {
        types: identifiedTypes,
        attributes: {
          nodeId: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-node-id'),
            renderHTML: (attributes) =>
              typeof attributes.nodeId === 'string'
                ? { 'data-node-id': attributes.nodeId }
                : {},
          },
        },
      },
      {
        types: ['tableHeader', 'tableCell'],
        attributes: {
          fill: {
            default: null,
            parseHTML: (element) =>
              /^#[0-9a-f]{6}$/i.test(
                element.getAttribute('data-kumi-fill') ?? '',
              )
                ? element.getAttribute('data-kumi-fill')
                : null,
            renderHTML: (attrs) =>
              typeof attrs.fill === 'string' &&
              /^#[0-9a-f]{6}$/i.test(attrs.fill)
                ? {
                    'data-kumi-fill': attrs.fill,
                    style: `background-color:${attrs.fill};color:${tableFillTextColor(attrs.fill)}`,
                  }
                : {},
          },
          align: {
            default: null,
            parseHTML: (element) => {
              const dataAlign = element.getAttribute('data-align');
              if (
                element.tagName === 'TD' &&
                isTableColumnAlignment(dataAlign)
              ) {
                return dataAlign;
              }
              const alignment = element.style.textAlign;
              return alignment === 'left' ||
                alignment === 'center' ||
                alignment === 'right'
                ? alignment
                : null;
            },
            renderHTML: (attributes) =>
              attributes.align === 'decimal'
                ? { 'data-align': 'decimal', style: 'text-align: center' }
                : attributes.align === 'left' ||
                    attributes.align === 'center' ||
                    attributes.align === 'right'
                  ? { style: `text-align: ${attributes.align}` }
                  : {},
          },
          nowrap: {
            default: null,
            parseHTML: (element) =>
              element.getAttribute('data-nowrap') === 'true' ? true : null,
            renderHTML: (attributes) =>
              attributes.nowrap === true
                ? { 'data-nowrap': 'true', style: 'white-space: nowrap' }
                : {},
          },
        },
      },
      {
        types: ['tableHeader', 'tableCell'],
        attributes: {
          borders: {
            default: null,
            parseHTML: (element) =>
              parseTableCellBorders(element.getAttribute('data-kumi-borders')),
            renderHTML: (attributes) => {
              if (!isTableCellBorders(attributes.borders)) return {};
              const style = tableCellBordersToCss(attributes.borders);
              return style
                ? {
                    'data-kumi-borders': JSON.stringify(attributes.borders),
                    style,
                  }
                : {};
            },
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((transaction) => transaction.docChanged)) {
            return null;
          }

          const seen = new Set<string>();
          const transaction = newState.tr;
          newState.doc.descendants((node, position) => {
            // Formatting a range also marks the atoms in it, but the document
            // model allows marks on text only and would refuse to save.
            if (unmarkedInlineTypes.includes(node.type.name)) {
              if (node.marks.length > 0) {
                transaction.setNodeMarkup(position, undefined, node.attrs, []);
                // Replacing a selected atom would otherwise drop its selection.
                if (
                  newState.selection instanceof NodeSelection &&
                  newState.selection.from === position
                )
                  transaction.setSelection(
                    NodeSelection.create(transaction.doc, position),
                  );
              }
              if (node.type.name !== 'inlineImage') return;
            }
            if (!identifiedTypes.includes(node.type.name)) return;
            let attributes = node.attrs;
            if (
              (node.type.name === 'tableHeader' ||
                node.type.name === 'tableCell') &&
              Array.isArray(node.attrs.colwidth)
            ) {
              const originalWidths = node.attrs.colwidth as unknown[];
              const colspan = node.attrs.colspan as number;
              const count =
                Number.isInteger(colspan) && colspan >= 1 && colspan <= 100
                  ? colspan
                  : 1;
              const widths = Array.from({ length: count }, (_, index) => {
                const width = originalWidths[index];
                return typeof width === 'number' &&
                  Number.isFinite(width) &&
                  (width === 0 || width >= 20)
                  ? Math.min(width, maximumTableColumnWidth)
                  : 0;
              });
              if (
                originalWidths.length !== widths.length ||
                widths.some(
                  (width, index) => !Object.is(width, originalWidths[index]),
                )
              ) {
                attributes = { ...node.attrs, colwidth: widths };
              }
            }
            const current = node.attrs.nodeId;
            if (
              typeof current === 'string' &&
              current.trim().length > 0 &&
              !seen.has(current)
            ) {
              seen.add(current);
              if (attributes !== node.attrs) {
                transaction.setNodeMarkup(position, undefined, attributes);
              }
              return;
            }

            let next = createNodeId();
            while (seen.has(next)) next = createNodeId();
            seen.add(next);
            transaction.setNodeMarkup(position, undefined, {
              ...attributes,
              nodeId: next,
            });
          });
          return transaction.docChanged ? transaction : null;
        },
      }),
    ];
  },
});

function createFigureExtension(resolveImageUrl: (source: string) => string) {
  return Image.extend({
    name: 'figure',

    parseHTML() {
      return [
        {
          tag: 'img[src]:not([data-inline-image])',
          getAttrs: (element) => {
            const src =
              element instanceof HTMLElement
                ? (element.getAttribute('data-original-src') ??
                  element.getAttribute('src'))
                : null;
            return src && safeResourceUrl(src, 'image') ? null : false;
          },
        },
      ];
    },

    addAttributes() {
      return {
        ...this.parent?.(),
        src: {
          default: null,
          parseHTML: (element) =>
            element.getAttribute('data-original-src') ??
            element.getAttribute('src'),
        },
        alt: {
          default: '',
          parseHTML: (element) => element.getAttribute('alt') ?? '',
        },
        nodeId: {
          default: null,
          parseHTML: (element) => element.getAttribute('data-node-id'),
        },
        width: {
          default: 100,
          parseHTML: (element) => {
            const parsed = Number.parseFloat(
              element.getAttribute('data-width') ?? '100',
            );
            return Number.isFinite(parsed) ? parsed : 100;
          },
        },
        align: {
          default: 'center',
          parseHTML: (element) =>
            element.getAttribute('data-align') ?? 'center',
        },
        slidePlacement: {
          default: null,
          parseHTML: (element) =>
            parseSlideImagePlacement(
              element.getAttribute('data-slide-placement'),
            ) ?? null,
        },
        figureEdit: {
          default: null,
          parseHTML: (element) => {
            try {
              return (
                readFigureEdit(
                  JSON.parse(
                    element.getAttribute('data-figure-edit') ?? 'null',
                  ),
                ) ?? null
              );
            } catch {
              return null;
            }
          },
        },
      };
    },

    renderHTML({ HTMLAttributes }) {
      const {
        align,
        nodeId,
        slidePlacement,
        figureEdit,
        src,
        style: _discardedStyle,
        width,
        ...imageAttributes
      } = HTMLAttributes;
      const numericWidth =
        typeof width === 'number' ? width : Number.parseFloat(String(width));
      const safeWidth = Number.isFinite(numericWidth)
        ? Math.min(100, Math.max(10, numericWidth))
        : 100;
      const safeAlign =
        align === 'left' || align === 'right' || align === 'center'
          ? align
          : 'center';
      let resolvedSource = resolveSafeImageUrl(src, resolveImageUrl);
      const sourceEdit = readFigureEdit(figureEdit);
      const editableSvg = editableFigureSvgSource(sourceEdit);
      if (editableSvg && typeof DOMParser !== 'undefined') {
        try {
          resolvedSource = svgDataUrl(sanitizeSvgSource(editableSvg).source);
        } catch {
          /* Preserve the original if source is invalid. */
        }
      }
      const safePlacement = isSlideImagePlacement(slidePlacement)
        ? serializeSlideImagePlacement(slidePlacement)
        : undefined;

      return [
        'img',
        mergeAttributes(this.options.HTMLAttributes, imageAttributes, {
          src: resolvedSource,
          'data-original-src': typeof src === 'string' ? src : undefined,
          'data-node-id': typeof nodeId === 'string' ? nodeId : undefined,
          'data-width': safeWidth,
          'data-align': safeAlign,
          'data-slide-placement': safePlacement,
          'data-figure-edit': readFigureEdit(figureEdit)
            ? JSON.stringify(figureEdit)
            : undefined,
          class: 'kumi-figure',
          style: `display:block;width:${safeWidth}%;height:auto;margin-left:${
            safeAlign === 'right' || safeAlign === 'center' ? 'auto' : '0'
          };margin-right:${safeAlign === 'left' || safeAlign === 'center' ? 'auto' : '0'}`,
        }),
      ];
    },
  });
}

function createInlineImageExtension(
  resolveImageUrl: (source: string) => string,
) {
  return Image.extend({
    name: 'inlineImage',

    parseHTML() {
      return [
        {
          tag: 'img[data-inline-image][src]',
          getAttrs: (element) => {
            const src =
              element instanceof HTMLElement
                ? element.getAttribute('src')
                : null;
            return src && safeResourceUrl(src, 'image') ? null : false;
          },
        },
      ];
    },

    addAttributes() {
      return {
        ...this.parent?.(),
        alt: {
          default: '',
          parseHTML: (element) => element.getAttribute('alt') ?? '',
        },
      };
    },

    renderHTML({ HTMLAttributes }) {
      const { nodeId, src, ...imageAttributes } = HTMLAttributes;
      const resolvedSource = resolveSafeImageUrl(src, resolveImageUrl);
      return [
        'img',
        mergeAttributes(this.options.HTMLAttributes, imageAttributes, {
          src: resolvedSource,
          'data-inline-image': '',
          'data-node-id': typeof nodeId === 'string' ? nodeId : undefined,
          class: 'kumi-inline-image',
        }),
      ];
    },
  });
}

const Chart = Node.create({
  name: 'chart',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      chartType: { default: 'line' },
      plot: { default: null },
      data: {
        default: [
          { label: 'A', x: 1, y: 1 },
          { label: 'B', x: 2, y: 2 },
        ],
      },
      xLabel: { default: 'X' },
      yLabel: { default: 'Y' },
      series: { default: 'Series 1' },
      alt: { default: 'Chart' },
      width: { default: 100 },
      caption: { default: null },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-kumi-chart]',
        getAttrs: (element) => {
          try {
            const raw = element.getAttribute('data-kumi-chart') ?? '';
            if (raw.length > 500_000) return false;
            const attrs: unknown = JSON.parse(raw);
            const chart = validateDocumentData({
              schemaVersion: 2,
              type: 'report',
              metadata: {},
              children: [{ type: 'chart', attrs }],
            }).children[0];
            return chart.type === 'chart' ? chart.attrs : false;
          } catch {
            return false;
          }
        },
      },
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-kumi-chart': JSON.stringify(node.attrs),
        class: 'kumi-chart',
        contenteditable: 'false',
      }),
      `Chart: ${node.attrs.series} (${node.attrs.data.length} points)`,
    ];
  },
});

export function createEditorExtensions({
  onMathSelect,
  resolveImageUrl = (source) => source,
}: EditorExtensionsOptions): Extensions {
  const InlineImage = createInlineImageExtension(resolveImageUrl);
  const Figure = createFigureExtension(resolveImageUrl);

  return [
    Node.create({
      name: 'doc',
      topNode: true,
      content: '(block | documentBreak | speakerNotes)+',
    }),
    Node.create({
      name: 'footnote',
      group: 'inline',
      inline: true,
      atom: true,
      marks: '',
      addAttributes: () => ({
        text: {
          default: '',
          parseHTML: (element) =>
            normalizeFootnoteText(element.getAttribute('data-footnote') ?? ''),
        },
      }),
      parseHTML: () => [
        {
          tag: 'sup[data-footnote]',
          getAttrs: (element) =>
            element.getAttribute('data-footnote')?.trim() ? null : false,
        },
      ],
      // The number is a CSS counter, so it follows edits without a transaction.
      renderHTML: ({ node }) => [
        'sup',
        {
          'data-footnote': node.attrs.text,
          class: 'kumi-footnote',
          title: node.attrs.text,
          contenteditable: 'false',
        },
      ],
      renderText: ({ node }) => `^[${node.attrs.text}]`,
    }),
    Node.create({
      name: 'speakerNotes',
      group: 'speakerNotes',
      content: 'paragraph+',
      defining: true,
      priority: 1000,
      // Changing the block type would lift the text out of the notes and
      // show it to the audience, so those shortcuts do nothing here.
      addKeyboardShortcuts() {
        const insideNotes = () => {
          const { doc, selection } = this.editor.state;
          let found = false;
          doc.nodesBetween(selection.from, selection.to, (node) => {
            if (node.type.name === this.name) found = true;
            return !found;
          });
          return found;
        };
        return Object.fromEntries(
          blockShortcuts.map((shortcut) => [shortcut, insideNotes]),
        );
      },
      parseHTML: () => [{ tag: 'aside[data-speaker-notes]' }],
      renderHTML: ({ HTMLAttributes }) => [
        'aside',
        mergeAttributes(HTMLAttributes, {
          'data-speaker-notes': '',
          class: 'kumi-speaker-notes',
        }),
        0,
      ],
    }),
    Node.create({
      name: 'reference',
      group: 'inline',
      inline: true,
      atom: true,
      marks: '',
      addAttributes: () => ({
        target: {
          default: '',
          parseHTML: (element) => element.getAttribute('data-reference') ?? '',
        },
      }),
      parseHTML: () => [{ tag: 'span[data-reference]' }],
      renderHTML: ({ node }) => [
        'span',
        {
          'data-reference': node.attrs.target,
          class: 'kumi-reference',
          contenteditable: 'false',
        },
        `[@${node.attrs.target}]`,
      ],
      renderText: ({ node }) => `[@${node.attrs.target}]`,
    }),
    ...(['pageBreak', 'slideBreak'] as const).map((type) =>
      Node.create({
        name: type,
        group: 'documentBreak',
        atom: true,
        parseHTML: () => [{ tag: `div[data-document-break="${type}"]` }],
        renderHTML: ({ HTMLAttributes }) => [
          'div',
          mergeAttributes(HTMLAttributes, {
            'data-document-break': type,
            class: 'kumi-document-break',
            contenteditable: 'false',
          }),
          type === 'pageBreak' ? '改ページ' : '次のスライド',
        ],
      }),
    ),
    StarterKit.configure({
      document: false,
      // Notes close a slide, so they need no empty paragraph after them.
      trailingNode: { notAfter: ['speakerNotes'] },
      link: {
        openOnClick: false,
        autolink: false,
        defaultProtocol: 'https',
        HTMLAttributes: {
          rel: 'noopener noreferrer nofollow',
          target: '_blank',
        },
      },
    }),
    DocumentAttributes,
    ParagraphFormat,
    InlineImage.configure({
      inline: true,
      allowBase64: true,
      HTMLAttributes: {
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
      },
    }),
    Figure.configure({
      allowBase64: true,
      HTMLAttributes: {
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
      },
    }),
    Chart,
    TableKit.configure({
      table: {
        resizable: true,
        cellMinWidth: 80,
        View: UndoSafeTableView,
      },
      tableCell: {},
      tableHeader: {},
      tableRow: {},
    }),
    Mathematics.configure({
      inlineOptions: {
        onClick: (node, position) =>
          onMathSelect({
            type: 'inlineMath',
            position,
            latex: String(node.attrs.latex ?? ''),
          }),
      },
      blockOptions: {
        onClick: (node, position) =>
          onMathSelect({
            type: 'blockMath',
            nodeId: node.attrs.nodeId,
            position,
            latex: String(node.attrs.latex ?? ''),
          }),
      },
      katexOptions: {
        throwOnError: false,
        trust: false,
        strict: 'warn',
      },
    }),
  ];
}
