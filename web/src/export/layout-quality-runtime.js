// Shared browser-side typography and visual quality checks for Report layouts.
// Produces non-fatal advisory warnings alongside hard overflow issues.
(() => {
  const rounded = (value) => Math.round(value * 1000) / 1000;
  const nodeIdOf = (element) =>
    element.closest('[data-node-id]')?.dataset.nodeId;
  const describe = (element) => {
    const nodeId = nodeIdOf(element);
    return {
      element: element.tagName.toLowerCase(),
      ...(nodeId ? { nodeId } : {}),
    };
  };

  const isVisible = (element) => {
    if (!(element instanceof HTMLElement)) return false;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  /** Extract visible text excluding KaTeX hidden accessibility MathML. */
  const visibleText = (element) => {
    const parts = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest('.katex-mathml')) continue;
      parts.push(node.textContent || '');
    }
    return parts.join('').trim();
  };

  /** Collect visual inline boxes, treating each KaTeX formula as one box and ignoring .katex-mathml. */
  const collectInlineRects = (element) => {
    const rects = [];
    const seenKatex = new Set();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('.katex-mathml')) continue;
      const katex = parent.closest('.katex');
      if (katex) {
        if (seenKatex.has(katex)) continue;
        seenKatex.add(katex);
        const box = katex.getBoundingClientRect();
        if (box.width > 0.5 && box.height > 0.5) rects.push(box);
        continue;
      }
      if (!node.textContent || !node.textContent.trim()) continue;
      if (typeof document.createRange === 'function') {
        const range = document.createRange();
        range.selectNodeContents(node);
        if (typeof range.getClientRects === 'function') {
          for (const rect of range.getClientRects()) {
            if (rect.width > 0.5 && rect.height > 0.5) rects.push(rect);
          }
        }
      }
    }
    return rects;
  };

  const estimatedLineHeight = (element) => {
    const style = getComputedStyle(element);
    const fontSize = Number.parseFloat(style.fontSize) || 14;
    const parsedLineHeight = Number.parseFloat(style.lineHeight);
    return Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
      ? parsedLineHeight
      : fontSize * 1.4;
  };

  /** Group inline boxes into visual lines by vertical midpoint. */
  const groupVisualLines = (element) => {
    const rects = collectInlineRects(element);
    if (!rects.length) return [];
    const tolerance = Math.max(4, estimatedLineHeight(element) * 0.55);
    const lines = [];
    for (const rect of rects) {
      const midY = (rect.top + rect.bottom) / 2;
      const existing = lines.find(
        (line) => Math.abs(line.midY - midY) <= tolerance,
      );
      if (existing) {
        existing.left = Math.min(existing.left, rect.left);
        existing.right = Math.max(existing.right, rect.right);
      } else {
        lines.push({ midY, left: rect.left, right: rect.right });
      }
    }
    return lines;
  };

  /** Count distinct rendered text lines inside an element, falling back to box height. */
  const visualLineCount = (element) => {
    const text = visibleText(element);
    if (!text) return 0;
    try {
      const lines = groupVisualLines(element);
      if (lines.length > 0) return lines.length;
    } catch {
      /* fall through to height estimate */
    }
    const lineHeight = estimatedLineHeight(element);
    const height = element.getBoundingClientRect().height;
    if (!height || !lineHeight) return 1;
    return Math.max(1, Math.round(height / lineHeight));
  };

  /** Measure max rendered line width inside an element. */
  const maxRenderedTextWidth = (element) => {
    const text = visibleText(element);
    if (!text) return 0;
    try {
      const lines = groupVisualLines(element);
      if (lines.length > 0) {
        return Math.max(...lines.map((line) => line.right - line.left));
      }
    } catch {
      /* fall through */
    }
    return 0;
  };

  const isShortTechnicalToken = (text) => {
    if (!text || text.length > 22) return false;
    if (/^[（(][^）)]+[）)]$/.test(text)) return true;
    return /^[A-Za-z0-9_.\-\u2212+\u00b1\u00d7/~\u301c\u2013\u2014()（）%℃°]+$/u.test(
      text,
    );
  };

  const isHeading = (element) => /^H[1-6]$/.test(element.tagName);

  const isFigureOrTableBlock = (element) =>
    element.classList.contains('preview-table-wrap') ||
    element.classList.contains('preview-figure') ||
    Boolean(
      element.querySelector('.preview-table-wrap, .preview-figure, table'),
    );

  const introPattern =
    /(?:次表|次図|下表|下図|表\s*\d|図\s*\d|以下|示す|とおり)[。：:]?\s*$/;

  const visibleDirectChildren = (renderer) =>
    [...renderer.children].filter((child) => isVisible(child));

  window.__kumiInspectReportQuality = (entries) => {
    const warningsByPage = entries.map(() => []);

    for (let pageIndex = 0; pageIndex < entries.length; pageIndex += 1) {
      const entry = entries[pageIndex];
      const warnings = warningsByPage[pageIndex];
      if (!entry || entry.kind === 'slide') continue;
      const root = entry.contentElement || entry.pageElement;
      if (!root) continue;
      const contentBounds = entry.contentBounds || root.getBoundingClientRect();

      // 1–5. Table quality checks
      for (const table of root.querySelectorAll('.preview-table-wrap table')) {
        if (!isVisible(table)) continue;
        const tableRect = table.getBoundingClientRect();
        const tableId = nodeIdOf(table);

        // 5. Table overflow or off-center float
        if (contentBounds.width > 0) {
          if (tableRect.width > contentBounds.width + 2) {
            warnings.push({
              code: 'table-overflow-or-float',
              severity: 'warn',
              ...describe(table),
              measuredPx: rounded(tableRect.width),
              limitPx: rounded(contentBounds.width),
              reason: 'Table width exceeds the body text width.',
              hint: 'cols 属性で列幅比率を調整するか、width 属性を 100% 以下にしてください。',
            });
          } else if (tableRect.width < contentBounds.width * 0.85) {
            const leftGap = tableRect.left - contentBounds.left;
            const rightGap = contentBounds.right - tableRect.right;
            if (Math.abs(leftGap - rightGap) > 12) {
              warnings.push({
                code: 'table-overflow-or-float',
                severity: 'warn',
                ...describe(table),
                measuredPx: rounded(tableRect.width),
                limitPx: rounded(contentBounds.width),
                reason: 'Narrow table is not horizontally centered.',
                hint: '幅を絞った表は中央配置（margin-inline: auto）にしてください。',
              });
            }
          }
        }

        const columnWidths = new Map();
        const columnMaxText = new Map();
        const columnWrapped = new Set();

        for (const row of table.rows) {
          let colIndex = 0;
          for (const cell of row.cells) {
            if (!isVisible(cell)) {
              colIndex += cell.colSpan || 1;
              continue;
            }
            const cellRect = cell.getBoundingClientRect();
            const cellStyle = getComputedStyle(cell);
            const paragraphs = [...cell.querySelectorAll('p')];
            const targets = paragraphs.length ? paragraphs : [cell];
            let totalLines = 0;
            let cellAutoWrapped = false;

            for (const target of targets) {
              const brCount = target.querySelectorAll('br').length;
              const lines = visualLineCount(target);
              totalLines += lines;
              if (lines > brCount + 1) {
                cellAutoWrapped = true;
              }
              if (cell.colSpan === 1) {
                const textWidth = maxRenderedTextWidth(target);
                if (textWidth > 0) {
                  columnMaxText.set(
                    colIndex,
                    Math.max(columnMaxText.get(colIndex) || 0, textWidth),
                  );
                }
              }
            }

            if (cell.colSpan === 1) {
              columnWidths.set(
                colIndex,
                Math.max(columnWidths.get(colIndex) || 0, cellRect.width),
              );
              if (cellAutoWrapped) columnWrapped.add(colIndex);
            }

            // 1. Unexpected wrapping inside a nowrap cell or short technical token
            const trimmed = visibleText(cell);
            const totalBr = cell.querySelectorAll('br').length;
            if (cell.dataset.nowrap === 'true' && cellAutoWrapped) {
              warnings.push({
                code: 'table-unexpected-wrap',
                severity: 'warn',
                ...describe(cell),
                reason: `Nowrap cell wrapped onto multiple lines: "${trimmed.slice(0, 30)}"`,
                hint: '列幅（cols）を広げるか、表全体の文字サイズ・列数を見直してください。',
              });
            } else if (
              cell.tagName === 'TD' &&
              totalBr === 0 &&
              cellAutoWrapped &&
              isShortTechnicalToken(trimmed)
            ) {
              warnings.push({
                code: 'table-unexpected-wrap',
                severity: 'warn',
                ...describe(cell),
                reason: `Short code/number/unit wrapped mid-cell: "${trimmed}"`,
                hint: '列幅（cols）を広げるか nowrap 属性にこの列を追加してください。',
              });
            }

            // 2 & 3. Header cramped / header alignment
            if (cell.tagName === 'TH') {
              if (cellAutoWrapped || totalLines >= 3) {
                warnings.push({
                  code: 'table-header-cramped',
                  severity: 'warn',
                  ...describe(cell),
                  reason: `Table header wrapped or spanned ${totalLines} lines: "${trimmed.slice(0, 30)}"`,
                  hint: '見出しは <br> で2行以内（項目名と単位）に整理するか、列幅（cols）を調整してください。',
                });
              }
              const textAlign = cellStyle.textAlign;
              const verticalAlign = cellStyle.verticalAlign;
              if (
                !cell.dataset.explicitAlign &&
                textAlign &&
                textAlign !== 'center' &&
                textAlign !== '-webkit-center'
              ) {
                warnings.push({
                  code: 'table-header-alignment',
                  severity: 'warn',
                  ...describe(cell),
                  reason: `Table header is not horizontally centered (text-align: ${textAlign}).`,
                  hint: '見出し行は中央揃え（header_align=center）を推奨します。',
                });
              } else if (verticalAlign && verticalAlign !== 'middle') {
                warnings.push({
                  code: 'table-header-alignment',
                  severity: 'warn',
                  ...describe(cell),
                  reason: `Table header is not vertically centered (vertical-align: ${verticalAlign}).`,
                  hint: 'セルの縦位置は vertical-align: middle を推奨します。',
                });
              }
            }

            colIndex += cell.colSpan || 1;
          }
        }

        // 4. Column width imbalance
        if (columnWidths.size >= 2 && columnWrapped.size > 0) {
          let hasLooseColumn = false;
          for (const [col, width] of columnWidths.entries()) {
            const maxText = columnMaxText.get(col) || 0;
            if (
              !columnWrapped.has(col) &&
              width > 72 &&
              maxText > 0 &&
              maxText / width < 0.42
            ) {
              hasLooseColumn = true;
              break;
            }
          }
          if (hasLooseColumn) {
            warnings.push({
              code: 'table-column-imbalance',
              severity: 'warn',
              element: 'table',
              ...(tableId ? { nodeId: tableId } : {}),
              reason:
                'Table has both an overly wide sparse column and a cramped wrapping column.',
              hint: 'cols 属性で余裕のある列から折り返しが発生している列へ幅を再配分してください。',
            });
          }
        }
      }

      // 6. Adjacent block tight gap (body pages only)
      if (entry.kind === 'body') {
        for (const renderer of root.querySelectorAll('.document-renderer')) {
          const children = visibleDirectChildren(renderer);
          for (let i = 0; i < children.length - 1; i += 1) {
            const prev = children[i];
            const next = children[i + 1];
            if (prev.tagName === 'P' && next.tagName === 'P') continue;
            if (isHeading(prev)) continue;
            if (
              prev.classList.contains('document-toc') ||
              next.classList.contains('document-toc')
            )
              continue;
            const prevRect = prev.getBoundingClientRect();
            const nextRect = next.getBoundingClientRect();
            const gap = nextRect.top - prevRect.bottom;
            if (gap >= -1 && gap < 4) {
              warnings.push({
                code: 'adjacent-block-tight-gap',
                severity: 'warn',
                ...describe(next),
                measuredPx: rounded(gap),
                limitPx: 4,
                reason: `Vertical gap between <${prev.tagName.toLowerCase()}> and <${next.tagName.toLowerCase()}> is ${rounded(gap)}px (< 4px).`,
                hint: '表・リスト・注記の直後に続く段落の余白を確保してください。',
              });
            }
          }
        }
      }

      // 9. TOC entry overlap or wrapping
      for (const item of root.querySelectorAll('.document-toc li')) {
        if (!isVisible(item)) continue;
        const title = item.querySelector('.kumi-toc-title');
        const leader = item.querySelector('.kumi-toc-leader');
        const pageNum = item.querySelector('.kumi-toc-page');
        if (title && pageNum && isVisible(title) && isVisible(pageNum)) {
          const titleRect = title.getBoundingClientRect();
          const pageRect = pageNum.getBoundingClientRect();
          if (titleRect.right > pageRect.left - 1) {
            warnings.push({
              code: 'toc-entry-overlap',
              severity: 'warn',
              ...describe(item),
              reason: 'TOC title overlaps the page number column.',
              hint: '長いキャプションには toc_caption 属性で目次用の短縮名を指定してください。',
            });
            continue;
          }
        }
        if (leader && isVisible(leader)) {
          const leaderWidth = leader.getBoundingClientRect().width;
          if (leaderWidth < 24) {
            warnings.push({
              code: 'toc-entry-overlap',
              severity: 'warn',
              ...describe(item),
              measuredPx: rounded(leaderWidth),
              limitPx: 24,
              reason: `TOC dot leader is too narrow (${rounded(leaderWidth)}px < 24px).`,
              hint: '長いキャプションには toc_caption 属性で目次用の短縮名を指定してください。',
            });
            continue;
          }
        }
        if (title && isVisible(title) && visualLineCount(title) >= 2) {
          warnings.push({
            code: 'toc-entry-overlap',
            severity: 'warn',
            ...describe(item),
            reason: 'TOC entry wrapped onto multiple lines.',
            hint: '図表の長いキャプションには toc_caption 属性で短縮タイトルを指定すると目次が見やすくなります。',
          });
        }
      }
    }

    // 7 & 8. Cross-page checks: orphan heading/intro and excessive trailing blank
    for (let pageIndex = 0; pageIndex < entries.length; pageIndex += 1) {
      const entry = entries[pageIndex];
      if (!entry || entry.kind !== 'body') continue;
      const warnings = warningsByPage[pageIndex];
      const root = entry.contentElement || entry.pageElement;
      if (!root) continue;
      const renderers = [...root.querySelectorAll('.document-renderer')];
      const children = renderers.flatMap(visibleDirectChildren);
      if (!children.length) continue;

      const nextEntry = entries[pageIndex + 1];
      const nextRoot = nextEntry?.contentElement || nextEntry?.pageElement;
      const nextChildren =
        nextEntry?.kind === 'body' && nextRoot
          ? [...nextRoot.querySelectorAll('.document-renderer')].flatMap(
              visibleDirectChildren,
            )
          : [];
      const nextFirst = nextChildren[0];

      // 7. Orphan heading or short intro followed by table/figure on next page
      if (nextFirst) {
        const last = children[children.length - 1];
        const prev = children[children.length - 2];
        if (isHeading(last)) {
          warnings.push({
            code: 'orphan-heading-or-intro',
            severity: 'warn',
            ...describe(last),
            reason: 'Heading appears orphaned at the bottom of the page.',
            hint: '見出しと続く本文・図表が分断されないよう改ページや図サイズを調整してください。',
          });
        } else if (
          last.tagName === 'P' &&
          isFigureOrTableBlock(nextFirst) &&
          visualLineCount(last) <= 2 &&
          ((prev && isHeading(prev)) ||
            introPattern.test((last.textContent || '').trim()))
        ) {
          warnings.push({
            code: 'orphan-heading-or-intro',
            severity: 'warn',
            ...describe(last),
            reason:
              'Short introductory text is separated from the table/figure on the following page.',
            hint: '直前の改ページ位置や図サイズ（width）・keep_tables 設定を見直してください。',
          });
        }
      }

      // 8. Excessive trailing page blank (> 45% of body height)
      const isLastPage = pageIndex === entries.length - 1;
      const nextStartsChapter = Boolean(
        nextFirst && nextFirst.tagName === 'H1',
      );
      if (!isLastPage && !nextStartsChapter) {
        const contentBounds =
          entry.contentBounds || root.getBoundingClientRect();
        if (contentBounds.height > 200) {
          const lastBottom = Math.max(
            ...children.map((child) => child.getBoundingClientRect().bottom),
          );
          const blankPx = contentBounds.bottom - lastBottom;
          const blankRatio = blankPx / contentBounds.height;
          if (lastBottom > contentBounds.top && blankRatio > 0.45) {
            warnings.push({
              code: 'excessive-page-blank',
              severity: 'warn',
              ...describe(root),
              measuredPx: rounded(blankPx),
              limitPx: rounded(contentBounds.height * 0.45),
              reason: `Bottom ${Math.round(blankRatio * 100)}% of the body page is blank (> 45%).`,
              hint: '次ページの図サイズ（width=80% 等）や keep_tables 設定、文章の配置を調整してください。',
            });
          }
        }
      }
    }

    return warningsByPage;
  };
})();
