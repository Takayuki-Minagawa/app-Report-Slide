import { blockLayoutSchema } from '@/src/document/block-layout';
import type { DocumentNode } from '@/src/document/model';
import { labelPattern, semanticTypes } from '@/src/document/semantics';
import {
  parseSlideImagePlacement,
  serializeSlideImagePlacement,
} from '@/src/document/slide-layout';
import {
  isTableColAlign,
  isTableColWidths,
  isTableColumnAlignment,
  isTableHeaderAlignment,
  isTableNowrapCols,
} from '@/src/document/table';
import { isTextRuler } from '@/src/document/text-ruler';
import { isFirstLineIndent } from '@/src/document/paragraph-format';
import { readFigureEdit } from '@/src/document/figure-edit';

export interface TableExtensionOptions {
  headerRows?: number;
  merge?: boolean;
}

export interface ParsedBlockAttributes {
  attrs: Record<string, unknown>;
  tableOptions?: TableExtensionOptions;
}

/** A strict single-line attribute grammar. Quoted values follow JSON string escaping. */
export function parseBlockAttributesWithOptions(
  source: string,
  node: DocumentNode | undefined,
): ParsedBlockAttributes {
  if (!node)
    throw new Error('属性行は段落・見出し・図・表・式の直後に指定してください');
  if (!source.endsWith('}')) throw new Error('属性行の末尾に } が必要です');
  let rest = source.slice(1, -1).trim();
  const attrs: Record<string, unknown> = {};
  const tableOptions: TableExtensionOptions = {};
  const parsedKeys = new Set<string>();
  while (rest) {
    const match =
      /^(?:#([A-Za-z][A-Za-z0-9:._-]*)|([a-z_]+)=("(?:[^"\\]|\\.)*"|[^\s]+))(?:\s+|$)/.exec(
        rest,
      );
    if (!match) throw new Error(`属性の記法を確認してください: ${rest}`);
    const key = match[1] ? 'label' : match[2];
    if (
      ![
        'label',
        'caption',
        'toc_caption',
        'numbered',
        'toc',
        'appendix',
        'width',
        'align',
        'cols',
        'header_align',
        'nowrap',
        'header_rows',
        'merge',
        'slide_layout',
        'text_ruler',
        'first_line_indent',
        'figure_edit',
        'source_reference',
        'block_layout',
      ].includes(key) ||
      parsedKeys.has(key)
    )
      throw new Error(`未知または重複した属性です: ${key}`);
    parsedKeys.add(key);
    let value: unknown = match[1] ?? match[3];
    if (typeof value === 'string' && value.startsWith('"'))
      value = JSON.parse(value);
    if (
      key === 'label' &&
      (typeof value !== 'string' || !labelPattern.test(value))
    )
      throw new Error(
        'ラベルは英字から始まる128文字以内の英数字・:._-で指定してください',
      );
    if (key === 'block_layout') {
      const parsed = blockLayoutSchema.safeParse(
        typeof value === 'string' ? JSON.parse(value) : null,
      );
      if (!parsed.success)
        throw new Error('block_layoutの形式を確認してください');
      attrs.blockLayout = parsed.data;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (node.type !== 'paragraph' && !semanticTypes.has(node.type))
      throw new Error('このブロックではblock_layoutだけを指定できます');
    if (
      node.type === 'paragraph' &&
      key !== 'text_ruler' &&
      key !== 'first_line_indent'
    ) {
      throw new Error('段落にはtext_ruler・first_line_indentを指定できます');
    }
    if (key === 'first_line_indent') {
      if (node.type !== 'paragraph')
        throw new Error('first_line_indentは段落だけに指定できます');
      const indent =
        value === 'inherit'
          ? { mode: 'inherit' }
          : typeof value === 'string' &&
              /^(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)
            ? { mode: 'em', value: Number(value) }
            : null;
      if (!isFirstLineIndent(indent))
        throw new Error(
          'first_line_indentはinheritまたは0〜8の字数を指定してください',
        );
      attrs.firstLineIndent = indent;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'caption' && node.type === 'heading')
      throw new Error('見出しにはcaptionを指定できません');
    if (key === 'toc_caption') {
      if (node.type !== 'figure' && node.type !== 'table')
        throw new Error('toc_captionは図・表だけに指定できます');
      if (typeof value !== 'string')
        throw new Error('toc_captionは文字列で指定してください');
      attrs.tocCaption = value;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'toc' || key === 'appendix') {
      if (node.type !== 'heading')
        throw new Error(`${key}は見出しだけに指定できます`);
      if (value !== 'true' && value !== 'false')
        throw new Error(`${key}にはtrueまたはfalseを指定してください`);
      attrs[key] = value === 'true';
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'text_ruler') {
      if (node.type !== 'paragraph' && node.type !== 'heading')
        throw new Error('text_rulerは段落・見出しだけに指定できます');
      if (
        typeof value !== 'string' ||
        !/^(?:0|[1-9]\d*)(?:\.\d+)?,(?:0|[1-9]\d*)(?:\.\d+)?,(?:0|[1-9]\d*)(?:\.\d+)?$/.test(
          value,
        )
      ) {
        throw new Error(
          'text_rulerはleft,right,firstLineの数値を指定してください',
        );
      }
      const [left, right, firstLine] = value.split(',').map(Number);
      const ruler = { left, right, firstLine };
      if (!isTextRuler(ruler))
        throw new Error('text_rulerの位置を本文幅の範囲内に指定してください');
      attrs.textRuler = ruler;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'slide_layout') {
      if (node.type !== 'figure')
        throw new Error('slide_layoutは図だけに指定できます');
      const placement = parseSlideImagePlacement(value);
      if (!placement)
        throw new Error(
          'slide_layoutはスライド内に収まるx,y,width,heightを指定してください',
        );
      attrs.slidePlacement = placement;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'source_reference') {
      if (
        node.type !== 'table' ||
        typeof value !== 'string' ||
        value.length > 128
      )
        throw new Error(
          'source_referenceは表の文献ID（128文字以内）を指定してください',
        );
      attrs.sourceReferenceId = value;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'cols') {
      if (node.type !== 'table' || typeof value !== 'string')
        throw new Error('colsは表だけに指定できます');
      const items = value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      if (
        items.length === 0 ||
        items.some((item) => !/^(?:0|[1-9]\d*)(?:\.\d+)?%?$/.test(item))
      )
        throw new Error(
          'colsは正の数値または%をカンマ区切りで指定してください',
        );
      const numbers = items.map((item) => Number(item.replace(/%$/, '')));
      if (!isTableColWidths(numbers))
        throw new Error('colsは正の数値（1〜100列）で指定してください');
      attrs.colWidths = numbers;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'header_align') {
      if (node.type !== 'table' || !isTableHeaderAlignment(value))
        throw new Error(
          'header_alignは表にleft・center・rightで指定してください',
        );
      attrs.headerAlign = value;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'nowrap') {
      if (node.type !== 'table' || typeof value !== 'string')
        throw new Error('nowrapは表だけに指定できます');
      const items = value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      if (items.length === 0 || items.some((item) => !/^[1-9]\d*$/.test(item)))
        throw new Error(
          'nowrapは1始まりの列番号をカンマ区切りで指定してください',
        );
      const cols = [...new Set(items.map(Number))].sort((a, b) => a - b);
      if (!isTableNowrapCols(cols))
        throw new Error('nowrapは1〜100の列番号で指定してください');
      attrs.nowrapCols = cols;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'header_rows') {
      if (
        node.type !== 'table' ||
        typeof value !== 'string' ||
        !/^[1-9]\d*$/.test(value)
      )
        throw new Error('header_rowsは表に1以上の整数で指定してください');
      const count = Number(value);
      if (count < 1 || count > 20)
        throw new Error('header_rowsは1〜20の整数で指定してください');
      tableOptions.headerRows = count;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'merge') {
      if (node.type !== 'table' || (value !== 'true' && value !== 'false'))
        throw new Error('mergeは表にtrueまたはfalseで指定してください');
      tableOptions.merge = value === 'true';
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'figure_edit') {
      if (node.type !== 'figure' || typeof value !== 'string')
        throw new Error('figure_editは図だけに指定できます');
      const edit = readFigureEdit(JSON.parse(value));
      if (!edit)
        throw new Error(
          'figure_editの切り抜き・注釈・出典情報を確認してください',
        );
      attrs.figureEdit = edit;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (key === 'numbered') {
      if (value !== 'true' && value !== 'false')
        throw new Error('numberedにはtrueまたはfalseを指定してください');
      value = value === 'true';
    }
    if (key === 'width') {
      if (node.type !== 'figure' && node.type !== 'table')
        throw new Error('widthは図・表だけに指定できます');
      if (typeof value !== 'string' || !/^\d+(?:\.\d+)?%?$/.test(value))
        throw new Error('widthは10〜100%で指定してください');
      value = Number(value.replace(/%$/, ''));
      if ((value as number) < 10 || (value as number) > 100)
        throw new Error('widthは10〜100%で指定してください');
    }
    if (key === 'align') {
      if (node.type === 'table') {
        if (typeof value !== 'string')
          throw new Error(
            '表のalignはleft・center・right・decimalをカンマ区切りで指定してください',
          );
        const items = value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        if (
          items.length === 0 ||
          !items.every((item) => isTableColumnAlignment(item)) ||
          !isTableColAlign(items)
        )
          throw new Error(
            '表のalignはleft・center・right・decimalをカンマ区切りで指定してください',
          );
        attrs.colAlign = items;
        rest = rest.slice(match[0].length);
        continue;
      }
      if (node.type !== 'figure')
        throw new Error('alignは図・表だけに指定できます');
      if (!['left', 'center', 'right'].includes(String(value)))
        throw new Error('alignはleft・center・rightで指定してください');
    }
    attrs[key] = value;
    rest = rest.slice(match[0].length);
  }
  return {
    attrs,
    ...(tableOptions.headerRows !== undefined ||
    tableOptions.merge !== undefined
      ? { tableOptions }
      : {}),
  };
}

export function parseBlockAttributes(
  source: string,
  node: DocumentNode | undefined,
): Record<string, unknown> {
  return parseBlockAttributesWithOptions(source, node).attrs;
}

export function serializeBlockAttributes(
  node: DocumentNode,
  tableOptions?: TableExtensionOptions,
): string {
  const attrs: string[] = [];
  if (node.attrs.blockLayout)
    attrs.push(
      `block_layout=${JSON.stringify(JSON.stringify(node.attrs.blockLayout))}`,
    );
  if (semanticTypes.has(node.type) && node.attrs.label)
    attrs.push(`#${node.attrs.label}`);
  if (
    (node.type === 'paragraph' || node.type === 'heading') &&
    isTextRuler(node.attrs.textRuler)
  ) {
    const { left, right, firstLine } = node.attrs.textRuler;
    attrs.push(`text_ruler=${left},${right},${firstLine}`);
  }
  if (
    node.type === 'paragraph' &&
    isFirstLineIndent(node.attrs.firstLineIndent)
  ) {
    const indent = node.attrs.firstLineIndent;
    attrs.push(
      `first_line_indent=${indent.mode === 'inherit' ? 'inherit' : indent.value}`,
    );
  }
  if (node.type === 'table') {
    if (node.attrs.sourceReferenceId)
      attrs.push(
        `source_reference=${JSON.stringify(node.attrs.sourceReferenceId)}`,
      );
    if (typeof node.attrs.width === 'number' && node.attrs.width !== 100)
      attrs.push(`width=${node.attrs.width}%`);
    if (isTableColWidths(node.attrs.colWidths))
      attrs.push(`cols=${JSON.stringify(node.attrs.colWidths.join(', '))}`);
    if (isTableColAlign(node.attrs.colAlign))
      attrs.push(`align=${JSON.stringify(node.attrs.colAlign.join(', '))}`);
    if (isTableHeaderAlignment(node.attrs.headerAlign))
      attrs.push(`header_align=${node.attrs.headerAlign}`);
    if (isTableNowrapCols(node.attrs.nowrapCols))
      attrs.push(`nowrap=${JSON.stringify(node.attrs.nowrapCols.join(', '))}`);
    if (tableOptions?.headerRows && tableOptions.headerRows > 1)
      attrs.push(`header_rows=${tableOptions.headerRows}`);
    if (tableOptions?.merge) attrs.push('merge=true');
  }
  if (node.type === 'figure') {
    if (node.attrs.figureEdit)
      attrs.push(
        `figure_edit=${JSON.stringify(JSON.stringify(node.attrs.figureEdit))}`,
      );
    if (node.attrs.width !== 100) attrs.push(`width=${node.attrs.width}%`);
    if (node.attrs.align !== 'center') attrs.push(`align=${node.attrs.align}`);
    if (node.attrs.slidePlacement)
      attrs.push(
        `slide_layout=${JSON.stringify(serializeSlideImagePlacement(node.attrs.slidePlacement))}`,
      );
  }
  if (semanticTypes.has(node.type) && node.attrs.caption != null)
    attrs.push(`caption=${JSON.stringify(node.attrs.caption)}`);
  if (
    (node.type === 'figure' || node.type === 'table') &&
    node.attrs.tocCaption != null
  )
    attrs.push(`toc_caption=${JSON.stringify(node.attrs.tocCaption)}`);
  if (semanticTypes.has(node.type) && node.attrs.numbered != null)
    attrs.push(`numbered=${node.attrs.numbered}`);
  if (node.type === 'heading') {
    if (node.attrs.toc != null) attrs.push(`toc=${node.attrs.toc}`);
    if (node.attrs.appendix != null)
      attrs.push(`appendix=${node.attrs.appendix}`);
  }
  return attrs.length
    ? `${node.type === 'table' ? '\n\n' : '\n'}{${attrs.join(' ')}}`
    : '';
}
