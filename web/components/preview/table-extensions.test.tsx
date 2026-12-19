import { renderToStaticMarkup } from 'react-dom/server.browser';
import { describe, expect, it } from 'vitest';

import { splitRenderedPages } from '@/src/document/report-pages';
import { analyzeDocument } from '@/src/document/semantics';
import { parseMarkdown } from '@/src/markdown/parser';
import { DocumentPage } from './document-page';

function renderReport(markdown: string) {
  const document = parseMarkdown(markdown).document;
  const pages = splitRenderedPages(document);
  const analysis = analyzeDocument(document);
  const container = globalThis.document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    <>
      {pages.map((nodes, index) => (
        <DocumentPage
          key={index}
          document={document}
          nodes={nodes}
          analysis={analysis}
          locale="ja"
          index={index}
          count={pages.length}
        />
      ))}
    </>,
  );
  return container;
}

describe('extended table rendering and toc_caption', () => {
  it('renders <thead> for single-row and multi-row merged headers, relative colgroup widths, nowrap, and decimal alignment', () => {
    const dom = renderReport(
      [
        '---',
        'type: report',
        'report_settings:',
        '  list_tables: true',
        '  list_figures: true',
        '---',
        '',
        '![グラフ](chart.png)',
        '{#fig:long caption="非常に長い本文用の図キャプション説明文（詳細条件をすべて記載）" toc_caption="短縮図タイトル"}',
        '',
        '| 試験体 | 100kg 載荷 | < | 備考 |',
        '| --- | --- | --- | --- |',
        '| ^ | $\\delta$<br>（mm） | $K$<br>（kN/mm） | ^ |',
        '| NO1 | 1.20 | **148.3** | 基準試験体 |',
        '| NO2 | 12.5 | 90.5 | 補強あり |',
        '| NO3 | – | – | 欠測 |',
        '',
        '{#tab:load caption="載荷試験結果の詳細一覧（全条件）" toc_caption="載荷試験結果一覧" header_rows=2 merge=true cols="1, 1.5, 1.5, 3" width=90% align="center, decimal, decimal, left" nowrap="1"}',
      ].join('\n'),
    );

    const table = dom.querySelector('table')!;
    expect(table.classList.contains('preview-table-sized')).toBe(true);
    expect(table.style.width).toBe('90%');

    // Relative colgroup percentages sum cleanly
    const cols = [
      ...table.querySelectorAll<HTMLTableColElement>('colgroup col'),
    ];
    expect(cols).toHaveLength(4);
    expect(cols[0].style.width).toBe('14.29%');
    expect(cols[3].style.width).toBe('42.86%');

    // Multi-row header is rendered inside <thead>, data rows inside <tbody>
    const theadRows = table.querySelectorAll<HTMLTableRowElement>('thead tr');
    const tbodyRows = table.querySelectorAll<HTMLTableRowElement>('tbody tr');
    expect(theadRows).toHaveLength(2);
    expect(tbodyRows).toHaveLength(3);
    expect(theadRows[0].cells[0].rowSpan).toBe(2);
    expect(theadRows[0].cells[1].colSpan).toBe(2);

    // Column 1 has data-nowrap="true"
    expect(theadRows[0].cells[0].getAttribute('data-nowrap')).toBe('true');
    expect(tbodyRows[0].cells[0].getAttribute('data-nowrap')).toBe('true');
    expect(tbodyRows[0].cells[3].getAttribute('data-nowrap')).toBeNull();

    // Decimal alignment wraps numeric cells in .kumi-decimal with shared column widths
    const decimalCell1 = tbodyRows[0].cells[2]; // **148.3**
    const decimalCell2 = tbodyRows[1].cells[2]; // 90.5
    const missingCell = tbodyRows[2].cells[2]; // –
    expect(decimalCell1.getAttribute('data-align')).toBe('decimal');
    expect(decimalCell1.querySelector('.kumi-decimal-int')?.textContent).toBe(
      '148',
    );
    expect(
      decimalCell1.querySelector('.kumi-decimal-int strong')?.textContent,
    ).toBe('148');
    expect(decimalCell1.querySelector('.kumi-decimal-frac')?.textContent).toBe(
      '.3',
    );
    expect(
      (decimalCell1.querySelector('.kumi-decimal-int') as HTMLElement).style
        .minWidth,
    ).toBe('3ch');
    expect(
      (decimalCell2.querySelector('.kumi-decimal-int') as HTMLElement).style
        .minWidth,
    ).toBe('3ch');
    // Missing value marker is not split as decimal and stays centered
    expect(missingCell.getAttribute('data-align')).toBe('decimal');
    expect(missingCell.querySelector('.kumi-decimal')).toBeNull();
    expect(missingCell.textContent).toBe('–');

    // List of Figures & Tables use toc_caption while body captions keep full text
    const captionLists = [...dom.querySelectorAll('.document-caption-list li')];
    expect(captionLists.map((item) => item.textContent)).toEqual([
      '図 1 — 短縮図タイトル',
      '表 1 — 載荷試験結果一覧',
    ]);
    expect(dom.querySelector('figcaption')?.textContent).toContain(
      '非常に長い本文用の図キャプション説明文',
    );
    expect(dom.querySelector('table caption')?.textContent).toContain(
      '載荷試験結果の詳細一覧（全条件）',
    );
  });

  it('keeps headerless tables in <tbody> without creating an empty <thead>', () => {
    const document = parseMarkdown('| A |\n| --- |\n| 1 |').document;
    const table = document.children[0];
    if (table.type !== 'table') throw new Error('Expected table');
    table.content[0].content![0].type = 'tableCell';

    const container = globalThis.document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <DocumentPage
        document={document}
        nodes={document.children}
        analysis={analyzeDocument(document)}
        locale="ja"
        index={0}
        count={1}
      />,
    );
    expect(container.querySelector('thead')).toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
  });
});
