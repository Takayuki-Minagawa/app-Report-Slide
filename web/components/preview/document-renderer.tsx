'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type CSSProperties,
} from 'react';
import katex from 'katex';
import { ReferenceSource } from './reference-source';
import { ChartGraphic } from './chart-graphic';
import { FigureGraphic, resolveFigureGraphicSource } from './figure-graphic';
import {
  figureReferences,
  figureSourceText,
  readFigureEdit,
  type FigureReference,
} from '@/src/document/figure-edit';
import {
  groupSlideDesignNodes,
  groupSlideCompositeNodes,
  createSlideComposite,
  type SlideDesign,
} from '@/src/document/slide-design';

import { messages, type AppLocale } from '@/src/i18n/messages';
import {
  formatHeadingNumber,
  formatSemanticReference,
} from '@/src/i18n/diagnostics';
import { resolveReportSettings } from '@/src/document/report-settings';
import {
  calloutLabel,
  captionParts,
  contentsTitle,
  defaultCaptionSeparator,
} from '@/src/document/format';
import {
  isCalloutType,
  type CalloutType,
  type DocumentData,
  type DocumentNode,
  type FootnoteNode,
  type InlineNode,
  type SlideImagePlacement,
  type Mark,
  type TableCellNode,
  type TableHeaderNode,
  type TableNode,
} from '@/src/document/model';
import { figureWithLabelStyle } from '@/src/document/role-style';
import { tableFillTextColor } from '@/src/document/table-fill';
import { readBlockLayout } from '@/src/document/block-layout';
import {
  computeTableGridPositions,
  isTableColWidths,
  parseDecimalValue,
  splitTableHeaderRows,
  tableCellBorderStyle,
  type TableColumnAlignment,
} from '@/src/document/table';
import { textRulerStyle } from '@/src/document/text-ruler';
import { resolvePageSettings } from '@/src/document/page-settings';
import {
  indentContext,
  paragraphIndentLeads,
  resolveParagraphIndent,
} from '@/src/document/paragraph-format';
import { walkDocumentTree } from '@/src/document/traversal';
import {
  safeResourceUrl,
  resolveSafeImageUrl as resolvedImageUrl,
  type ImageUrlResolver,
} from '@/src/security/resource-url';
import {
  analyzeDocument,
  reportOutline,
  collectFootnotes,
  type DocumentAnalysis,
} from '@/src/document/semantics';
import {
  defaultSlideImagePlacement,
  isSlideImagePlacement,
  moveOrResizeSlideImage,
  type SlideImagePlacementAction,
} from '@/src/document/slide-layout';

export interface FigureInteraction {
  selectedNodeId?: string;
  onSelect?: (nodeId: string) => void;
  onPlacementChange?: (nodeId: string, placement: SlideImagePlacement) => void;
}

const AnalysisContext = createContext<DocumentAnalysis | null>(null);
const ParagraphStylesContext = createContext<
  ReadonlyMap<string, CSSProperties>
>(new Map());
const LocaleContext = createContext<AppLocale>('ja');
/** Report formatting chosen for the document; slides keep the built-in wording. */
const FormatContext = createContext<{
  separator: string;
  calloutLabel?: (type: CalloutType, locale: AppLocale) => string;
}>({ separator: defaultCaptionSeparator });
const FigureReferencesContext = createContext<FigureReference[]>([]);
const SlideContext = createContext(false);
const RoleStylesContext = createContext<SlideDesign['roleStyles']>(undefined);
const FigureInteractionContext = createContext<FigureInteraction | undefined>(
  undefined,
);
/** Numbers of the footnotes that are listed in the audience output. */
const FootnoteContext = createContext<ReadonlyMap<FootnoteNode, number>>(
  new Map(),
);
const anchorId = (nodeId: string) => `kumi-${nodeId}`;
const footnoteId = (number: number) => `kumi-fn-${number}`;
const footnoteReferenceId = (number: number) => `kumi-fnref-${number}`;

function useDocumentCopy() {
  const locale = useContext(LocaleContext);
  return { locale, copy: messages[locale] };
}

function Reference({ target }: { target: string }) {
  const { copy, locale } = useDocumentCopy();
  const resolved = useContext(AnalysisContext)?.labels.get(target);
  return resolved ? (
    <a
      className="preview-reference"
      href={`#${encodeURIComponent(anchorId(resolved.nodeId))}`}
    >
      {formatSemanticReference(resolved, locale)}
    </a>
  ) : (
    <span
      className="preview-reference-unresolved"
      title={copy.preview.unresolvedReference}
    >
      [@{target}]
    </span>
  );
}

function FootnoteReference({ node }: { node: FootnoteNode }) {
  const { copy } = useDocumentCopy();
  const number = useContext(FootnoteContext).get(node);
  // Unlisted footnotes (inside speaker notes) are shown in place.
  if (!number)
    return (
      <span className="footnote-inline">
        {copy.preview.footnoteInline(node.attrs.text)}
      </span>
    );
  return (
    <sup className="footnote-ref">
      <a
        id={footnoteReferenceId(number)}
        href={`#${footnoteId(number)}`}
        aria-label={copy.preview.footnoteReference(number)}
      >
        {number}
      </a>
    </sup>
  );
}

function Caption({ node }: { node: DocumentNode }) {
  const { locale } = useDocumentCopy();
  const target = useContext(AnalysisContext)?.targets.get(node.attrs.nodeId);
  const { separator } = useContext(FormatContext);
  if (!target?.number && !node.attrs.caption) return null;
  const parts = captionParts(target, node.attrs.caption, locale, separator);
  // Stable hooks for styling: label, separator and text never share a span.
  return (
    <span>
      {parts.label && <span className="caption-label">{parts.label}</span>}
      {parts.separator && (
        <span className="caption-separator">{parts.separator}</span>
      )}
      {parts.text && <span className="caption-text">{parts.text}</span>}
    </span>
  );
}

function FigureSource({
  node,
}: {
  node: Extract<DocumentNode, { type: 'figure' }>;
}) {
  const { locale } = useDocumentCopy();
  const references = useContext(FigureReferencesContext);
  const edit = readFigureEdit(node.attrs.figureEdit);
  const text = figureSourceText(edit, references);
  return (
    <ReferenceSource
      reference={references.find(
        (entry) => entry.id === edit?.source?.referenceId,
      )}
      sourceText={text}
      locale={locale}
    />
  );
}
function SharedSource({ referenceId }: { referenceId?: string | null }) {
  const { locale } = useDocumentCopy();
  const references = useContext(FigureReferencesContext);
  return (
    <ReferenceSource
      reference={references.find((entry) => entry.id === referenceId)}
      locale={locale}
      sourceText={
        referenceId && !references.some((entry) => entry.id === referenceId)
          ? referenceId
          : undefined
      }
    />
  );
}

interface DocumentRendererProps {
  document: DocumentData;
  locale?: AppLocale;
  resolveImageUrl?: (source: string) => string;
  nodes?: DocumentNode[];
  analysis?: DocumentAnalysis;
  showToc?: boolean;
  figureInteraction?: FigureInteraction;
  /** Render only the presenter notes of these nodes instead of the audience content. */
  speakerNotes?: boolean;
  slideLayout?: SlideDesign['layout'];
  slideComposite?: SlideDesign['composite'];
  roleStyles?: SlideDesign['roleStyles'];
}

function MathContent({ display, latex }: { display: boolean; latex: string }) {
  const html = useMemo(
    () =>
      katex.renderToString(latex, {
        displayMode: display,
        throwOnError: false,
        trust: false,
        strict: 'warn',
        output: 'htmlAndMathml',
      }),
    [display, latex],
  );

  const Tag = display ? 'div' : 'span';
  return (
    <Tag
      className={display ? 'preview-equation' : 'preview-inline-math'}
      data-latex={latex}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function applyMark(content: ReactNode, mark: Mark, key: string): ReactNode {
  switch (mark.type) {
    case 'bold':
      return <strong key={key}>{content}</strong>;
    case 'italic':
      return <em key={key}>{content}</em>;
    case 'strike':
      return <s key={key}>{content}</s>;
    case 'code':
      return <code key={key}>{content}</code>;
    case 'link': {
      const href = mark.attrs?.href
        ? safeResourceUrl(mark.attrs.href, 'link')
        : undefined;
      return href ? (
        <a
          key={key}
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
        >
          {content}
        </a>
      ) : (
        <span key={key}>{content}</span>
      );
    }
  }
}

function InlineImageContent({
  alt,
  resolveImageUrl,
  src,
  title,
}: {
  alt: string;
  resolveImageUrl: ImageUrlResolver;
  src: string;
  title: string | null;
}) {
  const { copy } = useDocumentCopy();
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined);
  const resolvedSrc = resolvedImageUrl(src, resolveImageUrl);
  if (!resolvedSrc || failedSrc === resolvedSrc) {
    return (
      <span className="preview-inline-image-fallback">
        {alt || copy.preview.imageUnavailable}
      </span>
    );
  }
  return (
    <img
      className="preview-inline-image"
      src={resolvedSrc}
      alt={alt}
      title={title ?? undefined}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(resolvedSrc)}
    />
  );
}

function renderInline(
  nodes: InlineNode[] | undefined,
  resolveImageUrl: ImageUrlResolver,
): ReactNode[] {
  return (nodes ?? []).map((node, index) => {
    const key = `${node.type}-${index}`;
    switch (node.type) {
      case 'reference':
        return <Reference key={key} target={node.attrs.target} />;
      case 'footnote':
        return <FootnoteReference key={key} node={node} />;
      case 'hardBreak':
        return <br key={key} />;
      case 'inlineMath':
        return (
          <MathContent key={key} display={false} latex={node.attrs.latex} />
        );
      case 'inlineImage':
        return (
          <InlineImageContent
            key={key}
            resolveImageUrl={resolveImageUrl}
            src={node.attrs.src}
            alt={node.attrs.alt}
            title={node.attrs.title}
          />
        );
      case 'text': {
        let content: ReactNode = node.text;
        for (const [markIndex, mark] of (node.marks ?? []).entries()) {
          content = applyMark(content, mark, `${key}-mark-${markIndex}`);
        }
        return <span key={key}>{content}</span>;
      }
    }
  });
}

type ResizeAction = Exclude<SlideImagePlacementAction, 'move'>;

const resizeActions: readonly ResizeAction[] = [
  'north-west',
  'north-east',
  'south-west',
  'south-east',
  'north',
  'east',
  'south',
  'west',
];

const resizeDirections: Record<AppLocale, Record<ResizeAction, string>> = {
  ja: {
    'north-west': '左上の角',
    'north-east': '右上の角',
    'south-west': '左下の角',
    'south-east': '右下の角',
    north: '上辺',
    east: '右辺',
    south: '下辺',
    west: '左辺',
  },
  en: {
    'north-west': 'top-left corner',
    'north-east': 'top-right corner',
    'south-west': 'bottom-left corner',
    'south-east': 'bottom-right corner',
    north: 'top edge',
    east: 'right edge',
    south: 'bottom edge',
    west: 'left edge',
  },
};

function SlidePlacedFigure({
  node,
  resolveImageUrl,
  placement,
  interaction,
}: {
  node: Extract<DocumentNode, { type: 'figure' }>;
  resolveImageUrl: ImageUrlResolver;
  placement: NonNullable<
    Extract<DocumentNode, { type: 'figure' }>['attrs']['slidePlacement']
  >;
  interaction?: FigureInteraction;
}) {
  const { copy, locale } = useDocumentCopy();
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState<SlideImagePlacement | null>(null);
  const currentPlacement = draft ?? placement;
  const activeCleanup = useRef<(() => void) | null>(null);
  const figureSource = resolveFigureGraphicSource(
    node,
    resolvedImageUrl(node.attrs.src, resolveImageUrl),
  );
  const src = figureSource.src;
  const interactive = Boolean(interaction?.onPlacementChange);
  const selected = interaction?.selectedNodeId === node.attrs.nodeId;

  useEffect(
    () => () => {
      activeCleanup.current?.();
    },
    [],
  );

  const beginPointer = (
    event: PointerEvent<HTMLElement>,
    action: SlideImagePlacementAction,
  ) => {
    if (!interaction?.onPlacementChange) return;
    const canvas = event.currentTarget.closest<HTMLElement>(
      '[data-slide-layout-canvas]',
    );
    if (!canvas) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    interaction.onSelect?.(node.attrs.nodeId);
    event.currentTarget.focus();
    activeCleanup.current?.();

    const initial = currentPlacement;
    const startX = event.clientX;
    const startY = event.clientY;
    let next = initial;
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      next = moveOrResizeSlideImage(
        initial,
        ((moveEvent.clientX - startX) / bounds.width) * 100,
        ((moveEvent.clientY - startY) / bounds.height) * 100,
        action,
      );
      setDraft(next);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (activeCleanup.current === cleanup) activeCleanup.current = null;
    };
    const onEnd = () => {
      cleanup();
      interaction.onPlacementChange?.(node.attrs.nodeId, next);
      setDraft(null);
    };
    activeCleanup.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const adjustWithKeyboard = (
    event: KeyboardEvent<HTMLElement>,
    action: SlideImagePlacementAction,
  ) => {
    if (!interaction?.onPlacementChange) return;
    const step = event.shiftKey ? 5 : 1;
    const delta: Record<string, readonly [number, number]> = {
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
    };
    const offset = delta[event.key];
    if (!offset) return;
    event.preventDefault();
    const next = moveOrResizeSlideImage(
      currentPlacement,
      offset[0],
      offset[1],
      action,
    );
    interaction.onSelect?.(node.attrs.nodeId);
    interaction.onPlacementChange(node.attrs.nodeId, next);
    event.currentTarget.focus();
  };

  return (
    <figure
      className="preview-figure slide-positioned-figure"
      data-node-id={node.attrs.nodeId}
      data-selected={selected || undefined}
      data-align={node.attrs.align}
      style={{
        left: `${currentPlacement.x}%`,
        top: `${currentPlacement.y}%`,
        width: `${currentPlacement.width}%`,
        height: `${currentPlacement.height}%`,
      }}
    >
      {interactive && (
        <button
          type="button"
          className="slide-image-move-target"
          aria-label={node.attrs.alt || node.attrs.src}
          onClick={(event) => {
            interaction?.onSelect?.(node.attrs.nodeId);
            event.currentTarget.focus();
          }}
          onPointerDown={(event) => beginPointer(event, 'move')}
          onKeyDown={(event) => adjustWithKeyboard(event, 'move')}
        />
      )}
      {src && failedSrc !== src ? (
        <FigureGraphic
          node={node}
          src={src}
          resolvedSource={figureSource}
          placed
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <div className="preview-image-fallback">
          <span>{copy.preview.imageUnavailable}</span>
          <small>{node.attrs.alt || node.attrs.src}</small>
        </div>
      )}
      <figcaption>
        <Caption node={node} />
        <FigureSource node={node} />
      </figcaption>
      {interactive && selected && (
        <span className="slide-image-handles">
          {resizeActions.map((action) => (
            <button
              key={action}
              type="button"
              className={'slide-image-handle slide-image-handle-' + action}
              aria-label={copy.workspace.resizeImage(
                resizeDirections[locale][action],
              )}
              onClick={(event) => {
                interaction?.onSelect?.(node.attrs.nodeId);
                event.currentTarget.focus();
              }}
              onPointerDown={(event) => beginPointer(event, action)}
              onKeyDown={(event) => adjustWithKeyboard(event, action)}
            />
          ))}
        </span>
      )}
    </figure>
  );
}
function FigureBlock({
  node: originalNode,
  resolveImageUrl,
}: {
  node: Extract<DocumentNode, { type: 'figure' }>;
  resolveImageUrl: ImageUrlResolver;
}) {
  const { copy } = useDocumentCopy();
  const node = figureWithLabelStyle(
    originalNode,
    useContext(RoleStylesContext)?.figureLabel,
  );
  const slide = useContext(SlideContext);
  const interaction = useContext(FigureInteractionContext);
  const figureInteraction = readBlockLayout(node.attrs.blockLayout).locked
    ? { ...interaction, onPlacementChange: undefined }
    : interaction;
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined);
  const figureSource = resolveFigureGraphicSource(
    node,
    resolvedImageUrl(node.attrs.src, resolveImageUrl),
  );
  const src = figureSource.src;
  const beginFreePlacement = () => {
    if (!slide || !figureInteraction?.onPlacementChange) return;
    figureInteraction.onSelect?.(node.attrs.nodeId);
    figureInteraction.onPlacementChange(node.attrs.nodeId, {
      ...defaultSlideImagePlacement,
    });
  };
  const beginFreePlacementWithKeyboard = (
    event: KeyboardEvent<HTMLElement>,
  ) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    beginFreePlacement();
  };
  const layoutStarter =
    slide && figureInteraction?.onPlacementChange
      ? {
          tabIndex: 0,
          role: 'button' as const,
          'aria-label': node.attrs.alt || node.attrs.src,
          'aria-description': copy.workspace.slideLayoutHelp,
          onClick: beginFreePlacement,
          onKeyDown: beginFreePlacementWithKeyboard,
        }
      : undefined;
  const placement =
    slide && isSlideImagePlacement(node.attrs.slidePlacement)
      ? node.attrs.slidePlacement
      : undefined;
  if (placement)
    return (
      <SlidePlacedFigure
        node={node}
        resolveImageUrl={resolveImageUrl}
        placement={placement}
        interaction={figureInteraction}
      />
    );
  const width = Math.min(100, Math.max(10, Number(node.attrs.width) || 100));

  if (!src || failedSrc === src) {
    return (
      <figure
        data-node-id={node.attrs.nodeId}
        className={
          layoutStarter ? 'preview-figure slide-flow-figure' : 'preview-figure'
        }
        data-align={node.attrs.align}
        {...layoutStarter}
      >
        <div className="preview-image-fallback">
          <span>{copy.preview.imageUnavailable}</span>
          <small>{node.attrs.alt || node.attrs.src}</small>
        </div>
        <figcaption>
          <Caption node={node} />
          <FigureSource node={node} />
        </figcaption>
      </figure>
    );
  }

  return (
    <figure
      data-node-id={node.attrs.nodeId}
      className={
        layoutStarter ? 'preview-figure slide-flow-figure' : 'preview-figure'
      }
      data-align={node.attrs.align}
      style={{ width: `${width}%` }}
      {...layoutStarter}
    >
      <FigureGraphic
        node={node}
        src={src}
        resolvedSource={figureSource}
        onError={() => setFailedSrc(src)}
      />
      <figcaption>
        <Caption node={node} />
        <FigureSource node={node} />
      </figcaption>
    </figure>
  );
}

interface DecimalColumnMetrics {
  maxInt: number;
  maxFrac: number;
}

function uniformCellText(
  cell: TableCellNode | TableHeaderNode,
): { text: string; marks?: Mark[] } | null {
  if (cell.content.length !== 1) return null;
  const inline = cell.content[0].content;
  if (!inline || inline.length === 0) return null;
  const first = inline[0];
  if (first.type !== 'text') return null;
  const signature = JSON.stringify(first.marks ?? []);
  let text = '';
  for (const node of inline) {
    if (node.type !== 'text') return null;
    if (JSON.stringify(node.marks ?? []) !== signature) return null;
    text += node.text;
  }
  return { text, marks: first.marks };
}

function renderMarkedText(
  text: string,
  marks: Mark[] | undefined,
  keyPrefix: string,
): ReactNode {
  let content: ReactNode = text;
  for (const [index, mark] of (marks ?? []).entries()) {
    content = applyMark(content, mark, `${keyPrefix}-mark-${index}`);
  }
  return content;
}

function TableCellContent({
  cell,
  resolveImageUrl,
  decimalMetrics,
}: {
  cell: TableCellNode | TableHeaderNode;
  resolveImageUrl: ImageUrlResolver;
  decimalMetrics?: DecimalColumnMetrics;
}) {
  const paragraphStyles = useContext(ParagraphStylesContext);
  if (decimalMetrics) {
    const uniform = uniformCellText(cell);
    const parsed = uniform ? parseDecimalValue(uniform.text) : null;
    if (uniform && parsed) {
      const leading = /^\s*/.exec(uniform.text)?.[0] ?? '';
      const trailing = /\s*$/.exec(uniform.text)?.[0] ?? '';
      const paragraph = cell.content[0];
      return (
        <p
          key={paragraph.attrs.nodeId}
          data-node-id={paragraph.attrs.nodeId}
          style={
            paragraphStyles.get(paragraph.attrs.nodeId) ??
            textRulerStyle(paragraph.attrs.textRuler)
          }
        >
          {leading}
          <span className="kumi-decimal">
            <span
              className="kumi-decimal-int"
              style={{ minWidth: `${decimalMetrics.maxInt}ch` }}
            >
              {renderMarkedText(parsed.intPart, uniform.marks, 'dec-int')}
            </span>
            {decimalMetrics.maxFrac > 0 && (
              <span
                className="kumi-decimal-frac"
                style={{ minWidth: `${decimalMetrics.maxFrac}ch` }}
              >
                {parsed.fracPart
                  ? renderMarkedText(parsed.fracPart, uniform.marks, 'dec-frac')
                  : null}
              </span>
            )}
          </span>
          {trailing}
        </p>
      );
    }
  }
  return (
    <>
      {cell.content.map((paragraph) => (
        <p
          key={paragraph.attrs.nodeId}
          data-node-id={paragraph.attrs.nodeId}
          style={
            paragraphStyles.get(paragraph.attrs.nodeId) ??
            textRulerStyle(paragraph.attrs.textRuler)
          }
        >
          {renderInline(paragraph.content, resolveImageUrl)}
        </p>
      ))}
    </>
  );
}

/** Match Tiptap's table view: column widths come from the first row. */
function tableColumnWidths(table: TableNode): Array<number | null> | null {
  const widths: Array<number | null> = [];

  for (const cell of table.content[0]?.content ?? []) {
    for (let offset = 0; offset < (cell.attrs.colspan ?? 1); offset += 1) {
      const width = cell.attrs.colwidth?.[offset];
      widths.push(
        typeof width === 'number' && Number.isFinite(width) && width > 0
          ? width
          : null,
      );
    }
  }

  return widths.some((width) => width !== null) ? widths : null;
}

function BlockNode({
  node,
  resolveImageUrl,
}: {
  node: DocumentNode;
  resolveImageUrl: ImageUrlResolver;
}) {
  const key = node.attrs.nodeId;
  const { copy, locale } = useDocumentCopy();
  const target = useContext(AnalysisContext)?.targets.get(key);
  const paragraphStyles = useContext(ParagraphStylesContext);
  const format = useContext(FormatContext);
  const calloutTitle = (type: CalloutType) =>
    format.calloutLabel?.(type, locale) ?? copy.callout[type];
  switch (node.type) {
    case 'heading': {
      const Tag = `h${node.attrs.level}` as
        | 'h1'
        | 'h2'
        | 'h3'
        | 'h4'
        | 'h5'
        | 'h6';
      return (
        <Tag
          id={anchorId(key)}
          data-node-id={key}
          style={textRulerStyle(node.attrs.textRuler)}
        >
          {target?.number && (
            <>
              <span className="section-number">
                {formatHeadingNumber(target, locale)}
              </span>
              <span className="section-separator"> </span>
            </>
          )}
          {renderInline(node.content, resolveImageUrl)}
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p
          data-node-id={key}
          data-block-role={readBlockLayout(node.attrs.blockLayout).role}
          style={
            paragraphStyles.get(key) ?? textRulerStyle(node.attrs.textRuler)
          }
        >
          {renderInline(node.content, resolveImageUrl)}
        </p>
      );
    case 'bulletList':
      return (
        <ul data-node-id={key}>
          {node.content.map((item) => (
            <BlockNode
              key={item.attrs.nodeId}
              node={item}
              resolveImageUrl={resolveImageUrl}
            />
          ))}
        </ul>
      );
    case 'orderedList':
      return (
        <ol data-node-id={key} start={node.attrs.start}>
          {node.content.map((item) => (
            <BlockNode
              key={item.attrs.nodeId}
              node={item}
              resolveImageUrl={resolveImageUrl}
            />
          ))}
        </ol>
      );
    case 'listItem':
      return (
        <li data-node-id={key}>
          {node.content.map((child) => (
            <BlockNode
              key={child.attrs.nodeId}
              node={child}
              resolveImageUrl={resolveImageUrl}
            />
          ))}
        </li>
      );
    case 'blockquote': {
      const callout = isCalloutType(node.attrs.callout)
        ? node.attrs.callout
        : undefined;
      return (
        <blockquote data-node-id={key} data-callout={callout}>
          {callout && calloutTitle(callout) && (
            <p className="callout-title">{calloutTitle(callout)}</p>
          )}
          {node.content.map((child) => (
            <BlockNode
              key={child.attrs.nodeId}
              node={child}
              resolveImageUrl={resolveImageUrl}
            />
          ))}
        </blockquote>
      );
    }
    case 'codeBlock':
      return (
        <pre
          data-node-id={key}
          data-language={node.attrs.language ?? undefined}
        >
          <code>{node.content?.map((text) => text.text).join('') ?? ''}</code>
        </pre>
      );
    case 'figure':
      return (
        <div id={anchorId(key)}>
          <FigureBlock node={node} resolveImageUrl={resolveImageUrl} />
        </div>
      );
    case 'chart':
      return (
        <div id={anchorId(key)} data-node-id={key}>
          <ChartGraphic node={node} />
          <SharedSource referenceId={node.attrs.plot?.referenceId} />
        </div>
      );
    case 'blockMath':
      return (
        <div
          id={anchorId(key)}
          data-node-id={key}
          className="numbered-equation"
        >
          <div className="equation-body">
            <MathContent display latex={node.attrs.latex} />
            {target?.number && (
              <span className="equation-number">({target.number})</span>
            )}
          </div>
          {node.attrs.caption && (
            <div className="equation-caption">{node.attrs.caption}</div>
          )}
        </div>
      );
    case 'pageBreak':
    case 'slideBreak':
    case 'speakerNotes':
      return null;
    case 'horizontalRule':
      return <hr data-node-id={key} />;
    case 'table': {
      const ratioWidths = isTableColWidths(node.attrs.colWidths)
        ? node.attrs.colWidths
        : null;
      const columnWidths = ratioWidths ? null : tableColumnWidths(node);
      const ratioTotal =
        ratioWidths?.reduce((sum, width) => sum + width, 0) ?? 0;
      const measuredWidth =
        columnWidths?.reduce<number>((sum, width) => sum + (width ?? 0), 0) ??
        0;
      const missingWidthCount =
        columnWidths?.filter((width) => width === null).length ?? 0;
      const configuredWidth =
        typeof node.attrs.width === 'number' &&
        node.attrs.width >= 10 &&
        node.attrs.width <= 100
          ? `${node.attrs.width}%`
          : undefined;
      const tableWidthStyle: CSSProperties | undefined = ratioWidths
        ? { width: configuredWidth ?? '100%' }
        : columnWidths
          ? missingWidthCount === 0
            ? { width: `${measuredWidth}px`, maxWidth: '100%' }
            : { minWidth: `${measuredWidth + 80 * missingWidthCount}px` }
          : configuredWidth
            ? { width: configuredWidth }
            : undefined;
      const { headerRows, bodyRows } = splitTableHeaderRows(node.content);
      const { positions } = computeTableGridPositions(node.content);
      const nowrapSet = new Set(node.attrs.nowrapCols ?? []);
      const resolveCellAlignment = (
        cell: TableHeaderNode | TableCellNode,
      ): TableColumnAlignment | null => {
        if (cell.type === 'tableHeader') {
          return cell.attrs.align ?? node.attrs.headerAlign ?? null;
        }
        const placement = positions.get(cell.attrs.nodeId);
        return (
          cell.attrs.align ??
          (placement && placement.colspan === 1
            ? (node.attrs.colAlign?.[placement.col] ?? null)
            : null)
        );
      };
      // Pre-compute max integer and fractional digit widths for each decimal column.
      const decimalColumns = new Map<number, DecimalColumnMetrics>();
      for (const row of bodyRows) {
        for (const cell of row.content ?? []) {
          if (cell.type !== 'tableCell') continue;
          const placement = positions.get(cell.attrs.nodeId);
          if (!placement || placement.colspan !== 1) continue;
          if (resolveCellAlignment(cell) !== 'decimal') continue;
          const uniform = uniformCellText(cell);
          const parsed = uniform ? parseDecimalValue(uniform.text) : null;
          if (!parsed) continue;
          const current = decimalColumns.get(placement.col) ?? {
            maxInt: 0,
            maxFrac: 0,
          };
          decimalColumns.set(placement.col, {
            maxInt: Math.max(current.maxInt, parsed.intPart.length),
            maxFrac: Math.max(current.maxFrac, parsed.fracPart.length),
          });
        }
      }
      const renderRow = (row: (typeof node.content)[number]) => (
        <tr key={row.attrs.nodeId}>
          {(row.content ?? []).map((cell) => {
            const Cell = cell.type === 'tableHeader' ? 'th' : 'td';
            const placement = positions.get(cell.attrs.nodeId);
            const effectiveAlign = resolveCellAlignment(cell);
            const isDecimal =
              cell.type === 'tableCell' && effectiveAlign === 'decimal';
            const decimalMetrics =
              isDecimal && placement && placement.colspan === 1
                ? decimalColumns.get(placement.col)
                : undefined;
            const isNowrap =
              cell.attrs.nowrap === true ||
              (placement !== undefined &&
                placement.colspan === 1 &&
                nowrapSet.has(placement.col + 1));
            return (
              <Cell
                key={cell.attrs.nodeId}
                colSpan={cell.attrs.colspan ?? 1}
                rowSpan={cell.attrs.rowspan ?? 1}
                data-align={isDecimal ? 'decimal' : undefined}
                data-explicit-align={
                  cell.type === 'tableHeader' && effectiveAlign
                    ? effectiveAlign
                    : undefined
                }
                data-nowrap={isNowrap ? 'true' : undefined}
                style={{
                  textAlign:
                    effectiveAlign && effectiveAlign !== 'decimal'
                      ? effectiveAlign
                      : undefined,
                  backgroundColor: cell.attrs.fill ?? undefined,
                  color: tableFillTextColor(cell.attrs.fill),
                  ...tableCellBorderStyle(cell.attrs.borders),
                }}
              >
                <TableCellContent
                  cell={cell}
                  resolveImageUrl={resolveImageUrl}
                  decimalMetrics={decimalMetrics}
                />
              </Cell>
            );
          })}
        </tr>
      );
      return (
        <div
          className="preview-table-wrap"
          id={anchorId(key)}
          data-node-id={key}
        >
          <table
            className={
              ratioWidths || columnWidths ? 'preview-table-sized' : undefined
            }
            style={tableWidthStyle}
          >
            {(target?.number || node.attrs.caption) && (
              <caption>
                <Caption node={node} />
              </caption>
            )}
            {ratioWidths && ratioTotal > 0 && (
              <colgroup>
                {ratioWidths.map((width, index) => (
                  <col
                    key={index}
                    style={{
                      width: `${Math.round((width / ratioTotal) * 10000) / 100}%`,
                    }}
                  />
                ))}
              </colgroup>
            )}
            {columnWidths && (
              <colgroup>
                {columnWidths.map((width, index) => (
                  <col key={index} style={width ? { width } : undefined} />
                ))}
              </colgroup>
            )}
            {headerRows.length > 0 && (
              <thead>{headerRows.map(renderRow)}</thead>
            )}
            {bodyRows.length > 0 && <tbody>{bodyRows.map(renderRow)}</tbody>}
          </table>
          <SharedSource referenceId={node.attrs.sourceReferenceId} />
        </div>
      );
    }
    case 'tableRow':
    case 'tableHeader':
    case 'tableCell':
      return null;
  }
}

/** Shared by an optional contents page and the first body page. Page numbers are not inferred. */
export function DocumentContents({
  document,
  analysis,
  locale = 'ja',
  showEmpty = false,
}: {
  document: DocumentData;
  analysis: DocumentAnalysis;
  locale?: AppLocale;
  showEmpty?: boolean;
}) {
  const copy = messages[locale];
  const report = document.type === 'report';
  const settings = resolveReportSettings(document.metadata);
  const outline = report ? reportOutline(document, analysis) : analysis.outline;
  const lists = report
    ? [
        {
          enabled: settings.list_figures,
          type: 'figure',
          title: locale === 'ja' ? '図目次' : 'List of figures',
        },
        {
          enabled: settings.list_tables,
          type: 'table',
          title: locale === 'ja' ? '表目次' : 'List of tables',
        },
      ]
    : [];
  const emptyMessage =
    locale === 'ja'
      ? '掲載する項目がありません。見出しや図表の設定を確認してください。'
      : 'No entries to display. Check the heading or figure/table settings.';
  return (
    <>
      {document.metadata.toc === true && (outline.length > 0 || showEmpty) && (
        <nav className="document-toc" aria-label={copy.preview.toc}>
          <h2>
            {report
              ? contentsTitle(locale, document.metadata, settings)
              : copy.preview.toc}
          </h2>
          {outline.length ? (
            <ol>
              {outline.map((entry) => (
                <li
                  key={entry.nodeId}
                  data-toc-level={entry.level ?? 1}
                  style={{ paddingLeft: `${((entry.level ?? 1) - 1) * 16}px` }}
                >
                  <a href={`#${encodeURIComponent(anchorId(entry.nodeId))}`}>
                    {entry.number && (
                      <>
                        <span className="toc-number">
                          {formatHeadingNumber(entry, locale)}
                        </span>{' '}
                      </>
                    )}
                    {entry.title}
                  </a>
                </li>
              ))}
            </ol>
          ) : (
            <p className="document-contents-empty">{emptyMessage}</p>
          )}
        </nav>
      )}
      {lists
        .filter((list) => list.enabled)
        .map((list) => {
          const entries = [...analysis.targets.values()].filter(
            (entry) => entry.type === list.type && Boolean(entry.number),
          );
          return entries.length || showEmpty ? (
            <nav
              className="document-toc document-caption-list"
              aria-label={list.title}
              key={list.type}
            >
              <h2>{list.title}</h2>
              {entries.length ? (
                <ol>
                  {entries.map((entry) => {
                    const displayTitle = entry.tocTitle || entry.title;
                    return (
                      <li key={entry.nodeId} data-toc-level={1}>
                        <a
                          href={`#${encodeURIComponent(anchorId(entry.nodeId))}`}
                        >
                          {entry.number
                            ? `${formatSemanticReference(entry, locale)}${displayTitle ? (report ? settings.caption_separator : defaultCaptionSeparator) : ''}`
                            : ''}
                          {displayTitle}
                        </a>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="document-contents-empty">{emptyMessage}</p>
              )}
            </nav>
          ) : null;
        })}
    </>
  );
}

export function DocumentRenderer({
  document,
  locale = 'ja',
  resolveImageUrl = (source) => source,
  nodes,
  analysis,
  showToc = true,
  figureInteraction,
  speakerNotes = false,
  slideLayout,
  slideComposite,
  roleStyles,
}: DocumentRendererProps) {
  const copy = messages[locale];
  const computed = useMemo(
    () => analysis ?? analyzeDocument(document),
    [analysis, document],
  );
  const paragraphStyles = useMemo(() => {
    const styles = new Map<string, CSSProperties>();
    if (document.type !== 'report') return styles;
    const settings = resolvePageSettings(document.metadata);
    const topLevelIds = new Set(
      document.children.map((node) => node.attrs.nodeId),
    );
    const leads = paragraphIndentLeads(document.children);
    for (const node of walkDocumentTree(document.children)) {
      if (node.type === 'paragraph') {
        styles.set(
          node.attrs.nodeId,
          resolveParagraphIndent(
            node,
            settings,
            indentContext(
              leads,
              node.attrs.nodeId,
              topLevelIds.has(node.attrs.nodeId),
            ),
          ).style,
        );
      }
    }
    return styles;
  }, [document]);
  const footnoteNumbers = useMemo(
    () =>
      new Map(
        collectFootnotes(document.children).map(
          (footnote, index) => [footnote, index + 1] as const,
        ),
      ),
    [document.children],
  );
  const format = useMemo(() => {
    if (document.type !== 'report')
      return { separator: defaultCaptionSeparator };
    const settings = resolveReportSettings(document.metadata);
    return {
      separator: settings.caption_separator,
      calloutLabel: (type: CalloutType, target: AppLocale) =>
        calloutLabel(type, target, document.metadata, settings),
    };
  }, [document.type, document.metadata]);
  const pageNodes = nodes ?? document.children;
  const blocks = speakerNotes
    ? pageNodes.flatMap((node) =>
        node.type === 'speakerNotes' ? node.content : [],
      )
    : pageNodes;
  const footnotes = speakerNotes ? [] : collectFootnotes(pageNodes);
  const composite =
    document.type === 'slide' && !speakerNotes && slideLayout === 'composite'
      ? (slideComposite ?? createSlideComposite(blocks))
      : undefined;
  const compositeGroups = composite
    ? groupSlideCompositeNodes(blocks, composite)
    : undefined;
  const layoutGroups =
    document.type === 'slide' && !speakerNotes && slideLayout
      ? groupSlideDesignNodes(
          blocks.filter((node) => node.type !== 'speakerNotes'),
          slideLayout,
        )
      : null;
  const renderBlocks = (content: DocumentNode[]) =>
    content.map((node) => (
      <BlockNode
        key={node.attrs.nodeId}
        node={node}
        resolveImageUrl={resolveImageUrl}
      />
    ));
  const renderRegion = (
    region: keyof NonNullable<typeof compositeGroups>['regions'],
  ) => {
    const content = compositeGroups?.regions[region];
    if (!content?.length) return null;
    const labels =
      locale === 'ja'
        ? {
            full: '全幅上部',
            left: composite?.reverseColumns ? '右側' : '左側',
            'right-top': composite?.reverseColumns ? '左上' : '右上',
            'right-bottom': composite?.reverseColumns ? '左下' : '右下',
            bottom: '全幅下部',
          }
        : {
            full: 'Full-width top',
            left: composite?.reverseColumns ? 'Right' : 'Left',
            'right-top': composite?.reverseColumns ? 'Top left' : 'Top right',
            'right-bottom': composite?.reverseColumns
              ? 'Bottom left'
              : 'Bottom right',
            bottom: 'Full-width bottom',
          };
    return (
      <section
        key={region}
        className={`slide-composite-region slide-composite-${region}`}
        data-composite-region={region}
        aria-label={labels[region]}
      >
        {renderBlocks(content)}
      </section>
    );
  };
  return (
    <FigureReferencesContext.Provider
      value={figureReferences(document.metadata)}
    >
      <LocaleContext.Provider value={locale}>
        <AnalysisContext.Provider value={computed}>
          <FormatContext.Provider value={format}>
            <ParagraphStylesContext.Provider value={paragraphStyles}>
              <SlideContext.Provider value={document.type === 'slide'}>
                <RoleStylesContext.Provider value={roleStyles}>
                  <FigureInteractionContext.Provider value={figureInteraction}>
                    <FootnoteContext.Provider value={footnoteNumbers}>
                      <div className="document-renderer">
                        {showToc && !speakerNotes && (
                          <DocumentContents
                            document={document}
                            analysis={computed}
                            locale={locale}
                          />
                        )}
                        {compositeGroups ? (
                          <>
                            {compositeGroups.title &&
                              renderBlocks([compositeGroups.title])}
                            {renderRegion('full')}
                            <div
                              className="slide-composite-grid"
                              data-reverse={
                                composite?.reverseColumns || undefined
                              }
                            >
                              {!composite?.reverseColumns &&
                                renderRegion('left')}
                              <div className="slide-composite-sidebar">
                                {renderRegion('right-top')}
                                {renderRegion('right-bottom')}
                              </div>
                              {composite?.reverseColumns &&
                                renderRegion('left')}
                            </div>
                            {renderRegion('bottom')}
                            {renderBlocks(compositeGroups.manual)}
                          </>
                        ) : layoutGroups ? (
                          <>
                            {layoutGroups.title &&
                              renderBlocks([layoutGroups.title])}
                            <div className="slide-design-columns">
                              {layoutGroups.columns.map((column, index) => (
                                <div
                                  key={index}
                                  className="slide-design-column"
                                >
                                  {renderBlocks(column)}
                                </div>
                              ))}
                            </div>
                          </>
                        ) : (
                          renderBlocks(blocks)
                        )}
                        {footnotes.length > 0 && (
                          <ol
                            className="document-footnotes"
                            aria-label={copy.preview.footnotes}
                          >
                            {footnotes.map((footnote) => {
                              const number = footnoteNumbers.get(footnote) ?? 0;
                              return (
                                <li
                                  key={number}
                                  id={footnoteId(number)}
                                  value={number}
                                >
                                  <span className="footnote-text">
                                    {footnote.attrs.text}
                                  </span>{' '}
                                  <a
                                    className="footnote-back"
                                    href={`#${footnoteReferenceId(number)}`}
                                    aria-label={copy.preview.footnoteBack(
                                      number,
                                    )}
                                  >
                                    ↩
                                  </a>
                                </li>
                              );
                            })}
                          </ol>
                        )}
                      </div>
                    </FootnoteContext.Provider>
                  </FigureInteractionContext.Provider>
                </RoleStylesContext.Provider>
              </SlideContext.Provider>
            </ParagraphStylesContext.Provider>
          </FormatContext.Provider>
        </AnalysisContext.Provider>
      </LocaleContext.Provider>
    </FigureReferencesContext.Provider>
  );
}
