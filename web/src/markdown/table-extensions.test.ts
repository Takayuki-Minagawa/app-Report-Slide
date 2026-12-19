import { describe, expect, it } from 'vitest';

import { parseMarkdown } from './parser';
import { serializeDocument } from './serializer';
import { MarkdownImportError } from './diagnostics';

function withoutNodeIds<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, entry) =>
      key === 'nodeId' ? undefined : entry,
    ),
  ) as T;
}

describe('extended pipe table syntax and toc_caption', () => {
  it('round-trips cols, width, align (including decimal), header_align, nowrap, <br>, and toc_caption without kumi-table JSON', () => {
    const source = [
      '---',
      'type: report',
      '---',
      '',
      '| 試験番号 | 断面記号 | 変位 $\\delta$<br>（mm） | 剛性 $K$<br>（kN/mm） | 備考 |',
      '| --- | --- | --- | --- | --- |',
      '| NO1 | H200×100×3.2×4.5 | 1.20 | 148.3 | 基準試験体 |',
      '| NO2 | H200×100×3.2×4.5 | 2.15 | 90.5 | 端部補強あり |',
      '',
      '{#tab:spec caption="試験体の諸元と初期剛性に関する詳細結果一覧" toc_caption="試験体諸元と初期剛性" cols="1, 2.5, 1.5, 1.5, 3.5" width=95% align="center, center, decimal, decimal, left" header_align=center nowrap="1, 2"}',
    ].join('\n');

    const first = parseMarkdown(source).document;
    const table = first.children[0];
    expect(table.type).toBe('table');
    if (table.type !== 'table') throw new Error('Expected table');

    expect(table.attrs.colWidths).toEqual([1, 2.5, 1.5, 1.5, 3.5]);
    expect(table.attrs.width).toBe(95);
    expect(table.attrs.colAlign).toEqual([
      'center',
      'center',
      'decimal',
      'decimal',
      'left',
    ]);
    expect(table.attrs.headerAlign).toBe('center');
    expect(table.attrs.nowrapCols).toEqual([1, 2]);
    expect(table.attrs.tocCaption).toBe('試験体諸元と初期剛性');
    expect(
      table.content[0].content?.[2].content[0].content?.some(
        (node) => node.type === 'hardBreak',
      ),
    ).toBe(true);

    const serialized = serializeDocument(first);
    expect(serialized).not.toContain('::: kumi-table');
    expect(serialized).toContain('<br>');
    expect(serialized).toContain('cols="1, 2.5, 1.5, 1.5, 3.5"');
    expect(serialized).toContain(
      'align="center, center, decimal, decimal, left"',
    );
    expect(serialized).toContain('nowrap="1, 2"');
    expect(serialized).toContain('toc_caption="試験体諸元と初期剛性"');

    const second = parseMarkdown(serialized).document;
    expect(withoutNodeIds(second)).toEqual(withoutNodeIds(first));
    expect(serializeDocument(second)).toBe(serialized);
  });

  it('supports multi-row headers (header_rows) and rectangular cell merging (merge=true) with lossless pipe-table round-trip', () => {
    const source = [
      '---',
      'type: report',
      '---',
      '',
      '| 試験体 | 100kg 載荷 | < | 200kg 載荷 | < |',
      '| --- | --- | --- | --- | --- |',
      '| ^ | $\\delta$<br>（mm） | $K$<br>（kN/mm） | $\\delta$<br>（mm） | $K$<br>（kN/mm） |',
      '| NO1 | 1.20 | 83.3 | 2.40 | 83.3 |',
      '| ^ | 1.25 | 80.0 | 2.50 | 80.0 |',
      '',
      '{#tab:load caption="載荷試験結果" header_rows=2 merge=true cols="1, 1.2, 1.2, 1.2, 1.2" align="center, decimal, decimal, decimal, decimal" nowrap="1"}',
    ].join('\n');

    const first = parseMarkdown(source).document;
    const table = first.children[0];
    if (table.type !== 'table') throw new Error('Expected table');

    // Row 0: 3 cells (NO1 header rowspan=2, 100kg colspan=2, 200kg colspan=2)
    expect(table.content[0].content).toHaveLength(3);
    expect(table.content[0].content?.[0].type).toBe('tableHeader');
    expect(table.content[0].content?.[0].attrs.rowspan).toBe(2);
    expect(table.content[0].content?.[1].attrs.colspan).toBe(2);
    expect(table.content[0].content?.[2].attrs.colspan).toBe(2);

    // Row 1: 4 sub-header cells
    expect(table.content[1].content).toHaveLength(4);
    expect(
      table.content[1].content?.every((cell) => cell.type === 'tableHeader'),
    ).toBe(true);

    // Row 2: NO1 data cell rowspan=2
    expect(table.content[2].content?.[0].type).toBe('tableCell');
    expect(table.content[2].content?.[0].attrs.rowspan).toBe(2);
    expect(table.content[3].content).toHaveLength(4);

    const serialized = serializeDocument(first);
    expect(serialized).not.toContain('::: kumi-table');
    expect(serialized).toContain('header_rows=2');
    expect(serialized).toContain('merge=true');

    const second = parseMarkdown(serialized).document;
    expect(withoutNodeIds(second)).toEqual(withoutNodeIds(first));
    expect(serializeDocument(second)).toBe(serialized);
  });

  it('supports combined 2x2 rectangular merges and percentage cols syntax', () => {
    const source = [
      '---',
      'type: report',
      '---',
      '',
      '| A | < | C |',
      '| --- | --- | --- |',
      '| ^ | ^ | D |',
      '| 1 | 2 | 3 |',
      '',
      '{header_rows=2 merge=true cols="25%, 25%, 50%"}',
    ].join('\n');

    const first = parseMarkdown(source).document;
    const table = first.children[0];
    if (table.type !== 'table') throw new Error('Expected table');
    expect(table.content[0].content?.[0].attrs).toMatchObject({
      colspan: 2,
      rowspan: 2,
    });
    expect(table.attrs.colWidths).toEqual([25, 25, 50]);

    const serialized = serializeDocument(first);
    const second = parseMarkdown(serialized).document;
    expect(withoutNodeIds(second)).toEqual(withoutNodeIds(first));
  });

  it('keeps literal <br> text distinct from actual hard breaks', () => {
    const source = '| Col |\n| --- |\n| &lt;br&gt; |';
    const first = parseMarkdown(source).document;
    const table = first.children[0];
    if (table.type !== 'table') throw new Error('Expected table');
    expect(table.content[1].content?.[0].content[0].content).toEqual([
      { type: 'text', text: '<br>' },
    ]);
    const serialized = serializeDocument(first);
    const second = parseMarkdown(serialized).document;
    expect(withoutNodeIds(second)).toEqual(withoutNodeIds(first));
  });

  it('round-trips toc_caption on figures', () => {
    const source =
      '![載荷試験の全体写真](photo.png)\n{#fig:setup caption="載荷試験装置および変位計配置の全体写真（試験体NO1〜NO5共通）" toc_caption="載荷試験装置と変位計配置" width=85%}';
    const first = parseMarkdown(source).document;
    const figure = first.children[0];
    if (figure.type !== 'figure') throw new Error('Expected figure');
    expect(figure.attrs.tocCaption).toBe('載荷試験装置と変位計配置');

    const serialized = serializeDocument(first);
    expect(serialized).toContain('toc_caption="載荷試験装置と変位計配置"');
    const second = parseMarkdown(serialized).document;
    expect(withoutNodeIds(second)).toEqual(withoutNodeIds(first));
  });

  it.each([
    '| A | B |\n| --- | --- |\n| < | 1 |\n\n{merge=true}',
    '| ^ | B |\n| --- | --- |\n| 1 | 2 |\n\n{merge=true}',
    '| A | B |\n| --- | --- |\n| ^ | 2 |\n\n{merge=true}',
    '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n{header_rows=5}',
    '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n{cols="0, 2"}',
    '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n{nowrap="0"}',
    '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n{align="justify, left"}',
    '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n{header_align=decimal}',
  ])('rejects invalid table extension attributes: %s', (invalid) => {
    expect(() => parseMarkdown(invalid)).toThrow(MarkdownImportError);
  });
});
