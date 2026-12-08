import { describe, expect, it } from "vitest";
import type { UiNode } from "../core/types";
import { computeFixedColumnWidths, computeTableColumnWidths, estimateCellWidth } from "./tableLayout";

describe("tableLayout", () => {
  it("computes consistent per-column widths bounded between min and max on narrow screens", () => {
    const badge: UiNode = {
      kind: "node",
      type: "Badge",
      key: "b1",
      props: { text: "限额调整 Limit change", tone: "info" },
    };
    const headers = ["类型", "北京时间 (UTC+8)", "具体内容与数据"];
    const rows = [
      [badge, "2026-11-30 14:00", "取消自定义 Agent 原先的 4 倍配额扣费倍率，无需更新客户端"],
      ["全量重置", "2026-12-06 06:05", "500万 WAU 里程碑"],
    ];

    const widths = computeTableColumnWidths(headers, rows, 320);
    expect(widths).toHaveLength(3);
    // Badge column expands beyond minColWidth (96) to fit the pill without wrapping/misalignment
    expect(widths[0]).toBeGreaterThan(130);
    // Long description column caps at maxColWidth (260)
    expect(widths[2]).toBe(260);
    // Total exceeds 320px container so horizontal ScrollView handles overflow uniformly across all rows
    expect(widths[0] + widths[1] + widths[2]).toBeGreaterThan(320);
  });

  it("expands column widths proportionally to fill wide desktop containers", () => {
    const headers = ["选项", "状态"];
    const rows = [["方案 A", "可用"]];

    const widths = computeTableColumnWidths(headers, rows, 800);
    expect(widths).toHaveLength(2);
    expect(widths[0] + widths[1]).toBe(799);
    expect(widths[0]).toBeGreaterThanOrEqual(96);
    expect(widths[1]).toBeGreaterThanOrEqual(96);
  });

  it("keeps fixed minimum widths for EditableTable on narrow screens and expands on wide screens", () => {
    expect(computeFixedColumnWidths(3, 130, 320, 36)).toEqual([130, 130, 130]);
    const wide = computeFixedColumnWidths(2, 130, 600, 36);
    expect(wide[0] + wide[1]).toBe(563);
    expect(wide[0]).toBeGreaterThanOrEqual(281);
  });

  it("estimates Icon and scalar widths reasonably", () => {
    const icon: UiNode = { kind: "node", type: "Icon", key: "i1", props: { name: "check" } };
    expect(estimateCellWidth(icon)).toBe(44);
    expect(estimateCellWidth("短文本")).toBeGreaterThan(40);
  });
});
