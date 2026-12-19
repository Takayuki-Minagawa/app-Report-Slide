// Shared by the standalone Report warning and the local batch export inspector.
// This is a self-contained browser script, embedded under the HTML export CSP.
(() => {
  const tolerancePx = 2;
  const clips = (value) => /^(?:auto|scroll|hidden|clip)$/.test(value);
  const rounded = (value) => Math.round(value * 1000) / 1000;
  const describe = (element) => {
    const nodeId = element.closest('[data-node-id]')?.dataset.nodeId;
    return {
      element: element.tagName.toLowerCase(),
      ...(nodeId ? { nodeId } : {}),
    };
  };

  window.kumiInspectDocumentLayout = () => {
    const pageElements = [
      ...document.querySelectorAll('.report-sheet, .slide-preview[data-page]'),
    ];
    const qualityEntries = [];
    const pages = pageElements.map((page, index) => {
      const report = page.classList.contains('report-sheet');
      const article = report ? page.querySelector('.report-layout') : page;
      const box = page.getBoundingClientRect();
      const style = getComputedStyle(page);
      const heightLimit = Number.parseFloat(
        report ? style.minHeight : style.height,
      );
      const issues = [];
      const result = {
        page: index + 1,
        type: report ? 'report' : 'slide',
        status: 'pass',
        widthPx: rounded(box.width),
        heightPx: rounded(box.height),
        limitWidthPx: box.width > 0 ? rounded(box.width) : null,
        limitHeightPx:
          Number.isFinite(heightLimit) && heightLimit > 0
            ? rounded(heightLimit)
            : null,
        issues,
        warnings: [],
      };
      const kind = report ? article?.dataset.reportPageKind || 'body' : 'slide';
      const contentBox = (() => {
        if (!report || !article) return box;
        const renderer = article.querySelector('.document-renderer');
        if (renderer) {
          const rBox = renderer.getBoundingClientRect();
          if (rBox.width > 0 && rBox.height > 0) return rBox;
        }
        const aStyle = getComputedStyle(article);
        const pt = Number.parseFloat(aStyle.paddingTop) || 0;
        const pr = Number.parseFloat(aStyle.paddingRight) || 0;
        const pb = Number.parseFloat(aStyle.paddingBottom) || 0;
        const pl = Number.parseFloat(aStyle.paddingLeft) || 0;
        return {
          left: box.left + pl,
          right: box.right - pr,
          top: box.top + pt,
          bottom:
            box.top +
            (Number.isFinite(heightLimit) ? heightLimit : box.height) -
            pb,
          width: Math.max(0, box.width - pl - pr),
          height: Math.max(
            0,
            (Number.isFinite(heightLimit) ? heightLimit : box.height) - pt - pb,
          ),
        };
      })();
      qualityEntries.push({
        pageElement: page,
        contentElement: article,
        kind,
        contentBounds: contentBox,
      });
      // Comparing transformed DOMRects with untransformed scroll/client sizes
      // is invalid. The batch runner shows all slides at their native size.
      if (
        !article ||
        box.width <= 0 ||
        box.height <= 0 ||
        page.offsetWidth <= 0 ||
        !result.limitHeightPx ||
        Math.abs(box.width - page.offsetWidth) > tolerancePx ||
        Math.abs(box.height - page.offsetHeight) > tolerancePx
      ) {
        result.status = 'unmeasured';
        issues.push({
          code: 'unmeasured',
          ...describe(page),
          reason:
            'Page is hidden, transformed, or has no measurable page size.',
        });
        return result;
      }
      const fonts = document.fonts;
      const failedFont =
        fonts &&
        typeof fonts[Symbol.iterator] === 'function' &&
        [...fonts].some((font) => font.status === 'error');
      if (fonts?.status === 'loading' || failedFont) {
        issues.push({
          code: 'unmeasured',
          ...describe(page),
          reason: failedFont
            ? 'A web font could not be loaded.'
            : 'Fonts have not finished loading.',
        });
      }
      for (const image of page.querySelectorAll('img')) {
        if (!image.complete || image.naturalWidth === 0) {
          issues.push({
            code: 'unmeasured',
            ...describe(image),
            reason: 'Image is not loaded or could not be decoded.',
          });
        }
      }
      if (box.height > heightLimit + tolerancePx) {
        issues.push({
          code: 'page-height',
          ...describe(page),
          measuredPx: rounded(box.height),
          limitPx: rounded(heightLimit),
        });
      }
      // Scroll extents include right/bottom overflow, but not content placed
      // outside the left/top edge. Also inspect HTML element bounds below.
      if (page.scrollWidth > page.clientWidth + tolerancePx) {
        issues.push({
          code: 'page-width',
          ...describe(page),
          measuredPx: page.scrollWidth,
          limitPx: page.clientWidth,
        });
      }
      for (const element of [page, ...page.querySelectorAll('*')]) {
        if (!(element instanceof HTMLElement)) continue;
        // KaTeX deliberately clips a parallel accessibility representation.
        // SVG drawing internals also have their own intentional clipping.
        if (element.closest('.katex-mathml')) continue;
        const bounds = element.getBoundingClientRect();
        if (bounds.width === 0 && bounds.height === 0) continue;
        const elementStyle = getComputedStyle(element);
        if (elementStyle.visibility === 'hidden') continue;
        if (report && element.tagName === 'P' && element.clientWidth > 0) {
          // clientWidth includes padding but excludes borders. A positive
          // first-line indent can consume all text width without expanding
          // the paragraph's own bounds or creating a clipped scroll region.
          const contentWidth = Math.max(
            0,
            element.clientWidth -
              (Number.parseFloat(elementStyle.paddingLeft) || 0) -
              (Number.parseFloat(elementStyle.paddingRight) || 0),
          );
          const indent = /^(-?(?:\d+(?:\.\d*)?|\.\d+))(px|%)$/.exec(
            elementStyle.textIndent.trim(),
          );
          if (indent) {
            const indentPx =
              Number(indent[1]) * (indent[2] === '%' ? contentWidth / 100 : 1);
            if (indentPx > contentWidth + tolerancePx) {
              issues.push({
                code: 'paragraph-indent',
                ...describe(element),
                measuredPx: rounded(indentPx),
                limitPx: rounded(contentWidth),
                reason:
                  'First-line indent exceeds the paragraph text width. Reduce the margins or font size.',
              });
            }
          }
        }
        const overflowX = elementStyle.overflowX || elementStyle.overflow;
        const overflowY = elementStyle.overflowY || elementStyle.overflow;
        if (
          element.clientWidth > 0 &&
          clips(overflowX) &&
          element.scrollWidth > element.clientWidth + tolerancePx
        ) {
          issues.push({
            code: 'clipped-x',
            ...describe(element),
            measuredPx: element.scrollWidth,
            limitPx: element.clientWidth,
          });
        }
        if (
          element.clientHeight > 0 &&
          clips(overflowY) &&
          element.scrollHeight > element.clientHeight + tolerancePx
        ) {
          issues.push({
            code: 'clipped-y',
            ...describe(element),
            measuredPx: element.scrollHeight,
            limitPx: element.clientHeight,
          });
        }
        if (
          bounds.left < box.left - tolerancePx ||
          bounds.right > box.right + tolerancePx
        ) {
          issues.push({
            code: 'page-width',
            ...describe(element),
            measuredPx: rounded(
              Math.max(box.right, bounds.right) -
                Math.min(box.left, bounds.left),
            ),
            limitPx: rounded(box.width),
          });
        }
        if (
          bounds.top < box.top - tolerancePx ||
          bounds.bottom > box.top + heightLimit + tolerancePx
        ) {
          issues.push({
            code: 'page-height',
            ...describe(element),
            measuredPx: rounded(
              Math.max(box.top + heightLimit, bounds.bottom) -
                Math.min(box.top, bounds.top),
            ),
            limitPx: rounded(heightLimit),
          });
        }
      }
      result.status = issues.some((issue) => issue.code === 'unmeasured')
        ? 'unmeasured'
        : issues.length
          ? 'overflow'
          : 'pass';
      return result;
    });
    if (typeof window.__kumiInspectReportQuality === 'function') {
      const measuredEntries = qualityEntries.map((entry, idx) =>
        pages[idx].status === 'unmeasured' ? null : entry,
      );
      const warningsByPage = window.__kumiInspectReportQuality(measuredEntries);
      pages.forEach((pageResult, idx) => {
        pageResult.warnings = warningsByPage[idx] || [];
      });
    }
    const warningCount = pages.reduce(
      (sum, pageResult) => sum + (pageResult.warnings?.length || 0),
      0,
    );
    return {
      schemaVersion: 1,
      status:
        !pages.length || pages.some((page) => page.status === 'unmeasured')
          ? 'unmeasured'
          : pages.some((page) => page.status === 'overflow')
            ? 'overflow'
            : 'pass',
      tolerancePx,
      warningCount,
      pages,
    };
  };
})();
