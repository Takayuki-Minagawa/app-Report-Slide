import layoutQualitySource from './layout-quality-runtime.js?raw';
import rawLayoutInspectionSource from './layout-inspection-runtime.js?raw';

export type LayoutStatus = 'pass' | 'overflow' | 'unmeasured';

export interface LayoutIssue {
  code:
    | 'page-height'
    | 'page-width'
    | 'clipped-x'
    | 'clipped-y'
    | 'paragraph-indent'
    | 'unmeasured';
  element: string;
  nodeId?: string;
  measuredPx?: number;
  limitPx?: number;
  reason?: string;
}

export type LayoutWarningCode =
  | 'table-unexpected-wrap'
  | 'table-header-cramped'
  | 'table-header-alignment'
  | 'table-column-imbalance'
  | 'table-overflow-or-float'
  | 'adjacent-block-tight-gap'
  | 'orphan-heading-or-intro'
  | 'excessive-page-blank'
  | 'toc-entry-overlap';

export interface LayoutWarning {
  code: LayoutWarningCode;
  severity: 'warn';
  element: string;
  nodeId?: string;
  measuredPx?: number;
  limitPx?: number;
  reason: string;
  hint?: string;
}

export interface PageLayoutInspection {
  page: number;
  type: 'report' | 'slide';
  status: LayoutStatus;
  widthPx: number;
  heightPx: number;
  limitWidthPx: number | null;
  limitHeightPx: number | null;
  issues: LayoutIssue[];
  warnings?: LayoutWarning[];
}

export interface LayoutInspection {
  schemaVersion: 1;
  status: LayoutStatus;
  tolerancePx: number;
  warningCount?: number;
  pages: PageLayoutInspection[];
}

declare global {
  interface Window {
    /** Inspect rendered pages after fonts and images have loaded. Hidden/scaled pages are unmeasured. */
    kumiInspectDocumentLayout: () => LayoutInspection;
  }
}

/** Shared typography quality inspector for both paginated and non-paginated exports. */
export { layoutQualitySource };

/** Embedded unchanged in both native HTML exporters, including their CSP hash. */
export const layoutInspectionSource =
  layoutQualitySource + '\n' + rawLayoutInspectionSource;
