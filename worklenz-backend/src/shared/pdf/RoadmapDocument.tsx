import { Document, Page, Path, Polygon, StyleSheet, Svg, Text, View } from "@react-pdf/renderer";
import { hasCjkFontFace } from "./fonts";
import { safeColor } from "./format";
import {
  CHART_META_WIDTH,
  CHART_NAME_WIDTH,
  CHART_ROW_HEIGHT,
  CHART_TIMELINE_WIDTH,
  CHART_TRACK_LEFT,
  ChartLayout,
  layoutRoadmapChart,
} from "./roadmap-chart-layout";
import type {
  ColorLegend,
  ProjectMarker,
  RoadmapDependencyLink,
  RoadmapExportRow,
  TimelineBar,
  TimelineTick,
} from "../../services/roadmap/roadmap-export";

export interface RoadmapPdfRow extends RoadmapExportRow {
  bar: TimelineBar | null;
}

export interface RoadmapPdfModel {
  projectName: string;
  exportedOn: string;
  groupingLabel: string;
  hasTimeline: boolean;
  ticks: TimelineTick[];
  todayLeft: number | null;
  /** Project start / end lines; empty when the project has no dates. Optional for older callers. */
  markers?: ProjectMarker[];
  /** "Coloured by" legend; null when the payload carried no colour rule. */
  legend?: ColorLegend | null;
  rows: RoadmapPdfRow[];
  dependencies: RoadmapDependencyLink[];
  /** Links cut off by the per-row export limit (not in `dependencies`). */
  droppedLinks?: number;
}

const MARKER_LABEL_WIDTH = 120;
const MARKER_ROW_HEIGHT = 10;
const NAME_WIDTH = CHART_NAME_WIDTH;
const META_WIDTH = CHART_META_WIDTH;
const TIMELINE_WIDTH = CHART_TIMELINE_WIDTH;
const DEPENDENCY_LINE_COLOR = "#595959";

const styles = StyleSheet.create({
  page: {
    fontFamily: "RoadmapSans",
    fontSize: 9,
    color: "#262626",
    paddingTop: 28,
    paddingBottom: 36,
    paddingHorizontal: 24,
    backgroundColor: "#ffffff",
  },
  title: {
    fontSize: 16,
    fontWeight: 700,
  },
  project: {
    fontSize: 12,
    fontWeight: 700,
    marginTop: 2,
  },
  meta: {
    fontSize: 9,
    color: "#595959",
    marginTop: 2,
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: 700,
    marginTop: 4,
    marginBottom: 6,
  },
  axisRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 18,
    backgroundColor: "#f0f5ff",
    borderWidth: 1,
    borderColor: "#b0bec5",
    borderBottomWidth: 0,
  },
  nameHeader: {
    width: NAME_WIDTH,
    fontSize: 8,
    color: "#1d3557",
    fontWeight: 700,
    paddingLeft: 6,
    paddingVertical: 3,
    borderRightWidth: 1,
    borderRightColor: "#b0bec5",
  },
  metaHeader: {
    width: META_WIDTH,
    fontSize: 8,
    color: "#1d3557",
    fontWeight: 700,
    paddingLeft: 4,
    paddingVertical: 3,
    borderRightWidth: 1,
    borderRightColor: "#b0bec5",
  },
  timeline: {
    width: TIMELINE_WIDTH,
    height: 14,
    position: "relative",
  },
  tick: {
    position: "absolute",
    top: 0,
    fontSize: 7,
    color: "#546e7a",
  },
  row: {
    flexDirection: "row",
    alignItems: "stretch",
    height: CHART_ROW_HEIGHT,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#b0bec5",
    borderTopWidth: 0,
  },
  groupRow: {
    backgroundColor: "#e8eaf6",
  },
  nameCell: {
    width: NAME_WIDTH,
    justifyContent: "center",
    paddingLeft: 6,
    paddingRight: 4,
    paddingVertical: 2,
    borderRightWidth: 1,
    borderRightColor: "#b0bec5",
  },
  metaCell: {
    width: META_WIDTH,
    justifyContent: "center",
    paddingLeft: 4,
    paddingRight: 4,
    paddingVertical: 2,
    borderRightWidth: 1,
    borderRightColor: "#b0bec5",
  },
  name: {
    fontSize: 8,
  },
  groupName: {
    fontSize: 8,
    fontWeight: 700,
  },
  metaLine: {
    fontSize: 7,
    color: "#595959",
  },
  depLine: {
    fontSize: 7,
    color: "#0958d9",
    marginTop: 1,
  },
  barTrack: {
    width: TIMELINE_WIDTH,
    height: CHART_ROW_HEIGHT,
    position: "relative",
  },
  rowsArea: {
    position: "relative",
  },
  linesOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
  },
  note: {
    fontSize: 7,
    color: "#8c8c8c",
    marginTop: 4,
  },
  continued: {
    fontSize: 10,
    fontWeight: 700,
    marginBottom: 6,
  },
  bar: {
    position: "absolute",
    top: 7,
    height: 8,
    borderRadius: 2,
  },
  phaseBand: {
    top: 4,
    height: 14,
  },
  noDates: {
    position: "absolute",
    left: 4,
    top: 7,
    fontSize: 7,
    color: "#8c8c8c",
  },
  barProgress: {
    height: 8,
    borderRadius: 2,
    backgroundColor: "#0958d9",
  },
  today: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: "#ff4d4f",
  },
  marker: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 0,
    borderLeftWidth: 1,
    borderLeftStyle: "dashed",
    borderLeftColor: "#8c8c8c",
  },
  markerStrip: {
    position: "relative",
    marginLeft: 1 + NAME_WIDTH + META_WIDTH,
    width: TIMELINE_WIDTH,
  },
  markerLabel: {
    position: "absolute",
    width: MARKER_LABEL_WIDTH,
    fontSize: 7,
    color: "#595959",
  },
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    marginTop: 8,
  },
  legendTitle: {
    fontSize: 8,
    fontWeight: 700,
    marginRight: 8,
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    marginRight: 10,
  },
  legendSwatch: {
    width: 8,
    height: 8,
    borderRadius: 2,
    borderWidth: 0.5,
    borderColor: "#bfbfbf",
    marginRight: 3,
  },
  legendLabel: {
    fontSize: 7,
    color: "#595959",
  },
  empty: {
    marginTop: 12,
    color: "#8c8c8c",
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: "#1890ff",
    borderWidth: 1,
    borderColor: "#1677ff",
  },
  tableHeaderCell: {
    color: "#ffffff",
    fontSize: 7,
    fontWeight: 700,
    paddingVertical: 4,
    paddingHorizontal: 3,
  },
  tableRow: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: "#d9d9d9",
    borderTopWidth: 0,
  },
  tableGroupRow: {
    backgroundColor: "#f5f5f5",
  },
  tableCell: {
    fontSize: 7,
    paddingVertical: 3,
    paddingHorizontal: 3,
  },
  footer: {
    position: "absolute",
    bottom: 14,
    left: 24,
    right: 24,
    fontSize: 8,
    color: "#8c8c8c",
    textAlign: "right",
  },
});

const DETAIL_COLUMNS: Array<{ key: keyof RoadmapExportRow | "type"; label: string; width: number }> = [
  { key: "group", label: "Group", width: 70 },
  { key: "type", label: "Type", width: 48 },
  { key: "name", label: "Name", width: 120 },
  { key: "startDate", label: "Start", width: 58 },
  { key: "endDate", label: "End", width: 58 },
  { key: "progress", label: "Progress", width: 42 },
  { key: "status", label: "Status", width: 56 },
  { key: "priority", label: "Priority", width: 48 },
  { key: "assignees", label: "Assignees", width: 90 },
  { key: "dependencies", label: "Dependencies", width: 100 },
  { key: "parent", label: "Parent", width: 70 },
];

const DEP_COLUMNS: Array<{ key: keyof RoadmapDependencyLink; label: string; width: number }> = [
  { key: "group", label: "Group", width: 100 },
  { key: "from", label: "Task", width: 180 },
  { key: "kind", label: "Type", width: 60 },
  { key: "to", label: "Depends on", width: 180 },
  { key: "relation", label: "Relation", width: 100 },
];

const isVeryLight = (hex: string): boolean => {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return false;
  const value = match[1];
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.85;
};

/** Mix toward black so the progress fill stays visible on any bar colour. */
const darken = (hex: string, amount: number): string => {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return "#595959";
  const channel = (start: number) =>
    Math.round(parseInt(match[1].slice(start, start + 2), 16) * (1 - amount))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(2)}${channel(4)}`;
};

/** Bars as filled bars; a very light one (e.g. "No colour" = white) gets an outline so it shows on paper. */
const barBorder = (row: RoadmapPdfRow) =>
  isVeryLight(barColor(row))
    ? { borderWidth: 0.75, borderStyle: "solid" as const, borderColor: "#8c8c8c" }
    : {};

const progressColor = (row: RoadmapPdfRow): string => {
  const base = barColor(row);
  return isVeryLight(base) ? "#8c8c8c" : darken(base, 0.35);
};

const barColor = (row: RoadmapPdfRow): string => {
  // Tasks use the colour resolved on screen; older payloads without one keep the blue defaults.
  if (row.kind !== "group") return safeColor(row.color, row.kind === "subtask" ? "#69b1ff" : "#1890ff");
  const color = safeColor(row.color, "#8c8c8c");
  return isVeryLight(color) ? "#8c8c8c" : color;
};

/** Start labels open to the right of their line, end labels to the left. A close end label drops a row. */
const markerLayout = (markers: ProjectMarker[]) => {
  const placed = markers.map(marker => {
    const x = marker.left * TIMELINE_WIDTH;
    const from = marker.kind === "start" ? x : x - MARKER_LABEL_WIDTH;
    return { marker, x, from: Math.max(0, Math.min(TIMELINE_WIDTH - MARKER_LABEL_WIDTH, from)), line: 0 };
  });
  if (placed.length === 2 && Math.abs(placed[0].from - placed[1].from) < MARKER_LABEL_WIDTH) {
    placed[1].line = 1;
  }
  return placed;
};

const MarkerLines = ({ markers }: { markers: ProjectMarker[] }) => (
  <>
    {markers.map(marker => (
      <View key={marker.kind} style={[styles.marker, { left: marker.left * TIMELINE_WIDTH }]} />
    ))}
  </>
);

const MarkerStrip = ({ markers }: { markers: ProjectMarker[] }) => {
  if (markers.length === 0) return null;
  const placed = markerLayout(markers);
  const lines = Math.max(...placed.map(item => item.line)) + 1;
  return (
    <View style={[styles.markerStrip, { height: lines * MARKER_ROW_HEIGHT + 2 }]}>
      {placed.map(item => (
        <Text
          key={item.marker.kind}
          style={[
            styles.markerLabel,
            { left: item.from, top: item.line * MARKER_ROW_HEIGHT, textAlign: item.marker.kind === "start" ? "left" : "right" },
          ]}
        >
          <PdfTextRuns text={item.marker.label} />
        </Text>
      ))}
    </View>
  );
};

const Legend = ({ legend }: { legend: ColorLegend | null | undefined }) => {
  if (!legend) return null;
  return (
    <View style={styles.legend} wrap={false}>
      <Text style={styles.legendTitle}>{legend.title}</Text>
      {legend.entries.map(entry => (
        <View key={`${entry.label}-${entry.color}`} style={styles.legendItem}>
          <View style={[styles.legendSwatch, { backgroundColor: safeColor(entry.color, "#8c8c8c") }]} />
          <Text style={styles.legendLabel}>
            <PdfTextRuns text={clip(entry.label, 24)} />
          </Text>
        </View>
      ))}
    </View>
  );
};

const indentFor = (kind: RoadmapPdfRow["kind"]): number => {
  if (kind === "subtask") return 16;
  if (kind === "task") return 8;
  return 0;
};

const clip = (value: string, max: number): string => {
  const chars = Array.from(value || "");
  return chars.length > max ? `${chars.slice(0, max - 3).join("")}...` : value || "";
};

const typeLabel = (kind: RoadmapPdfRow["kind"]): string => {
  if (kind === "group") return "Group";
  if (kind === "subtask") return "Subtask";
  return "Task";
};

const dateRange = (row: RoadmapPdfRow): string => {
  if (row.startDate && row.endDate) return `${row.startDate} - ${row.endDate}`;
  return row.startDate || row.endDate || "-";
};

const detailValue = (row: RoadmapPdfRow, key: (typeof DETAIL_COLUMNS)[number]["key"]): string => {
  if (key === "type") return typeLabel(row.kind);
  if (key === "progress") return row.progress == null ? "" : `${row.progress}%`;
  if (key === "startDate" || key === "endDate") return row[key] || "";
  return String(row[key] || "");
};

const isCjkCodePoint = (code: number): boolean =>
  (code >= 0x3000 && code <= 0x30ff) ||
  (code >= 0x3400 && code <= 0x9fff) ||
  (code >= 0xac00 && code <= 0xd7af);

/** Explicit text runs avoid incorrect glyph mappings when a line mixes font subsets. */
const PdfTextRuns = ({ text }: { text: string }) => {
  const runs: Array<{ font: string; text: string }> = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const font = isCjkCodePoint(code)
      ? hasCjkFontFace
        ? "DroidSansFallback"
        : "RoadmapSans"
      : code >= 0x0100 && code <= 0x024f
        ? "NotoSansLatinExt"
        : code >= 0x0d80 && code <= 0x0dff
          ? "NotoSansSinhala"
          : code >= 0x0b80 && code <= 0x0bff
            ? "NotoSansTamil"
            : "RoadmapSans";
    const last = runs[runs.length - 1];
    if (last?.font === font) last.text += char;
    else runs.push({ font, text: char });
  }
  return (
    <>
      {runs.map((run, index) => (
        <Text key={index} style={{ fontFamily: run.font }}>
          {run.text}
        </Text>
      ))}
    </>
  );
};

interface RoadmapDocumentProps {
  model: RoadmapPdfModel;
}

const CHART_WIDTH = CHART_TRACK_LEFT + TIMELINE_WIDTH + 1;

const DependencyLines = ({ lines, height }: { lines: ChartLayout["pages"][number]["lines"]; height: number }) => {
  if (lines.length === 0 || height <= 0) return null;
  return (
    <Svg style={styles.linesOverlay} width={CHART_WIDTH} height={height}>
      {lines.map(line => (
        <Path
          key={line.key}
          d={line.points.map((point, i) => `${i === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ")}
          stroke={DEPENDENCY_LINE_COLOR}
          strokeWidth={0.8}
          fill="none"
        />
      ))}
      {lines
        .filter(line => line.arrowPoints.length === 3)
        .map(line => (
          <Polygon
            key={`arrow-${line.key}`}
            points={line.arrowPoints.map(point => `${point.x},${point.y}`).join(" ")}
            fill={DEPENDENCY_LINE_COLOR}
          />
        ))}
    </Svg>
  );
};

const ChartRow = ({ row, markers, todayLeft }: { row: RoadmapPdfRow; markers: ProjectMarker[]; todayLeft: number | null }) => (
  <View style={[styles.row, row.kind === "group" ? styles.groupRow : {}]}>
    <View style={[styles.nameCell, { paddingLeft: indentFor(row.kind) }]}>
      <Text style={row.kind === "group" ? styles.groupName : styles.name}>
        <PdfTextRuns text={clip(row.name, row.kind === "group" ? 30 : 32)} />
      </Text>
      {row.kind !== "group" && row.dependencies ? (
        <Text style={styles.depLine}>
          <PdfTextRuns text={clip(`Depends: ${row.dependencies}`, 40)} />
        </Text>
      ) : null}
    </View>
    <View style={styles.metaCell}>
      <Text style={styles.metaLine}>
        <PdfTextRuns text={dateRange(row)} />
      </Text>
      <Text style={styles.metaLine}>
        <PdfTextRuns
          text={
            [row.progress != null ? `${row.progress}%` : null, row.status || null, row.priority || null]
              .filter(Boolean)
              .join(" · ") || "-"
          }
        />
      </Text>
    </View>
    <View style={styles.barTrack}>
      <MarkerLines markers={markers} />
      {todayLeft != null ? <View style={[styles.today, { left: todayLeft * TIMELINE_WIDTH }]} /> : null}
      {row.bar ? (
        <View
          style={[
            styles.bar,
            {
              left: row.bar.left * TIMELINE_WIDTH,
              width: Math.max(3, row.bar.width * TIMELINE_WIDTH),
              // A phase header with a band: tinted span with a solid line in the phase colour on top.
              ...(row.kind === "group" && row.tint
                ? {
                    ...styles.phaseBand,
                    backgroundColor: safeColor(row.tint, "#ffffff"),
                    borderTopWidth: 2,
                    borderTopStyle: "solid" as const,
                    borderTopColor: barColor(row),
                  }
                : { backgroundColor: barColor(row), ...barBorder(row) }),
            },
          ]}
        >
          {row.kind !== "group" && row.progress ? (
            <View style={[styles.barProgress, { width: `${row.progress}%`, backgroundColor: progressColor(row) }]} />
          ) : null}
        </View>
      ) : row.kind !== "group" ? (
        <Text style={styles.noDates}>No dates</Text>
      ) : null}
    </View>
  </View>
);

const ChartPages = ({ model }: RoadmapDocumentProps) => {
  const layout = layoutRoadmapChart(model.rows);
  const markers = model.markers ?? [];
  return (
    <>
      {layout.pages.map((page, pageIndex) => {
        const isFirst = pageIndex === 0;
        const isLast = pageIndex === layout.pages.length - 1;
        const rows = model.rows.slice(page.start, page.start + page.count);
        return (
          <Page key={`chart-${pageIndex}`} size="A4" orientation="landscape" style={styles.page}>
            {isFirst ? (
              <>
                <Text style={styles.title}>Roadmap</Text>
                <Text style={styles.project}>
                  <PdfTextRuns text={model.projectName} />
                </Text>
                <Text style={styles.meta}>
                  <PdfTextRuns text={`Grouped by ${model.groupingLabel}  ·  Exported ${model.exportedOn}`} />
                </Text>
                <Text style={styles.sectionTitle}>Timeline</Text>
              </>
            ) : (
              <Text style={styles.continued}>
                <PdfTextRuns text={`Roadmap · ${model.projectName} (continued)`} />
              </Text>
            )}
            {model.hasTimeline ? <MarkerStrip markers={markers} /> : null}

            <View style={styles.axisRow}>
              <Text style={styles.nameHeader}>Name</Text>
              <Text style={styles.metaHeader}>Schedule / Status</Text>
              {model.hasTimeline ? (
                <View style={styles.timeline}>
                  {model.ticks.map(tick => (
                    <Text key={`${tick.label}-${tick.left}`} style={[styles.tick, { left: tick.left * TIMELINE_WIDTH }]}>
                      {tick.label}
                    </Text>
                  ))}
                  {model.todayLeft != null ? (
                    <View style={[styles.today, { left: model.todayLeft * TIMELINE_WIDTH }]} />
                  ) : null}
                  <MarkerLines markers={markers} />
                </View>
              ) : null}
            </View>

            {model.rows.length === 0 ? (
              <Text style={styles.empty}>This roadmap has no phases or tasks to export.</Text>
            ) : (
              <View style={styles.rowsArea}>
                {rows.map((row, index) => (
                  <ChartRow
                    key={`chart-${row.kind}-${page.start + index}-${row.name}`}
                    row={row}
                    markers={markers}
                    todayLeft={model.todayLeft}
                  />
                ))}
                <DependencyLines lines={page.lines} height={rows.length * CHART_ROW_HEIGHT} />
              </View>
            )}

            {isLast ? (
              <>
                {layout.undrawn + (model.droppedLinks ?? 0) > 0 ? (
                  <Text style={styles.note}>
                    {`${layout.undrawn + (model.droppedLinks ?? 0)} dependency link${layout.undrawn + (model.droppedLinks ?? 0) === 1 ? " is" : "s are"} not drawn: a task has no dates, or the export limit was reached.`}
                  </Text>
                ) : null}
                <Legend legend={model.legend} />
              </>
            ) : null}

            <Text
              style={styles.footer}
              fixed
              render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`}
            />
          </Page>
        );
      })}
    </>
  );
};

const DetailsPage = ({ model }: RoadmapDocumentProps) => (
  <Page size="A4" orientation="landscape" style={styles.page} wrap>
    <Text style={styles.title}>Task details</Text>
    <Text style={styles.project}>
      <PdfTextRuns text={model.projectName} />
    </Text>
    <Text style={styles.meta}>
      <PdfTextRuns text={`Grouped by ${model.groupingLabel}  ·  Exported ${model.exportedOn}`} />
    </Text>

    <View style={styles.tableHeader} wrap={false}>
      {DETAIL_COLUMNS.map(column => (
        <Text key={column.key} style={[styles.tableHeaderCell, { width: column.width }]}>
          {column.label}
        </Text>
      ))}
    </View>

    {model.rows.length === 0 ? (
      <Text style={styles.empty}>No tasks to list.</Text>
    ) : (
      model.rows.map((row, index) => (
        <View
          key={`detail-${row.kind}-${index}-${row.name}`}
          style={row.kind === "group" ? [styles.tableRow, styles.tableGroupRow] : styles.tableRow}
          wrap={false}
        >
          {DETAIL_COLUMNS.map(column => (
            <Text
              key={column.key}
              style={[
                styles.tableCell,
                { width: column.width },
                row.kind === "group" ? { fontWeight: 700 } : {},
              ]}
            >
              <PdfTextRuns text={detailValue(row, column.key)} />
            </Text>
          ))}
        </View>
      ))
    )}

    <Text
      style={styles.footer}
      fixed
      render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`}
    />
  </Page>
);

const DependenciesPage = ({ model }: RoadmapDocumentProps) => (
  <Page size="A4" orientation="landscape" style={styles.page} wrap>
    <Text style={styles.title}>Dependencies</Text>
    <Text style={styles.project}>
      <PdfTextRuns text={model.projectName} />
    </Text>
    <Text style={styles.meta}>
      <PdfTextRuns text={`Grouped by ${model.groupingLabel}  ·  Exported ${model.exportedOn}`} />
    </Text>

    <View style={styles.tableHeader} wrap={false}>
      {DEP_COLUMNS.map(column => (
        <Text key={column.key} style={[styles.tableHeaderCell, { width: column.width }]}>
          {column.label}
        </Text>
      ))}
    </View>

    {model.dependencies.length === 0 ? (
      <Text style={styles.empty}>No roadmap dependencies in this export.</Text>
    ) : (
      model.dependencies.map((link, index) => (
        <View key={`dep-${index}-${link.from}-${link.to}`} style={styles.tableRow} wrap={false}>
          {DEP_COLUMNS.map(column => (
            <Text key={column.key} style={[styles.tableCell, { width: column.width }]}>
              <PdfTextRuns
                text={column.key === "kind" ? typeLabel(link.kind) : String(link[column.key] || "")}
              />
            </Text>
          ))}
        </View>
      ))
    )}

    <Text
      style={styles.footer}
      fixed
      render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`}
    />
  </Page>
);

export const RoadmapDocument = ({ model }: RoadmapDocumentProps) => (
  <Document title={`Roadmap - ${model.projectName}`} author="Worklenz">
    <ChartPages model={model} />
    <DetailsPage model={model} />
    <DependenciesPage model={model} />
  </Document>
);
