import { ROADMAP_TASK_COLORS } from "../shared/project-saved-views";
import { prepareRoadmapExport, timelineTicks, timelineWindow } from "../services/roadmap/roadmap-export";

describe("roadmap layout parity", () => {
  it("lets every task colour rule the Layout panel offers be saved", () => {
    expect([...ROADMAP_TASK_COLORS].sort()).toEqual(["default", "none", "phase", "priority", "status"]);
  });

  it("uses the on-screen zoom to pick the axis scale", () => {
    // Ninety days: by span alone this is weekly, a month zoom must give monthly ticks.
    const window = timelineWindow([{ startDate: "2026-01-01", endDate: "2026-03-31" }])!;
    const labels = (mode?: "day" | "week" | "month" | null) => timelineTicks(window, mode).map(tick => tick.label);
    expect(labels()).toEqual(labels("week"));
    expect(labels("month").every(label => /^[A-Z][a-z]{2} \d{4}$/.test(label))).toBe(true);
    expect(labels("week").every(label => /^\d{1,2} [A-Z][a-z]{2}$/.test(label))).toBe(true);
  });

  it("accepts a known view mode and drops an unknown one", () => {
    const body = { format: "pdf", group_by: "phase", rows: [] };
    const ok = prepareRoadmapExport({ ...body, view_mode: "week" });
    const bad = prepareRoadmapExport({ ...body, view_mode: "decade" });
    expect(ok.ok && ok.value.viewMode).toBe("week");
    expect(bad.ok && bad.value.viewMode).toBeNull();
  });

  it("keeps task ids and related ids on rows and links", () => {
    const result = prepareRoadmapExport({
      format: "pdf",
      group_by: "phase",
      rows: [{ id: "t1", kind: "task", name: "A", dependencyLinks: [{ name: "B", relation: "blocked by", relatedId: "t2" }] }],
    });
    expect(result.ok && result.value.rows[0].id).toBe("t1");
    expect(result.ok && result.value.rows[0].dependencyLinks?.[0].relatedId).toBe("t2");
  });

  it("counts dependency links cut off by the per-row limit", () => {
    const links = Array.from({ length: 30 }, (_, i) => ({ name: `T${i}`, relation: "blocked by", relatedId: `t${i}` }));
    const result = prepareRoadmapExport({
      format: "pdf",
      group_by: "phase",
      rows: [{ id: "t", kind: "task", name: "A", dependencyLinks: links }],
    });
    expect(result.ok && result.value.droppedLinks).toBe(5);
    expect(result.ok && result.value.rows[0].dependencyLinks).toHaveLength(25);
  });
});
