import { preservedContentSchema } from './preserved-content';
import { blockLayoutSchema } from './block-layout';
import { blockLibrarySchema } from './block-library';
import { chartPlotSchema } from './chart';
import {
  readerSupplementsSchema,
  syncReaderSupplementPositions,
} from './reader-supplement';
import { z } from 'zod';

import { isSafeResourceUrl } from '@/src/security/resource-url';

import {
  isCalloutType,
  maximumFootnoteLength,
  type DocumentData,
} from './model';
import { booleanMetadataKeys, stringMetadataKeys } from './metadata';
import { pageSettingsIssues } from './page-settings';
import { reportStyleIssues } from './report-style';
import { reportSettingsIssues } from './report-settings';
import { labelPattern, semanticTypes } from './semantics';
import {
  isTableCellBorders,
  isTableColAlign,
  isTableColWidths,
  isTableColumnAlignment,
  isTableHeaderAlignment,
  isTableNowrapCols,
  maximumTableColumnWidth,
  tableBorderSides,
} from './table';
import { isSlideImagePlacement } from './slide-layout';
import { slideDesignIssues, slidePresetsSchema } from './slide-design';
import { isTextRuler } from './text-ruler';
import { isFirstLineIndent } from './paragraph-format';
import { figureEditSchema, figureReferencesSchema } from './figure-edit';

const documentEnvelopeSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    type: z.enum(['report', 'slide']),
    metadata: z.record(z.string(), z.unknown()),
    children: z.array(z.unknown()),
  })
  .strict();

const blockTypes = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'blockquote',
  'codeBlock',
  'figure',
  'blockMath',
  'chart',
  'horizontalRule',
  'pageBreak',
  'slideBreak',
  'table',
]);
const markTypes = new Set(['bold', 'italic', 'strike', 'code', 'link']);

type RecordValue = Record<string, unknown>;
type NodeParent =
  | 'root'
  | 'list'
  | 'listItem'
  | 'blockquote'
  | 'speakerNotes'
  | 'table'
  | 'tableRow'
  | 'tableCell';

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertJsonValue(
  value: unknown,
  path: string,
  issues: string[],
  ancestors: Set<object>,
): void {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return;
  }
  if (typeof value !== 'object' || value === null) {
    issues.push(`${path}: JSON互換の値が必要です`);
    return;
  }
  if (ancestors.has(value)) {
    issues.push(`${path}: 循環参照は使用できません`);
    return;
  }

  const nextAncestors = new Set(ancestors).add(value);
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertJsonValue(entry, `${path}.${index}`, issues, nextAncestors),
    );
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      issues.push(`${path}.${key}: 使用できないキーです`);
      continue;
    }
    assertJsonValue(entry, `${path}.${key}`, issues, nextAncestors);
  }
}

function expectRecord(
  value: unknown,
  path: string,
  issues: string[],
): RecordValue | undefined {
  if (!isRecord(value)) {
    issues.push(`${path}: オブジェクトが必要です`);
    return undefined;
  }
  return value;
}

function expectString(
  value: unknown,
  path: string,
  issues: string[],
  options: { nullable?: boolean; nonEmpty?: boolean } = {},
): void {
  if (options.nullable && value === null) return;
  if (
    typeof value !== 'string' ||
    (options.nonEmpty === true && value.trim().length === 0)
  ) {
    issues.push(
      `${path}: ${options.nullable ? '文字列またはnull' : '文字列'}が必要です`,
    );
  }
}

function validateAttrs(
  node: RecordValue,
  path: string,
  issues: string[],
): RecordValue | undefined {
  return expectRecord(node.attrs, `${path}.attrs`, issues);
}

function validateNodeId(
  attrs: RecordValue | undefined,
  path: string,
  issues: string[],
  nodeIds: Set<string>,
): void {
  if (!attrs) return;
  const nodeId = attrs.nodeId;
  expectString(nodeId, `${path}.attrs.nodeId`, issues, { nonEmpty: true });
  if (typeof nodeId !== 'string' || nodeId.trim().length === 0) return;
  if (nodeIds.has(nodeId)) {
    issues.push(`${path}.attrs.nodeId: nodeId「${nodeId}」が重複しています`);
  } else {
    nodeIds.add(nodeId);
  }
}

function validateMarks(value: unknown, path: string, issues: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issues.push(`${path}: 配列が必要です`);
    return;
  }
  value.forEach((entry, index) => {
    const markPath = `${path}.${index}`;
    const mark = expectRecord(entry, markPath, issues);
    if (!mark) return;
    if (typeof mark.type !== 'string' || !markTypes.has(mark.type)) {
      issues.push(`${markPath}.type: 対応していないmarkです`);
      return;
    }
    if (mark.attrs !== undefined) {
      const attrs = expectRecord(mark.attrs, `${markPath}.attrs`, issues);
      if (!attrs) return;
      for (const key of ['href', 'target', 'rel']) {
        if (attrs[key] !== undefined) {
          expectString(attrs[key], `${markPath}.attrs.${key}`, issues);
        }
      }
    }
    if (mark.type === 'link') {
      const attrs = isRecord(mark.attrs) ? mark.attrs : undefined;
      expectString(attrs?.href, `${markPath}.attrs.href`, issues, {
        nonEmpty: true,
      });
      if (
        typeof attrs?.href === 'string' &&
        !isSafeResourceUrl(attrs.href, 'link')
      ) {
        issues.push(`${markPath}.attrs.href: 安全でないリンクURLです`);
      }
    }
  });
}

function validateInlineNode(
  value: unknown,
  path: string,
  issues: string[],
  nodeIds: Set<string>,
): void {
  const node = expectRecord(value, path, issues);
  if (!node) return;

  switch (node.type) {
    case 'reference': {
      const attrs = validateAttrs(node, path, issues);
      if (
        typeof attrs?.target !== 'string' ||
        !labelPattern.test(attrs.target)
      ) {
        issues.push(`${path}.attrs.target: 有効な参照ラベルが必要です`);
      }
      if (
        node.content !== undefined ||
        node.text !== undefined ||
        node.marks !== undefined
      ) {
        issues.push(`${path}: referenceにcontent/text/marksは指定できません`);
      }
      break;
    }
    case 'text':
      expectString(node.text, `${path}.text`, issues);
      validateMarks(node.marks, `${path}.marks`, issues);
      if (node.attrs !== undefined || node.content !== undefined) {
        issues.push(`${path}: text nodeにattrs/contentは指定できません`);
      }
      break;
    case 'inlineMath': {
      const attrs = validateAttrs(node, path, issues);
      expectString(attrs?.latex, `${path}.attrs.latex`, issues);
      if (
        node.content !== undefined ||
        node.text !== undefined ||
        node.marks !== undefined
      ) {
        issues.push(`${path}: inlineMathにcontent/text/marksは指定できません`);
      }
      break;
    }
    case 'inlineImage': {
      const attrs = validateAttrs(node, path, issues);
      validateNodeId(attrs, path, issues, nodeIds);
      expectString(attrs?.src, `${path}.attrs.src`, issues, { nonEmpty: true });
      expectString(attrs?.alt, `${path}.attrs.alt`, issues);
      expectString(attrs?.title, `${path}.attrs.title`, issues, {
        nullable: true,
      });
      if (
        typeof attrs?.src === 'string' &&
        !isSafeResourceUrl(attrs.src, 'image')
      ) {
        issues.push(`${path}.attrs.src: 安全でない画像URLです`);
      }
      if (
        node.content !== undefined ||
        node.text !== undefined ||
        node.marks !== undefined
      ) {
        issues.push(`${path}: inlineImageにcontent/text/marksは指定できません`);
      }
      break;
    }
    case 'footnote': {
      const attrs = validateAttrs(node, path, issues);
      const text = attrs?.text;
      if (
        typeof text !== 'string' ||
        text.length === 0 ||
        // Markdown cannot keep surrounding whitespace or line breaks in a note.
        text !== text.trim() ||
        text.length > maximumFootnoteLength ||
        /[\r\n]/.test(text)
      ) {
        issues.push(
          `${path}.attrs.text: 前後の空白と改行を含まない1から${maximumFootnoteLength}文字の脚注が必要です`,
        );
      }
      if (
        node.content !== undefined ||
        node.text !== undefined ||
        node.marks !== undefined
      ) {
        issues.push(`${path}: footnoteにcontent/text/marksは指定できません`);
      }
      break;
    }
    case 'hardBreak':
      if (
        node.attrs !== undefined ||
        node.content !== undefined ||
        node.text !== undefined
      ) {
        issues.push(`${path}: hardBreakにattrs/content/textは指定できません`);
      }
      break;
    default:
      issues.push(`${path}.type: 対応していないinline nodeです`);
  }
}

function validateInlineContent(
  value: unknown,
  path: string,
  issues: string[],
  nodeIds: Set<string>,
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issues.push(`${path}: 配列が必要です`);
    return;
  }
  value.forEach((entry, index) =>
    validateInlineNode(entry, `${path}.${index}`, issues, nodeIds),
  );
}

function validateChildNodes(
  value: unknown,
  path: string,
  parent: NodeParent,
  issues: string[],
  nodeIds: Set<string>,
): void {
  if (!Array.isArray(value)) {
    issues.push(`${path}: 配列が必要です`);
    return;
  }
  value.forEach((entry, index) =>
    validateBlockNode(entry, `${path}.${index}`, parent, issues, nodeIds),
  );
}

function requireNonEmptyContent(
  value: unknown,
  path: string,
  issues: string[],
): void {
  if (Array.isArray(value) && value.length === 0) {
    issues.push(`${path}: 1つ以上の子nodeが必要です`);
  }
}

const maximumTableSpan = 100;

function validTableSpan(value: unknown): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= maximumTableSpan
    ? value
    : 1;
}

function validateTableSpan(
  value: unknown,
  path: string,
  issues: string[],
): void {
  if (value === undefined) return;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > maximumTableSpan
  ) {
    issues.push(`${path}: 1から${maximumTableSpan}の整数が必要です`);
  }
}

function validateTableCellFormatting(
  attrs: RecordValue | undefined,
  path: string,
  issues: string[],
): void {
  validateTableSpan(attrs?.colspan, `${path}.attrs.colspan`, issues);
  validateTableSpan(attrs?.rowspan, `${path}.attrs.rowspan`, issues);

  const colspan = validTableSpan(attrs?.colspan);
  const colwidth = attrs?.colwidth;
  if (colwidth !== undefined && colwidth !== null) {
    if (!Array.isArray(colwidth) || colwidth.length !== colspan) {
      issues.push(
        `${path}.attrs.colwidth: colspanと同じ数の列幅、またはnullが必要です`,
      );
    } else {
      colwidth.forEach((width, index) => {
        if (
          typeof width !== 'number' ||
          !Number.isFinite(width) ||
          (width !== 0 && (width < 20 || width > maximumTableColumnWidth))
        ) {
          issues.push(
            `${path}.attrs.colwidth.${index}: 0（未設定）または20から4000の有限な数値が必要です`,
          );
        }
      });
    }
  }

  const borders = attrs?.borders;
  if (borders === undefined || borders === null) return;
  if (!isTableCellBorders(borders)) {
    issues.push(
      `${path}.attrs.borders: top/right/bottom/leftの安全な罫線設定が必要です`,
    );
    return;
  }
  for (const side of tableBorderSides) {
    const border = borders[side];
    if (border === undefined || border === null) continue;
    if (!/^#[0-9a-fA-F]{6}$/.test(border.color)) {
      issues.push(`${path}.attrs.borders.${side}.color: #RRGGBBが必要です`);
    }
  }
}

function validateSlidePlacementScope(
  value: unknown,
  path: string,
  documentType: DocumentData['type'],
  issues: string[],
): void {
  if (!isRecord(value)) return;
  const attrs = isRecord(value.attrs) ? value.attrs : undefined;
  if (
    documentType !== 'slide' &&
    value.type === 'figure' &&
    attrs?.slidePlacement !== undefined &&
    attrs.slidePlacement !== null
  ) {
    issues.push(path + '.attrs.slidePlacement: Slide文書だけに指定できます');
  }
  if (Array.isArray(value.content)) {
    value.content.forEach((child, index) =>
      validateSlidePlacementScope(
        child,
        path + '.content.' + index,
        documentType,
        issues,
      ),
    );
  }
}

/** Rejects malformed merged-cell grids before they reach the editor or renderer. */
function validateTableGrid(
  table: RecordValue,
  path: string,
  issues: string[],
): void {
  if (!Array.isArray(table.content)) return;
  const rows = table.content;
  const occupied = rows.map(() => new Set<number>());
  let width = 0;

  for (const [rowIndex, rowValue] of rows.entries()) {
    const row = isRecord(rowValue) ? rowValue : undefined;
    const cells = Array.isArray(row?.content) ? row.content : [];
    let column = 0;
    for (const [cellIndex, cellValue] of cells.entries()) {
      const cell = isRecord(cellValue) ? cellValue : undefined;
      const attrs = isRecord(cell?.attrs) ? cell.attrs : undefined;
      const colspan = validTableSpan(attrs?.colspan);
      const rowspan = validTableSpan(attrs?.rowspan);
      while (occupied[rowIndex].has(column)) column += 1;
      if (rowIndex + rowspan > rows.length) {
        issues.push(
          `${path}.content.${rowIndex}.content.${cellIndex}.attrs.rowspan: 表の最終行を超えています`,
        );
      }
      for (let nextRow = rowIndex; nextRow < rowIndex + rowspan; nextRow += 1) {
        if (!occupied[nextRow]) break;
        for (
          let nextColumn = column;
          nextColumn < column + colspan;
          nextColumn += 1
        ) {
          if (occupied[nextRow].has(nextColumn)) {
            issues.push(
              `${path}.content.${rowIndex}.content.${cellIndex}: 結合セルが他のセルと重なっています`,
            );
            continue;
          }
          occupied[nextRow].add(nextColumn);
        }
      }
      column += colspan;
    }
    width = Math.max(
      width,
      ...[...occupied[rowIndex]].map((columnIndex) => columnIndex + 1),
    );
  }

  if (width === 0) {
    issues.push(`${path}.content: 表には少なくとも1つのセルが必要です`);
    return;
  }
  for (const [rowIndex, columns] of occupied.entries()) {
    for (let column = 0; column < width; column += 1) {
      if (!columns.has(column)) {
        issues.push(
          `${path}.content.${rowIndex}: 結合セルを含む表の列数が一致していません`,
        );
        break;
      }
    }
  }
}

function validateBlockNode(
  value: unknown,
  path: string,
  parent: NodeParent,
  issues: string[],
  nodeIds: Set<string>,
): void {
  const node = expectRecord(value, path, issues);
  if (!node) return;
  if (typeof node.type !== 'string') {
    issues.push(`${path}.type: node typeが必要です`);
    return;
  }
  if (node.text !== undefined || node.marks !== undefined) {
    issues.push(`${path}: block nodeにtext/marksは直接指定できません`);
  }

  const validForParent =
    (parent === 'root' || parent === 'listItem' || parent === 'blockquote') &&
    blockTypes.has(node.type);
  const validListItem = parent === 'list' && node.type === 'listItem';
  const validRow = parent === 'table' && node.type === 'tableRow';
  const validCell =
    parent === 'tableRow' &&
    (node.type === 'tableHeader' || node.type === 'tableCell');
  const validCellParagraph =
    parent === 'tableCell' && node.type === 'paragraph';
  const validNotes = parent === 'root' && node.type === 'speakerNotes';
  const validNotesParagraph =
    parent === 'speakerNotes' && node.type === 'paragraph';
  if (
    !validForParent &&
    !validListItem &&
    !validRow &&
    !validCell &&
    !validCellParagraph &&
    !validNotes &&
    !validNotesParagraph
  ) {
    issues.push(
      `${path}.type: ${parent}の子として${node.type}は使用できません`,
    );
  }

  const attrs = validateAttrs(node, path, issues);
  validateNodeId(attrs, path, issues, nodeIds);

  if (attrs) {
    if (
      attrs.blockLayout != null &&
      !blockLayoutSchema.safeParse(attrs.blockLayout).success
    )
      issues.push(
        `${path}.attrs.blockLayout: 名前・グループ・ロック・役割を確認してください`,
      );
    if (
      attrs.fill != null &&
      (!(node.type === 'tableCell' || node.type === 'tableHeader') ||
        typeof attrs.fill !== 'string' ||
        !/^#[0-9a-f]{6}$/i.test(attrs.fill))
    )
      issues.push(`${path}.attrs.fill: 表セルの色は#RRGGBBで指定してください`);
    if (attrs.textRuler !== undefined) {
      if (node.type !== 'paragraph' && node.type !== 'heading') {
        issues.push(`${path}.attrs.textRuler: 段落・見出しだけに指定できます`);
      } else if (attrs.textRuler !== null && !isTextRuler(attrs.textRuler)) {
        issues.push(
          `${path}.attrs.textRuler: left・rightは0〜85、合計85以下、firstLineは0〜(100-right)の有限数値が必要です`,
        );
      }
    }
    if (attrs.firstLineIndent !== undefined) {
      if (node.type !== 'paragraph') {
        issues.push(`${path}.attrs.firstLineIndent: 段落だけに指定できます`);
      } else if (
        attrs.firstLineIndent !== null &&
        !isFirstLineIndent(attrs.firstLineIndent)
      ) {
        issues.push(
          `${path}.attrs.firstLineIndent: modeはinherit、またはemと0〜8の有限数値valueを指定してください`,
        );
      }
    }
    for (const key of ['toc', 'appendix']) {
      if (attrs[key] === undefined || attrs[key] === null) continue;
      if (node.type !== 'heading')
        issues.push(`${path}.attrs.${key}: 見出しだけに指定できます`);
      if (typeof attrs[key] !== 'boolean')
        issues.push(`${path}.attrs.${key}: booleanが必要です`);
    }
    if (attrs.callout !== undefined && attrs.callout !== null) {
      if (node.type !== 'blockquote')
        issues.push(`${path}.attrs.callout: 引用だけに指定できます`);
      else if (!isCalloutType(attrs.callout))
        issues.push(
          `${path}.attrs.callout: note、tip、important、warning、cautionのいずれかが必要です`,
        );
    }
    if (attrs.tocCaption !== undefined && attrs.tocCaption !== null) {
      if (node.type !== 'figure' && node.type !== 'table') {
        issues.push(`${path}.attrs.tocCaption: 図・表だけに指定できます`);
      } else if (typeof attrs.tocCaption !== 'string') {
        issues.push(`${path}.attrs.tocCaption: 文字列が必要です`);
      }
    }
    for (const key of ['label', 'caption', 'numbered']) {
      const entry = attrs[key];
      if (entry === undefined || entry === null) continue;
      if (
        !semanticTypes.has(node.type) &&
        !(node.type === 'chart' && key === 'caption')
      )
        issues.push(`${path}.attrs.${key}: このnodeには指定できません`);
      if (
        key === 'label' &&
        (typeof entry !== 'string' || !labelPattern.test(entry))
      )
        issues.push(
          `${path}.attrs.label: 英字から始まる128文字以内の英数字・:._-を指定してください`,
        );
      if (
        key === 'caption' &&
        (node.type === 'heading' || typeof entry !== 'string')
      )
        issues.push(
          `${path}.attrs.caption: 図・表・式の文字列だけを指定できます`,
        );
      if (key === 'numbered' && typeof entry !== 'boolean')
        issues.push(`${path}.attrs.numbered: booleanが必要です`);
    }
  }

  switch (node.type) {
    case 'paragraph':
      validateInlineContent(node.content, `${path}.content`, issues, nodeIds);
      break;
    case 'heading': {
      const level = attrs?.level;
      if (
        typeof level !== 'number' ||
        !Number.isInteger(level) ||
        level < 1 ||
        level > 6
      ) {
        issues.push(`${path}.attrs.level: 1から6の整数が必要です`);
      }
      validateInlineContent(node.content, `${path}.content`, issues, nodeIds);
      break;
    }
    case 'bulletList':
      requireNonEmptyContent(node.content, `${path}.content`, issues);
      validateChildNodes(
        node.content,
        `${path}.content`,
        'list',
        issues,
        nodeIds,
      );
      break;
    case 'orderedList':
      if (
        typeof attrs?.start !== 'number' ||
        !Number.isInteger(attrs.start) ||
        attrs.start < 1
      ) {
        issues.push(`${path}.attrs.start: 1以上の整数が必要です`);
      }
      requireNonEmptyContent(node.content, `${path}.content`, issues);
      validateChildNodes(
        node.content,
        `${path}.content`,
        'list',
        issues,
        nodeIds,
      );
      break;
    case 'listItem':
      requireNonEmptyContent(node.content, `${path}.content`, issues);
      validateChildNodes(
        node.content,
        `${path}.content`,
        'listItem',
        issues,
        nodeIds,
      );
      break;
    case 'blockquote':
      requireNonEmptyContent(node.content, `${path}.content`, issues);
      validateChildNodes(
        node.content,
        `${path}.content`,
        'blockquote',
        issues,
        nodeIds,
      );
      break;
    case 'speakerNotes':
      requireNonEmptyContent(node.content, `${path}.content`, issues);
      validateChildNodes(
        node.content,
        `${path}.content`,
        'speakerNotes',
        issues,
        nodeIds,
      );
      break;
    case 'codeBlock':
      expectString(attrs?.language, `${path}.attrs.language`, issues, {
        nullable: true,
      });
      if (node.content !== undefined) {
        if (!Array.isArray(node.content)) {
          issues.push(`${path}.content: 配列が必要です`);
        } else {
          node.content.forEach((entry, index) => {
            const textPath = `${path}.content.${index}`;
            const text = expectRecord(entry, textPath, issues);
            if (!text || text.type !== 'text') {
              issues.push(
                `${textPath}.type: codeBlockにはtextだけを指定できます`,
              );
              return;
            }
            expectString(text.text, `${textPath}.text`, issues);
            if (text.marks !== undefined) {
              issues.push(
                `${textPath}.marks: codeBlock内のtextにmarkは指定できません`,
              );
            }
          });
        }
      }
      break;
    case 'figure':
      if (
        attrs?.figureEdit != null &&
        !figureEditSchema.safeParse(attrs.figureEdit).success
      ) {
        issues.push(
          `${path}.attrs.figureEdit: 図の編集情報（切り抜き・注釈・出典）を確認してください`,
        );
      }
      expectString(attrs?.src, `${path}.attrs.src`, issues, { nonEmpty: true });
      expectString(attrs?.alt, `${path}.attrs.alt`, issues);
      expectString(attrs?.title, `${path}.attrs.title`, issues, {
        nullable: true,
      });
      if (
        typeof attrs?.width !== 'number' ||
        !Number.isFinite(attrs.width) ||
        attrs.width < 10 ||
        attrs.width > 100
      ) {
        issues.push(`${path}.attrs.width: 10から100の数値が必要です`);
      }
      if (!['left', 'center', 'right'].includes(String(attrs?.align))) {
        issues.push(
          `${path}.attrs.align: left、center、rightのいずれかが必要です`,
        );
      }
      if (
        attrs?.slidePlacement !== undefined &&
        attrs.slidePlacement !== null &&
        !isSlideImagePlacement(attrs.slidePlacement)
      ) {
        issues.push(
          `${path}.attrs.slidePlacement: スライド内に収まるx、y、width、heightが必要です`,
        );
      }
      if (
        typeof attrs?.src === 'string' &&
        !isSafeResourceUrl(attrs.src, 'image')
      ) {
        issues.push(`${path}.attrs.src: 安全でない画像URLです`);
      }
      if (node.content !== undefined) {
        issues.push(`${path}.content: figureにcontentは指定できません`);
      }
      break;
    case 'blockMath':
      expectString(attrs?.latex, `${path}.attrs.latex`, issues);
      if (node.content !== undefined) {
        issues.push(`${path}.content: blockMathにcontentは指定できません`);
      }
      break;
    case 'chart': {
      if (
        attrs?.plot !== undefined &&
        attrs.plot !== null &&
        !chartPlotSchema.safeParse(attrs.plot).success
      )
        issues.push(`${path}.attrs.plot: グラフの系列・軸設定が不正です`);
      if (!['line', 'scatter', 'bar'].includes(String(attrs?.chartType)))
        issues.push(`${path}.attrs.chartType: line、scatter、barが必要です`);
      for (const key of ['xLabel', 'yLabel', 'series', 'alt'])
        expectString(attrs?.[key], `${path}.attrs.${key}`, issues);
      if (
        typeof attrs?.width !== 'number' ||
        !Number.isFinite(attrs.width) ||
        attrs.width < 10 ||
        attrs.width > 100
      )
        issues.push(`${path}.attrs.width: 10から100の数値が必要です`);
      if (
        !Array.isArray(attrs?.data) ||
        attrs.data.length < 1 ||
        attrs.data.length > 200
      )
        issues.push(`${path}.attrs.data: 1から200件のデータが必要です`);
      else
        attrs.data.forEach((entry, index) => {
          if (
            !isRecord(entry) ||
            typeof entry.label !== 'string' ||
            entry.label.length > 80 ||
            typeof entry.x !== 'number' ||
            !Number.isFinite(entry.x) ||
            typeof entry.y !== 'number' ||
            !Number.isFinite(entry.y)
          )
            issues.push(
              `${path}.attrs.data.${index}: label、有限のx、yが必要です`,
            );
        });
      if (attrs?.caption !== undefined && attrs.caption !== null)
        expectString(attrs.caption, `${path}.attrs.caption`, issues);
      if (node.content !== undefined)
        issues.push(`${path}.content: chartにcontentは指定できません`);
      break;
    }
    case 'pageBreak':
    case 'slideBreak':
      if (parent !== 'root')
        issues.push(
          `${path}: 改ページ・スライド区切りは文書直下に指定してください`,
        );
      if (node.content !== undefined)
        issues.push(`${path}: 区切りにcontentは指定できません`);
      break;
    case 'horizontalRule':
      if (node.content !== undefined) {
        issues.push(`${path}.content: horizontalRuleにcontentは指定できません`);
      }
      break;
    case 'table':
      if (
        attrs?.sourceReferenceId != null &&
        (typeof attrs.sourceReferenceId !== 'string' ||
          attrs.sourceReferenceId.length > 128)
      )
        issues.push(
          `${path}.attrs.sourceReferenceId: 128文字以内の文献IDが必要です`,
        );
      if (
        attrs?.width != null &&
        (typeof attrs.width !== 'number' ||
          !Number.isFinite(attrs.width) ||
          attrs.width < 10 ||
          attrs.width > 100)
      )
        issues.push(`${path}.attrs.width: 10から100の数値が必要です`);
      if (attrs?.colWidths != null && !isTableColWidths(attrs.colWidths))
        issues.push(
          `${path}.attrs.colWidths: 1から100個の正の数値配列が必要です`,
        );
      if (attrs?.colAlign != null && !isTableColAlign(attrs.colAlign))
        issues.push(
          `${path}.attrs.colAlign: left、center、right、decimalの配列が必要です`,
        );
      if (
        attrs?.headerAlign != null &&
        !isTableHeaderAlignment(attrs.headerAlign)
      )
        issues.push(
          `${path}.attrs.headerAlign: left、center、rightのいずれかが必要です`,
        );
      if (attrs?.nowrapCols != null && !isTableNowrapCols(attrs.nowrapCols))
        issues.push(`${path}.attrs.nowrapCols: 1から100の列番号配列が必要です`);
      requireNonEmptyContent(node.content, `${path}.content`, issues);
      validateChildNodes(
        node.content,
        `${path}.content`,
        'table',
        issues,
        nodeIds,
      );
      validateTableGrid(node, path, issues);
      break;
    case 'tableRow':
      if (node.content !== undefined && !Array.isArray(node.content)) {
        issues.push(`${path}.content: 配列が必要です`);
        break;
      }
      validateChildNodes(
        node.content ?? [],
        `${path}.content`,
        'tableRow',
        issues,
        nodeIds,
      );
      break;
    case 'tableHeader':
    case 'tableCell':
      validateTableCellFormatting(attrs, path, issues);
      if (
        attrs?.nowrap !== undefined &&
        attrs?.nowrap !== null &&
        typeof attrs.nowrap !== 'boolean'
      ) {
        issues.push(`${path}.attrs.nowrap: booleanまたはnullが必要です`);
      }
      if (
        attrs?.align !== null &&
        (node.type === 'tableHeader'
          ? !isTableHeaderAlignment(attrs?.align)
          : !isTableColumnAlignment(attrs?.align))
      ) {
        issues.push(
          node.type === 'tableHeader'
            ? `${path}.attrs.align: null、left、center、rightが必要です`
            : `${path}.attrs.align: null、left、center、right、decimalが必要です`,
        );
      }
      requireNonEmptyContent(node.content, `${path}.content`, issues);
      validateChildNodes(
        node.content,
        `${path}.content`,
        'tableCell',
        issues,
        nodeIds,
      );
      break;
    default:
      issues.push(`${path}.type: 対応していないblock nodeです`);
  }
}

export class DocumentValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super('文書データの形式が正しくありません');
    this.name = 'DocumentValidationError';
    this.issues = issues;
  }
}

export function validateDocumentData(value: unknown): DocumentData {
  const result = documentEnvelopeSchema.safeParse(value);
  if (!result.success) {
    throw new DocumentValidationError(
      result.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join('.') : 'document';
        return `${path}: ${issue.message}`;
      }),
    );
  }

  const issues: string[] = [];
  const metadata = result.data.metadata;
  if (
    metadata.slide_presets !== undefined &&
    !slidePresetsSchema.safeParse(metadata.slide_presets).success
  )
    issues.push(
      'metadata.slide_presets: スタイルプリセットの形式を確認してください',
    );
  if (
    metadata.preserved_content !== undefined &&
    !preservedContentSchema.safeParse(metadata.preserved_content).success
  )
    issues.push(
      'metadata.preserved_content: 保持した原データの形式・サイズを確認してください',
    );
  if (
    metadata.reader_supplements !== undefined &&
    !readerSupplementsSchema.safeParse(metadata.reader_supplements).success
  ) {
    issues.push(
      'metadata.reader_supplements: 読者向け補足の形式・長さ・リンクを確認してください',
    );
  }
  if (
    metadata.figure_references !== undefined &&
    !figureReferencesSchema.safeParse(metadata.figure_references).success
  ) {
    issues.push(
      'metadata.figure_references: 文献情報または文献IDを確認してください',
    );
  }
  issues.push(
    ...slideDesignIssues(metadata.slide_design).map(
      (issue) => `metadata.${issue}`,
    ),
    ...pageSettingsIssues(metadata.page_settings).map(
      (issue) => `metadata.${issue}`,
    ),
    ...reportSettingsIssues(metadata.report_settings).map(
      (issue) => `metadata.${issue}`,
    ),
    ...reportStyleIssues(metadata.report_style).map(
      (issue) => `metadata.${issue}`,
    ),
  );
  if ('type' in metadata) {
    issues.push('metadata.type: typeは文書ルートの予約キーです');
  }
  for (const [key, entry] of Object.entries(metadata)) {
    if (stringMetadataKeys.has(key) && typeof entry !== 'string') {
      issues.push(`metadata.${key}: 文字列が必要です`);
    } else if (booleanMetadataKeys.has(key) && typeof entry !== 'boolean') {
      issues.push(`metadata.${key}: booleanが必要です`);
    }
    assertJsonValue(entry, `metadata.${key}`, issues, new Set());
  }

  if (metadata.block_library !== undefined) {
    const library = blockLibrarySchema.safeParse(metadata.block_library);
    if (!library.success)
      issues.push(
        'metadata.block_library: 部品ライブラリーの形式を確認してください',
      );
    else
      library.data.items.forEach((item, index) => {
        const ids = new Set<string>();
        item.nodes.forEach((node, child) => {
          validateBlockNode(
            node,
            `metadata.block_library.items.${index}.nodes.${child}`,
            'root',
            issues,
            ids,
          );
          validateSlidePlacementScope(
            node,
            `metadata.block_library.items.${index}.nodes.${child}`,
            result.data.type,
            issues,
          );
        });
      });
  }
  const nodeIds = new Set<string>();
  if (result.data.children.length === 0) {
    issues.push('children: 1つ以上のblock nodeが必要です');
  }
  result.data.children.forEach((node, index) => {
    validateBlockNode(node, `children.${index}`, 'root', issues, nodeIds);
    validateSlidePlacementScope(
      node,
      `children.${index}`,
      result.data.type,
      issues,
    );
  });

  if (issues.length > 0) {
    throw new DocumentValidationError(issues);
  }
  return value as DocumentData;
}

/** Accept legacy JSON without mutating the caller's data. Unknown versions are rejected. */
export function migrateDocumentData(value: unknown): DocumentData {
  const document = validateDocumentData(value);
  return {
    ...document,
    schemaVersion: 2,
    metadata: syncReaderSupplementPositions(document),
  };
}
