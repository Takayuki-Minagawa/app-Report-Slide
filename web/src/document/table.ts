export const tableBorderSides = ['top', 'right', 'bottom', 'left'] as const;

export const maximumTableColumnWidth = 4_000;

export type TableBorderSide = (typeof tableBorderSides)[number];

export const tableBorderStyles = [
  'solid',
  'dashed',
  'dotted',
  'double',
] as const;

export type TableBorderStyle = (typeof tableBorderStyles)[number];

export const tableBorderWidths = [1, 2, 3] as const;

export type TableBorderWidth = (typeof tableBorderWidths)[number];

export interface TableBorder {
  color: string;
  style: TableBorderStyle;
  width: TableBorderWidth;
}

/** `null` explicitly removes a side; an omitted side uses the table default. */
export type TableCellBorders = Partial<
  Record<TableBorderSide, TableBorder | null>
>;

export const defaultTableBorder: TableBorder = {
  color: '#334155',
  style: 'solid',
  width: 1,
};

const colorPattern = /^#[0-9a-fA-F]{6}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTableBorder(value: unknown): value is TableBorder {
  return (
    isRecord(value) &&
    typeof value.color === 'string' &&
    colorPattern.test(value.color) &&
    typeof value.style === 'string' &&
    (tableBorderStyles as readonly string[]).includes(value.style) &&
    typeof value.width === 'number' &&
    (tableBorderWidths as readonly number[]).includes(value.width)
  );
}

export function isTableCellBorders(value: unknown): value is TableCellBorders {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(
    ([side, border]) =>
      (tableBorderSides as readonly string[]).includes(side) &&
      (border === null || isTableBorder(border)),
  );
}

/** Converts untrusted DOM attributes into the strict internal border shape. */
export function parseTableCellBorders(
  value: string | null,
): TableCellBorders | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isTableCellBorders(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function tableCellBordersToCss(
  borders: TableCellBorders | null | undefined,
): string {
  if (!borders || !isTableCellBorders(borders)) return '';
  return tableBorderSides
    .flatMap((side) => {
      const border = borders[side];
      if (border === undefined) return [];
      const value =
        border === null
          ? '0 none transparent'
          : `${border.width}px ${border.style} ${border.color}`;
      return [`border-${side}: ${value}`];
    })
    .join('; ');
}

export function tableCellBorderStyle(
  borders: TableCellBorders | null | undefined,
): Record<string, string> {
  if (!borders || !isTableCellBorders(borders)) return {};
  const property: Record<TableBorderSide, string> = {
    top: 'borderTop',
    right: 'borderRight',
    bottom: 'borderBottom',
    left: 'borderLeft',
  };
  return Object.fromEntries(
    tableBorderSides.flatMap((side) => {
      const border = borders[side];
      if (border === undefined) return [];
      return [
        [
          property[side],
          border === null
            ? '0 none transparent'
            : `${border.width}px ${border.style} ${border.color}`,
        ],
      ];
    }),
  );
}

export const tableColumnAlignments = [
  'left',
  'center',
  'right',
  'decimal',
] as const;
export type TableColumnAlignment = (typeof tableColumnAlignments)[number];

export const tableHeaderAlignments = ['left', 'center', 'right'] as const;
export type TableHeaderAlignment = (typeof tableHeaderAlignments)[number];

export function isTableColumnAlignment(
  value: unknown,
): value is TableColumnAlignment {
  return (
    typeof value === 'string' &&
    (tableColumnAlignments as readonly string[]).includes(value)
  );
}

export function isTableHeaderAlignment(
  value: unknown,
): value is TableHeaderAlignment {
  return (
    typeof value === 'string' &&
    (tableHeaderAlignments as readonly string[]).includes(value)
  );
}

export function isTableColWidths(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 100 &&
    value.every(
      (entry) =>
        typeof entry === 'number' &&
        Number.isFinite(entry) &&
        entry > 0 &&
        entry <= 10_000,
    )
  );
}

export function isTableColAlign(
  value: unknown,
): value is TableColumnAlignment[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 100 &&
    value.every((entry) => isTableColumnAlignment(entry))
  );
}

export function isTableNowrapCols(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 100 &&
    value.every(
      (entry) =>
        typeof entry === 'number' &&
        Number.isInteger(entry) &&
        entry >= 1 &&
        entry <= 100,
    )
  );
}

export interface TableRowLike {
  content?: Array<{
    type: 'tableHeader' | 'tableCell';
    attrs: {
      nodeId: string;
      colspan?: number;
      rowspan?: number;
    };
  }>;
}

/**
 * Splits leading header rows into `thead` and remaining rows into `tbody`.
 * Never cuts a header cell's `rowspan` across the `thead`/`tbody` boundary.
 */
export function splitTableHeaderRows<T extends TableRowLike>(
  rows: T[],
): { headerRows: T[]; bodyRows: T[] } {
  let count = 0;
  let maxRowSpanEnd = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const cells = rows[index].content ?? [];
    if (cells.length === 0) {
      if (index < maxRowSpanEnd) {
        count = index + 1;
        continue;
      }
      break;
    }
    if (cells.some((cell) => cell.type !== 'tableHeader')) break;
    for (const cell of cells) {
      maxRowSpanEnd = Math.max(
        maxRowSpanEnd,
        index + (cell.attrs.rowspan ?? 1),
      );
    }
    count = index + 1;
  }
  if (count === 0 || maxRowSpanEnd > count) {
    return { headerRows: [], bodyRows: rows };
  }
  return {
    headerRows: rows.slice(0, count),
    bodyRows: rows.slice(count),
  };
}

export interface TableCellPlacement {
  row: number;
  col: number;
  colspan: number;
  rowspan: number;
}

/** Computes exact 0-based grid column/row positions for every cell in a table. */
export function computeTableGridPositions(rows: TableRowLike[]): {
  positions: Map<string, TableCellPlacement>;
  columnCount: number;
} {
  const occupied: number[] = [];
  const positions = new Map<string, TableCellPlacement>();
  let columnCount = 0;
  rows.forEach((row, rowIndex) => {
    let col = 0;
    for (const cell of row.content ?? []) {
      while ((occupied[col] ?? 0) > rowIndex) col += 1;
      const colspan = cell.attrs.colspan ?? 1;
      const rowspan = cell.attrs.rowspan ?? 1;
      positions.set(cell.attrs.nodeId, {
        row: rowIndex,
        col,
        colspan,
        rowspan,
      });
      for (let offset = 0; offset < colspan; offset += 1) {
        occupied[col + offset] = rowIndex + rowspan;
      }
      col += colspan;
      columnCount = Math.max(columnCount, col);
    }
  });
  return { positions, columnCount };
}

const decimalNumberPattern =
  /^\s*([+\-\u2212\u00b1]?(?:\d{1,3}(?:,\d{3})+|\d+))(\.\d+)?\s*$/;

export interface ParsedDecimal {
  intPart: string;
  fracPart: string;
}

/**
 * Splits a plain numeric string into integer (with optional sign) and fractional
 * (with leading decimal point) parts for decimal-point column alignment.
 * Non-numeric placeholders such as `–`, `-`, `—`, or text return `null`.
 */
export function parseDecimalValue(text: string): ParsedDecimal | null {
  const match = decimalNumberPattern.exec(text);
  if (!match) return null;
  return {
    intPart: match[1],
    fracPart: match[2] ?? '',
  };
}
