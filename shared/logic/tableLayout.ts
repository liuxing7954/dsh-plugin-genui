import type { UiNode } from "../core/types";
import { isNode, text } from "./values";

export interface TableColumnWidthOptions {
  minColWidth?: number;
  maxColWidth?: number;
  trailingWidth?: number;
}

const DEFAULT_MIN_COL_WIDTH = 96;
const DEFAULT_MAX_COL_WIDTH = 260;
const CELL_HORIZONTAL_PADDING = 22;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Estimates rendered single-line width in px for mixed CJK and ASCII text. */
export function estimateTextWidth(raw: string, fontSize = 12.5, bold = false): number {
  if (!raw) return 0;
  let maxLineWidth = 0;
  for (const line of raw.split("\n")) {
    let lineWidth = 0;
    for (let i = 0; i < line.length; i++) {
      const code = line.charCodeAt(i);
      if (code > 0x7f) {
        lineWidth += fontSize * 1.05;
      } else if (code >= 65 && code <= 90) {
        lineWidth += fontSize * 0.68;
      } else {
        lineWidth += fontSize * 0.58;
      }
    }
    if (lineWidth > maxLineWidth) maxLineWidth = lineWidth;
  }
  return bold ? maxLineWidth * 1.06 : maxLineWidth;
}

function extractNodeText(node: UiNode): string {
  const candidates = [node.props.text, node.props.label, node.props.title, node.props.name, node.props.value];
  for (const item of candidates) {
    const str = text(item);
    if (str) return str;
  }
  if (Array.isArray(node.props.children)) {
    return node.props.children
      .map((child) => (isNode(child) ? extractNodeText(child) : text(child)))
      .filter(Boolean)
      .join(" ");
  }
  return "";
}

/** Estimates a table cell's preferred width including cell padding. */
export function estimateCellWidth(cell: unknown, isHeader = false): number {
  if (isNode(cell)) {
    if (cell.type === "Icon") return 44;
    const contentText = extractNodeText(cell);
    if (cell.type === "Badge") {
      return estimateTextWidth(contentText, 11.5, true) + 32 + CELL_HORIZONTAL_PADDING;
    }
    return estimateTextWidth(contentText, 12.5, false) + 34 + CELL_HORIZONTAL_PADDING;
  }
  return estimateTextWidth(text(cell), isHeader ? 12 : 12.5, isHeader) + CELL_HORIZONTAL_PADDING;
}

/**
 * Computes one shared pixel width per column so header and every body row
 * stay strictly aligned across both mobile (horizontal scroll) and desktop.
 */
export function computeTableColumnWidths(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  containerWidth: number,
  options: TableColumnWidthOptions = {},
): number[] {
  const colCount = headers.length;
  if (colCount === 0) return [];

  const minCol = options.minColWidth ?? DEFAULT_MIN_COL_WIDTH;
  const maxCol = options.maxColWidth ?? DEFAULT_MAX_COL_WIDTH;
  const trailing = options.trailingWidth ?? 0;

  const desired: number[] = headers.map((header, cIdx) => {
    let widest = estimateCellWidth(header, true);
    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const cellWidth = estimateCellWidth(rows[rIdx]?.[cIdx], false);
      if (cellWidth > widest) widest = cellWidth;
    }
    return clamp(Math.ceil(widest), minCol, maxCol);
  });

  return expandWidthsToContainer(desired, containerWidth, trailing);
}

/** Computes fixed-minimum column widths that expand evenly when container has extra room. */
export function computeFixedColumnWidths(
  columnCount: number,
  minColWidth: number,
  containerWidth: number,
  trailingWidth = 0,
): number[] {
  if (columnCount <= 0) return [];
  const desired = Array.from({ length: columnCount }, () => minColWidth);
  return expandWidthsToContainer(desired, containerWidth, trailingWidth);
}

function expandWidthsToContainer(
  desired: readonly number[],
  containerWidth: number,
  trailingWidth: number,
): number[] {
  const result = [...desired];
  if (result.length === 0) return result;

  // Reserve 1px for hairline border / subpixel rounding so wide tables don't trigger a 1px horizontal scroll.
  const usable = containerWidth > 2 ? Math.floor(containerWidth) - 1 - trailingWidth : 0;
  const totalDesired = result.reduce((sum, w) => sum + w, 0);
  if (usable <= totalDesired || totalDesired <= 0) return result;

  const extra = usable - totalDesired;
  let distributed = 0;
  for (let i = 0; i < result.length; i++) {
    const share = i === result.length - 1 ? extra - distributed : Math.floor((extra * result[i]) / totalDesired);
    result[i] += share;
    distributed += share;
  }
  return result;
}
