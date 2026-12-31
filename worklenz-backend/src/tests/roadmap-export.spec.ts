import Excel from "exceljs";
import { execFileSync, spawnSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  barGeometry,
  colorLegend,
  projectMarkers,
  timelineWindowWithProject,
  buildRoadmapExcel,
  buildRoadmapPdf,
  excelSafeText,
  parseDependencyLinks,
  prepareRoadmapExport,
  roadmapExportFileName,
  timelinePeriods,
  timelineTicks,
  timelineWindow,
  todayMarker,
} from "../services/roadmap/roadmap-export";

const row = (overrides: Record<string, unknown> = {}) => ({
  kind: "task",
  name: "Design review",
  group: "Discovery",
  startDate: "2026-03-02",
  endDate: "2026-03-10",
  progress: 40,
  status: "Doing",
  priority: "High",
  assignees: "Ada Lovelace",
  dependencies: "Kickoff",
  parent: "",
  color: null,
  ...overrides,
});

describe("roadmap export", () => {
  const canExtractPdfText = spawnSync("pdftotext", ["-v"]).error == null;
  (canExtractPdfText ? it : it.skip)("preserves mixed-script names in the rendered PDF", async () => {
    const name = "Zażółć 中文 Ελληνικά Привет";
    const prepared = prepareRoadmapExport({ format: "pdf", group_by: "phase", rows: [row({ name })] });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const pdf = await buildRoadmapPdf({ projectName: name, exportedOn: "2026-11-10", groupingLabel: "Phase", rows: prepared.value.rows });
    const dir = mkdtempSync(path.join(tmpdir(), "roadmap-pdf-"));
    try {
      const file = path.join(dir, "roadmap.pdf");
      writeFileSync(file, pdf);
      const text = execFileSync("pdftotext", [file, "-"], { encoding: "utf8" });
      expect(text.split(name)).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("preserves structured dependencies containing separators beyond the display limit", () => {
    const names = [`Build; verify, test`, "a".repeat(300), "b".repeat(300)];
    const prepared = prepareRoadmapExport({ format: "xlsx", group_by: "phase", rows: [row({
      dependencies: names.join("; "),
      dependencyLinks: names.map(name => ({ name, relation: "blocked by" })),
    })] });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(parseDependencyLinks(prepared.value.rows).map(link => [link.to, link.relation]))
      .toEqual(names.map(name => [name, "blocked by"]));
  });
  it("validates and preserves shared timeline bounds", () => {
    const result = prepareRoadmapExport({ format: "pdf", group_by: "phase", rows: [row()], timeline_start: "2026-01-01", timeline_end: "2026-12-31" });
    expect(result.ok).toBe(true);
    if (result.ok) expect([result.value.timelineStart, result.value.timelineEnd]).toEqual(["2026-01-01", "2026-12-31"]);
    expect(prepareRoadmapExport({ format: "pdf", group_by: "phase", rows: [], timeline_start: "2026-12-31", timeline_end: "2026-01-01" }).ok).toBe(false);
  });
  it("rejects an unknown format and an invalid date", () => {
    expect(prepareRoadmapExport({ format: "csv", group_by: "phase", rows: [] }).ok).toBe(false);
    const dated = prepareRoadmapExport({
      format: "pdf",
      group_by: "phase",
      rows: [row({ startDate: "2026-02-31" })],
    });
    expect(dated.ok).toBe(false);
  });

  it("limits exports to 500 rows and truncates text by code point", () => {
    const rows = Array.from({ length: 500 }, (_, index) => row({ name: `Task ${index}` }));
    expect(prepareRoadmapExport({ format: "pdf", group_by: "phase", rows }).ok).toBe(true);
    expect(prepareRoadmapExport({ format: "pdf", group_by: "phase", rows: [...rows, row()] }).ok).toBe(false);

    const name = `${"a".repeat(499)}😀z`;
    const prepared = prepareRoadmapExport({
      format: "pdf",
      group_by: "phase",
      rows: [row({ name })],
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.value.rows[0].name).toBe(`${"a".repeat(499)}😀`);
  });

  it("keeps the current grouping and swaps a reversed date range", () => {
    const prepared = prepareRoadmapExport({
      format: "xlsx",
      group_by: "status",
      grouping_label: "Status",
      rows: [row({ startDate: "2026-04-10", endDate: "2026-04-01", name: "=HYPERLINK(\"x\")" })],
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.value.groupBy).toBe("status");
    expect(prepared.value.rows[0].startDate).toBe("2026-04-01");
    expect(prepared.value.rows[0].endDate).toBe("2026-04-10");
    expect(prepared.value.rows[0].name.startsWith("=")).toBe(true);
    expect(excelSafeText(prepared.value.rows[0].name).startsWith("'")).toBe(true);
  });

  it("places a one-day task inside a padded window and marks today", () => {
    const window = timelineWindow([{ startDate: "2026-06-01", endDate: "2026-06-01" }]);
    expect(window).not.toBeNull();
    if (!window) return;
    const bar = barGeometry("2026-06-01", "2026-06-01", window);
    expect(bar).not.toBeNull();
    expect(bar!.left).toBeGreaterThan(0);
    expect(bar!.left + bar!.width).toBeLessThanOrEqual(1);
    expect(todayMarker(window, "2026-06-01")).not.toBeNull();
    expect(todayMarker(window, "2027-01-01")).toBeNull();
    expect(timelineTicks(window).length).toBeGreaterThan(0);
  });

  it("covers long timelines without exceeding the column limit", () => {
    const window = timelineWindow([{ startDate: "2000-01-01", endDate: "2040-12-31" }]);
    expect(window).not.toBeNull();
    if (!window) return;
    const periods = timelinePeriods(window);
    expect(periods.length).toBeLessThanOrEqual(52);
    expect(periods[0].startMs).toBeLessThanOrEqual(window.startMs);
    expect(periods[periods.length - 1].endMs).toBeGreaterThanOrEqual(window.endMs);
  });

  it("builds timeline periods and dependency links for the chart sheets", () => {
    const window = timelineWindow([{ startDate: "2026-03-01", endDate: "2026-03-20" }]);
    expect(window).not.toBeNull();
    if (!window) return;
    expect(timelinePeriods(window).length).toBeGreaterThan(0);

    const links = parseDependencyLinks([
      {
        kind: "task",
        name: "Design review",
        group: "Discovery",
        startDate: "2026-03-02",
        endDate: "2026-03-10",
        progress: 40,
        status: "Doing",
        priority: "High",
        assignees: "Ada",
        dependencies: "Kickoff [blocked by]; Research",
        parent: "",
        color: null,
      },
    ]);
    expect(links).toEqual([
      {
        from: "Design review",
        to: "Kickoff",
        group: "Discovery",
        kind: "task",
        relation: "blocked by",
      },
      {
        from: "Design review",
        to: "Research",
        group: "Discovery",
        kind: "task",
        relation: "depends on",
      },
    ]);
  });

  it("caps dependency-link expansion per row and across the export", () => {
    const manyDeps = Array.from({ length: 80 }, (_, index) => `Dep${index}`).join("; ");
    const perRow = parseDependencyLinks([
      row({ name: "Crowded task", dependencies: manyDeps }),
    ]);
    expect(perRow).toHaveLength(25);
    expect(perRow[0].to).toBe("Dep0");
    expect(perRow[24].to).toBe("Dep24");

    const rows = Array.from({ length: 60 }, (_, index) =>
      row({
        name: `Task ${index}`,
        dependencies: Array.from({ length: 30 }, (_, dep) => `D${index}-${dep}`).join(", "),
      })
    );
    const capped = parseDependencyLinks(rows);
    expect(capped).toHaveLength(1000);
  });

  it("writes Timeline, Tasks, and Dependencies Excel sheets", async () => {
    const prepared = prepareRoadmapExport({
      format: "xlsx",
      group_by: "phase",
      grouping_label: "Phase",
      rows: [
        row({ kind: "group", name: "Discovery", progress: 25, color: "#52c41a", startDate: "2026-03-01", endDate: "2026-03-20" }),
        row(),
        row({ kind: "subtask", name: "Wireframes", parent: "Design review", progress: 100, assignees: "Grace Hopper" }),
      ],
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;

    const buffer = await buildRoadmapExcel({
      projectName: "Client rollout",
      exportedOn: "2026-11-06",
      groupingLabel: prepared.value.groupingLabel,
      groupBy: prepared.value.groupBy,
      rows: prepared.value.rows,
    });

    const workbook = new Excel.Workbook();
    await workbook.xlsx.load(buffer as unknown as Excel.Buffer);

    const timeline = workbook.getWorksheet("Timeline");
    expect(timeline?.getCell("A1").value).toBe("Roadmap");
    expect(timeline?.getCell("A2").value).toBe("Client rollout");
    expect(timeline?.getRow(5).getCell(1).value).toBe("Name");
    expect(timeline?.getRow(5).getCell(8).value).toBeTruthy();
    expect(timeline?.getRow(7).getCell(1).value).toBe("  Design review");
    expect(timeline?.getRow(7).getCell(7).value).toBe("Kickoff");

    const tasks = workbook.getWorksheet("Tasks");
    expect(tasks?.getRow(5).getCell(3).value).toBe("Name");
    expect(tasks?.getRow(6).getCell(2).value).toBe("Phase");
    expect(tasks?.getRow(7).getCell(2).value).toBe("Task");
    expect(tasks?.getRow(7).getCell(3).value).toBe("Design review");
    expect(tasks?.getRow(7).getCell(9).value).toBe("Ada Lovelace");
    expect(tasks?.getRow(7).getCell(10).value).toBe("Kickoff");
    expect(tasks?.getRow(8).getCell(2).value).toBe("Subtask");
    expect(tasks?.getRow(8).getCell(11).value).toBe("Design review");

    const dependencies = workbook.getWorksheet("Dependencies");
    expect(dependencies?.getRow(5).getCell(2).value).toBe("Task");
    expect(dependencies?.getRow(6).getCell(2).value).toBe("Design review");
    expect(dependencies?.getRow(6).getCell(4).value).toBe("Kickoff");
    expect(buffer.subarray(0, 2).toString()).toBe("PK");
  });

  it("renders a landscape roadmap PDF with details and dependencies", async () => {
    const prepared = prepareRoadmapExport({
      format: "pdf",
      group_by: "phase",
      grouping_label: "Phase",
      rows: [
        row({ kind: "group", name: "Discovery ශ්‍රී", color: "#1677ff" }),
        row({ name: "Design review" }),
      ],
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;

    const pdf = await buildRoadmapPdf({
      projectName: "Client rollout",
      exportedOn: "2026-11-06",
      groupingLabel: "Phase",
      rows: prepared.value.rows,
    });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(roadmapExportFileName("Client / rollout", "pdf", "2026-11-06")).toBe(
      "Roadmap - Client rollout - 2026-11-06.pdf"
    );
  });

  describe("project markers, task colours and phase tint", () => {
    const withExtras = {
      format: "xlsx",
      group_by: "phase",
      grouping_label: "Phase",
      project_start: "2026-02-20",
      project_end: "2026-04-15",
      task_color_rule: "priority",
      rows: [
        row({ kind: "group", name: "Discovery", color: "#52c41a", tint: "#f6fbf3", startDate: "2026-03-01", endDate: "2026-03-20" }),
        row({ name: "Design review", priority: "High", color: "#ff4d4f", tint: "#f6fbf3" }),
        row({ name: "Build", priority: "Low", color: "#52c41a", tint: "#f6fbf3" }),
        row({ kind: "subtask", name: "Wireframes", parent: "Design review", priority: "High", color: "#ff4d4f", tint: "#f6fbf3" }),
      ],
    };
    const argb = (cell: Excel.Cell | undefined) => (cell?.fill as Excel.FillPattern | undefined)?.fgColor?.argb;
    const load = async (body: Record<string, unknown>) => {
      const prepared = prepareRoadmapExport(body);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) throw new Error("not prepared");
      const buffer = await buildRoadmapExcel({
        projectName: "Client rollout",
        exportedOn: "2026-03-05",
        groupingLabel: prepared.value.groupingLabel,
        groupBy: prepared.value.groupBy,
        rows: prepared.value.rows,
        projectStart: prepared.value.projectStart,
        projectEnd: prepared.value.projectEnd,
        taskColorRule: prepared.value.taskColorRule,
      });
      const workbook = new Excel.Workbook();
      await workbook.xlsx.load(buffer as unknown as Excel.Buffer);
      return { prepared: prepared.value, workbook };
    };

    it("accepts and sanitises the new fields", () => {
      const result = prepareRoadmapExport({
        ...withExtras,
        project_start: "2026-02-31",
        project_end: "2026-04-15",
        task_color_rule: "sparkles",
        rows: [row({ color: "#F00", tint: "url(javascript:1)" })],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.projectStart).toBeNull();
      expect(result.value.projectEnd).toBe("2026-04-15");
      expect(result.value.taskColorRule).toBeNull();
      expect(result.value.rows[0].color).toBe("#ff0000");
      expect(result.value.rows[0].tint).toBeNull();
    });

    it("stays compatible with payloads that lack the new fields", async () => {
      const prepared = prepareRoadmapExport({ format: "xlsx", group_by: "phase", rows: [row()] });
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      expect([prepared.value.projectStart, prepared.value.projectEnd, prepared.value.taskColorRule]).toEqual([null, null, null]);
      const { workbook } = await load({ format: "xlsx", group_by: "phase", rows: [row()] });
      const timeline = workbook.getWorksheet("Timeline")!;
      // No colour sent: the old blue task bar remains.
      const barFills: string[] = [];
      timeline.getRow(6).eachCell({ includeEmpty: true }, (cell, column) => {
        if (column > 7) barFills.push(argb(cell) ?? "");
      });
      expect(barFills).toContain("FF1890FF");
      expect(timeline.getCell("A4").value).toBeNull();
    });

    it("fills Excel bars with the resolved colour and draws the phase band on the phase row only", async () => {
      const { workbook } = await load(withExtras);
      const timeline = workbook.getWorksheet("Timeline")!;
      const fills = (rowNumber: number) => {
        const out: string[] = [];
        timeline.getRow(rowNumber).eachCell({ includeEmpty: true }, (cell, column) => {
          if (column > 7) out.push(argb(cell) ?? "");
        });
        return out;
      };
      expect(fills(7)).toContain("FFFF4D4F"); // High priority task
      expect(fills(8)).toContain("FF52C41A"); // Low priority task
      expect(fills(9)).toContain("FFFF4D4F"); // its subtask
      expect(fills(7)).not.toContain("FF1890FF");
      // The phase band fills only the phase's span (not the row), with a solid line on top.
      expect(fills(6)).toContain("FFF6FBF3");
      expect(fills(6)).not.toContain("FF52C41A");
      const bandCell = [...Array(60).keys()]
        .map(i => timeline.getRow(6).getCell(8 + i))
        .find(cell => argb(cell) === "FFF6FBF3")!;
      expect((bandCell.border as { top?: { color?: { argb?: string } } }).top?.color?.argb).toBe("FF52C41A");
      // No full-row tint: the name cells stay neutral, and task rows carry no tint.
      expect(argb(timeline.getRow(6).getCell(1))).toBe("FFF5F5F5");
      expect(argb(timeline.getRow(7).getCell(1)) ?? null).toBeNull();
      expect(fills(7)).not.toContain("FFF6FBF3");
    });

    it("writes project dates and the colour legend in the sheet header", async () => {
      const { workbook } = await load(withExtras);
      for (const name of ["Timeline", "Tasks"]) {
        const cell = workbook.getWorksheet(name)!.getCell("A4").value as Excel.CellRichTextValue;
        const text = cell.richText.map(part => part.text).join("");
        expect(text).toContain("Project start: 2026-02-20");
        expect(text).toContain("Project end: 2026-04-15");
        expect(text).toContain("Coloured by: Priority");
        expect(text).toContain("High");
        expect(text).toContain("Low");
      }
      // The Dependencies sheet is untouched by this change.
      expect(workbook.getWorksheet("Dependencies")!.getCell("A4").value).toBeNull();
    });

    it("omits dates and tint when none are sent", async () => {
      const { workbook } = await load({
        format: "xlsx",
        group_by: "status",
        task_color_rule: "status",
        rows: [row({ kind: "group", name: "Doing", color: "#1890ff" }), row({ color: "#1890ff", tint: null })],
      });
      const timeline = workbook.getWorksheet("Timeline")!;
      const header = (timeline.getCell("A4").value as Excel.CellRichTextValue).richText.map(part => part.text).join("");
      expect(header).not.toContain("Project start");
      expect(header).not.toContain("Project end");
      expect(argb(timeline.getRow(7).getCell(1))).toBeUndefined();
      expect(argb(timeline.getRow(6).getCell(1))).toBe("FFF5F5F5"); // plain group fill, no tint
    });

    it("places markers only for dates that are set, bracketing their days", () => {
      const rows = [{ startDate: "2026-03-02", endDate: "2026-03-10" }];
      const window = timelineWindowWithProject(rows, "2026-02-20", "2026-04-15")!;
      // The window grows to hold both project dates.
      expect(window.startMs).toBeLessThanOrEqual(Date.UTC(2026, 1, 20));
      expect(window.endMs).toBeGreaterThanOrEqual(Date.UTC(2026, 3, 16));
      const both = projectMarkers(window, "2026-02-20", "2026-04-15");
      expect(both.map(marker => marker.kind)).toEqual(["start", "end"]);
      expect(both[0].left).toBeLessThan(both[1].left);
      expect(both[0].label).toBe("Project start · 20 Feb 2026");
      expect(projectMarkers(window, "2026-02-20", null).map(marker => marker.kind)).toEqual(["start"]);
      expect(projectMarkers(window, null, null)).toEqual([]);
      // With no project dates the window is exactly the rows' window, as before.
      expect(timelineWindowWithProject(rows, null, null)).toEqual(timelineWindow(rows));
    });

    it("builds a legend per colour rule", () => {
      const prepared = prepareRoadmapExport(withExtras);
      if (!prepared.ok) throw new Error("not prepared");
      const rows = prepared.value.rows;
      expect(colorLegend(rows, "priority")).toEqual({
        title: "Coloured by: Priority",
        entries: [{ label: "High", color: "#ff4d4f" }, { label: "Low", color: "#52c41a" }],
      });
      expect(colorLegend(rows, "none")?.entries).toEqual([]);
      expect(colorLegend(rows, null)).toBeNull();
    });

    it("renders PDFs with markers, tint and legend, and without them", async () => {
      const prepared = prepareRoadmapExport({ ...withExtras, format: "pdf" });
      if (!prepared.ok) throw new Error("not prepared");
      const full = await buildRoadmapPdf({
        projectName: "Client rollout",
        exportedOn: "2026-03-05",
        groupingLabel: "Phase",
        rows: prepared.value.rows,
        projectStart: prepared.value.projectStart,
        projectEnd: prepared.value.projectEnd,
        taskColorRule: prepared.value.taskColorRule,
      });
      const plain = await buildRoadmapPdf({
        projectName: "Client rollout",
        exportedOn: "2026-03-05",
        groupingLabel: "Phase",
        rows: prepared.value.rows.map(item => ({ ...item, tint: null })),
      });
      expect(full.subarray(0, 5).toString()).toBe("%PDF-");
      expect(plain.subarray(0, 5).toString()).toBe("%PDF-");
      expect(full.length).not.toBe(plain.length);
    });
  });
});
