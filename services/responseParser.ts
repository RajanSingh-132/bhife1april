/**
 * responseParser.ts
 *
 * Normalises the raw API payload into a UI-safe shape.
 *
 * KEY BUGS FIXED:
 *   1. Backend returns `answer` as pre-built HTML — must be passed through
 *      unchanged.  formatAnswerText() wrapped it in extra <p> tags, destroying
 *      the structure.
 *   2. Backend KPI objects use `name` not `title`.  All KPI card titles were
 *      rendering as undefined.
 *   3. Backend KPIs have no `variant` field.  Added heuristic assignment so
 *      the health score calculation is meaningful rather than a flat ~70.
 *
 * Backend contract (expected):
 *   {
 *     answer:       string                    ← already valid HTML
 *     kpis:         { name, value, unit, insight }[]
 *     charts:       ChartData[]
 *     ai_insights?: { key_insight?, top_risk?, recommended_action? }
 *   }
 */

import type { AIInsights } from "@/components/AIInsightsPanel";

// ── Public types ──────────────────────────────────────────────────────────────

export interface KPI {
  title:    string;
  value:    string | number;
  unit?:    string;
  name?:    string;
  insight?: string;
  trend?:   number;
  variant?: "primary" | "success" | "warning" | "info";
}

export interface Chart {
  type: "bar" | "line" | "pie";
  title: string;
  x_axis: string;
  y_axis: string;
  x_axis_label?: string;
  y_axis_label?: string;
  data: Array<Record<string, string | number>>;
}

export interface ParsedResponse {
  answerText:  string;      // HTML-safe string, ready for dangerouslySetInnerHTML
  kpis:        KPI[];
  charts:      Chart[];
  ai_insights: AIInsights | null;
}

export interface ApiResponse {
  answer:       string | Record<string, unknown>;
  answer_html?: string;
  kpis?:        unknown[];   // may use `name` instead of `title`
  charts?:      Chart[];
  ai_insights?: AIInsights;
}

type LooseRecord = Record<string, unknown>;

function isRecord(value: unknown): value is LooseRecord {
  return typeof value === "object" && value !== null;
}

function isKpiVariant(value: unknown): value is KPI["variant"] {
  return value === "primary"
    || value === "success"
    || value === "warning"
    || value === "info";
}

function isChartType(value: unknown): value is Chart["type"] {
  return value === "bar" || value === "line" || value === "pie";
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normaliseChartRow(value: unknown): Record<string, string | number> | null {
  if (!isRecord(value)) return null;

  const row = Object.entries(value).reduce<Record<string, string | number>>((acc, [key, entryValue]) => {
    if (typeof entryValue === "string" || typeof entryValue === "number") {
      acc[key] = entryValue;
    }
    return acc;
  }, {});

  return Object.keys(row).length > 0 ? row : null;
}

function rowsFromParallelArrays(
  xValues: unknown,
  yValues: unknown,
  xKey: string,
  yKey: string
): Array<Record<string, string | number>> {
  if (!Array.isArray(xValues) || !Array.isArray(yValues)) return [];

  const length = Math.min(xValues.length, yValues.length);
  const rows: Array<Record<string, string | number>> = [];

  for (let i = 0; i < length; i += 1) {
    const x = xValues[i];
    const y = yValues[i];
    if ((typeof x === "string" || typeof x === "number")
      && (typeof y === "string" || typeof y === "number")) {
      rows.push({ [xKey]: x, [yKey]: y });
    }
  }

  return rows;
}

function rowsFromKeyValueObject(
  value: unknown,
  xKey: string,
  yKey: string
): Array<Record<string, string | number>> {
  if (!isRecord(value)) return [];

  return Object.entries(value)
    .map(([k, v]) => {
      if (typeof v === "string" || typeof v === "number") {
        return { [xKey]: k, [yKey]: v };
      }
      return null;
    })
    .filter((row): row is Record<string, string | number> => row !== null);
}

function normaliseChartData(
  raw: LooseRecord,
  xHint: string,
  yHint: string
): Array<Record<string, string | number>> {
  const xKey = xHint || "name";
  const yKey = yHint || "value";

  const candidateData =
    raw.data
    ?? raw.chart_data
    ?? raw.chartData
    ?? raw.values
    ?? raw.series;

  if (Array.isArray(candidateData)) {
    return candidateData
      .map(normaliseChartRow)
      .filter((row): row is Record<string, string | number> => row !== null);
  }

  if (isRecord(candidateData)) {
    const pairedRows = rowsFromParallelArrays(
      candidateData[xKey] ?? candidateData.x ?? candidateData.labels ?? candidateData.categories ?? candidateData.keys,
      candidateData[yKey] ?? candidateData.y ?? candidateData.values ?? candidateData.data ?? candidateData.counts,
      xKey,
      yKey
    );

    if (pairedRows.length > 0) return pairedRows;

    const kvRows = rowsFromKeyValueObject(candidateData, xKey, yKey);
    if (kvRows.length > 0) return kvRows;
  }

  const topLevelArrayRows = rowsFromParallelArrays(
    raw.x_axis ?? raw.xAxis ?? raw.labels ?? raw.categories ?? raw.keys,
    raw.y_axis ?? raw.yAxis ?? raw.values ?? raw.data ?? raw.counts,
    xKey,
    yKey
  );
  if (topLevelArrayRows.length > 0) return topLevelArrayRows;

  return [];
}

function normaliseChart(raw: unknown, index: number): Chart | null {
  if (!isRecord(raw)) return null;

  const type = isChartType(raw.type) ? raw.type : null;
  if (!type) return null;

  const xAxis = (
    (Array.isArray(raw.x_axis) || Array.isArray(raw.xAxis) || Array.isArray(raw.labels)) ? "name" :
    toOptionalString(raw.x_axis)
    ?? toOptionalString(raw.xAxis)
    ?? toOptionalString(raw.x_key)
    ?? toOptionalString(raw.xKey)
    ?? toOptionalString(raw.nameKey)
    ?? ""
  );

  const yAxis = (
    (Array.isArray(raw.y_axis) || Array.isArray(raw.yAxis) || Array.isArray(raw.values)) ? "value" :
    toOptionalString(raw.y_axis)
    ?? toOptionalString(raw.yAxis)
    ?? toOptionalString(raw.y_key)
    ?? toOptionalString(raw.yKey)
    ?? toOptionalString(raw.valueKey)
    ?? ""
  );

  const data = normaliseChartData(raw, xAxis, yAxis);

  return {
    type,
    title: toOptionalString(raw.title) ?? `Chart ${index + 1}`,
    x_axis: xAxis,
    y_axis: yAxis,
    x_axis_label: toOptionalString(raw.x_axis_label) ?? toOptionalString(raw.xAxisLabel),
    y_axis_label: toOptionalString(raw.y_axis_label) ?? toOptionalString(raw.yAxisLabel),
    data,
  };
}

// ── HTML detection ────────────────────────────────────────────────────────────
// If the answer string contains HTML tags, treat it as HTML verbatim.
const HTML_TAG_RE = /<[a-z][\s\S]*>/i;
const TABLE_TAG_RE = /<(?:table|thead|tbody|tfoot|tr|th|td)\b/i;
const ESCAPED_TABLE_TAG_RE = /&lt;\s*\/?\s*(?:table|thead|tbody|tfoot|tr|th|td)\b/i;
const TABLE_FRAGMENT_BLOCK_RE = /((?:\s*<(?:thead|tbody|tfoot|tr)\b[\s\S]*?<\/(?:thead|tbody|tfoot|tr)>\s*)+)/gi;

function isHtml(s: string): boolean {
  return HTML_TAG_RE.test(s);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const value = Number(dec);
      return Number.isFinite(value) ? String.fromCodePoint(value) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const value = Number.parseInt(hex, 16);
      return Number.isFinite(value) ? String.fromCodePoint(value) : "";
    });
}

function sanitizeAnswerCandidate(text: string): string {
  return text
    .trim()
    .replace(/^['"]+\s*(?=<[a-z])/i, "")
    .replace(/(?<=>)\s*['"]+$/i, "")
    .trim();
}

function getPreferredAnswer(record: LooseRecord): string | undefined {
  const answerHtml = typeof record.answer_html === "string"
    ? sanitizeAnswerCandidate(record.answer_html)
    : typeof record.answerHtml === "string"
      ? sanitizeAnswerCandidate(record.answerHtml)
      : "";

  if (answerHtml) {
    return answerHtml;
  }

  const answer = typeof record.answer === "string"
    ? sanitizeAnswerCandidate(record.answer)
    : "";

  return answer || undefined;
}

function htmlToPlainText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|section|article|h[1-6]|pre|blockquote)>/gi, "\n\n")
      .replace(/<\/li>/gi, "\n")
      .replace(/<li[^>]*>/gi, "- ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function isPipeTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|")
    && trimmed.endsWith("|")
    && (trimmed.match(/\|/g)?.length ?? 0) >= 3;
}

function isTableRuleLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && /^[|+\-_=:\s]+$/.test(trimmed);
}

function parsePipeTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map(cell => cell.trim());
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every(cell => cell === "" || /^[-_=:\s]+$/.test(cell));
}

function hasAsciiTable(text: string): boolean {
  const rows = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter(isPipeTableRow)
    .map(parsePipeTableRow)
    .filter(cells => cells.some(cell => cell.length > 0))
    .filter(cells => !isSeparatorRow(cells));

  return rows.length >= 2;
}

function hasEscapedTableMarkup(text: string): boolean {
  return ESCAPED_TABLE_TAG_RE.test(text);
}

function ensureAnswerTableClass(tableHtml: string): string {
  return tableHtml.replace(/<table\b([^>]*)>/i, (_, attrs: string = "") => {
    const classMatch = attrs.match(/\bclass\s*=\s*(['"])(.*?)\1/i);

    if (!classMatch) {
      return `<table class="answer-table"${attrs}>`;
    }

    const quote = classMatch[1];
    const currentClasses = classMatch[2].split(/\s+/).filter(Boolean);
    if (!currentClasses.includes("answer-table")) {
      currentClasses.unshift("answer-table");
    }

    const nextClassAttr = `class=${quote}${currentClasses.join(" ")}${quote}`;
    return `<table${attrs.replace(classMatch[0], nextClassAttr)}>`;
  });
}

function normalizeTableMarkup(html: string): string {
  const normalized = hasEscapedTableMarkup(html) ? decodeHtmlEntities(html) : html;

  if (/<table\b/i.test(normalized)) {
    return normalized.replace(/<table\b[\s\S]*?<\/table>/gi, (tableHtml) => (
      `<div class="answer-table-wrap">${ensureAnswerTableClass(tableHtml)}</div>`
    ));
  }

  if (TABLE_TAG_RE.test(normalized)) {
    return normalized.replace(TABLE_FRAGMENT_BLOCK_RE, (fragment) => {
      const trimmed = fragment.trim();
      if (!trimmed) return fragment;
      return `<div class="answer-table-wrap"><table class="answer-table">${trimmed}</table></div>`;
    });
  }

  return normalized;
}

function renderTableHtml(rows: string[][]): string {
  const [header, ...body] = rows;

  const headHtml = header
    .map(cell => `<th>${escapeHtml(cell)}</th>`)
    .join("");

  const bodyHtml = body
    .map(row => `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("");

  return [
    '<div class="answer-table-wrap">',
    '<table class="answer-table">',
    `<thead><tr>${headHtml}</tr></thead>`,
    `<tbody>${bodyHtml}</tbody>`,
    "</table>",
    "</div>",
  ].join("");
}

function formatStructuredText(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";

  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;

    const paragraph = paragraphLines.join(" ").replace(/\s{2,}/g, " ").trim();
    if (paragraph) {
      blocks.push(`<p>${escapeHtml(paragraph)}</p>`);
    }
    paragraphLines = [];
  };

  const isPotentialTableStart = (index: number) =>
    isPipeTableRow(lines[index]) ||
    (isTableRuleLine(lines[index]) && index + 1 < lines.length && isPipeTableRow(lines[index + 1]));

  for (let i = 0; i < lines.length;) {
    const line = lines[i];

    if (!line.trim()) {
      flushParagraph();
      i += 1;
      continue;
    }

    if (isPotentialTableStart(i)) {
      flushParagraph();

      const tableLines: string[] = [];
      while (i < lines.length && (isPipeTableRow(lines[i]) || isTableRuleLine(lines[i]))) {
        tableLines.push(lines[i]);
        i += 1;
      }

      const rows = tableLines
        .filter(isPipeTableRow)
        .map(parsePipeTableRow)
        .filter(cells => cells.some(cell => cell.length > 0))
        .filter(cells => !isSeparatorRow(cells));

      if (rows.length >= 2) {
        blocks.push(renderTableHtml(rows));
      } else {
        const fallback = tableLines.map(item => item.trim()).filter(Boolean).join(" ");
        if (fallback) {
          blocks.push(`<p>${escapeHtml(fallback)}</p>`);
        }
      }

      continue;
    }

    paragraphLines.push(line.trim());
    i += 1;
  }

  flushParagraph();
  return blocks.join("");
}

function formatAnswerContent(rawAnswer: string): string {
  if (!rawAnswer) return "";

  const tableAwareAnswer = normalizeTableMarkup(rawAnswer);

  if (isHtml(tableAwareAnswer)) {
    if (/<table[\s>]/i.test(tableAwareAnswer)) {
      return tableAwareAnswer;
    }

    const plainText = htmlToPlainText(tableAwareAnswer);
    return hasAsciiTable(plainText) ? formatStructuredText(plainText) : tableAwareAnswer;
  }

  return formatStructuredText(rawAnswer);
}

// ── Answer extraction ─────────────────────────────────────────────────────────
function extractAnswerText(data: ApiResponse): string {
  if (typeof data.answer_html === "string") {
    const preferred = sanitizeAnswerCandidate(data.answer_html);
    if (preferred) {
      return preferred;
    }
  }

  const raw = data.answer;

  // If it's already a plain string, return it
  if (typeof raw === "string") {
    let cleanedRaw = sanitizeAnswerCandidate(raw);
    
    // Strip markdown code block wrapper (```json ... ```)
    const codeBlockMatch = cleanedRaw.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/);
    if (codeBlockMatch) {
      cleanedRaw = sanitizeAnswerCandidate(codeBlockMatch[1]);
    }
    
    // Try to parse if it looks like JSON (double-encoded)
    if (cleanedRaw.startsWith("{") || cleanedRaw.startsWith("[")) {
      try {
        const parsed = JSON.parse(cleanedRaw);
        if (isRecord(parsed)) {
          const preferred = getPreferredAnswer(parsed);
          if (preferred) {
            return preferred;
          }
        }

        // Otherwise return the whole parsed object as is (not stringified)
        return cleanedRaw;
      } catch {
        return cleanedRaw;  // couldn't parse, return as-is
      }
    }
    return cleanedRaw;  // plain string, return as-is
  }

  // If it's an object, try to extract the answer field
  if (isRecord(raw)) {
    const preferred = getPreferredAnswer(raw);
    if (preferred) {
      return preferred;
    }
  }

  return "";
}

// ── KPI normalisation ─────────────────────────────────────────────────────────
// Backend uses `name`; frontend KPICard expects `title`.
// Also assigns a heuristic `variant` so the health score is meaningful.
// Extracts person name from insight text if not provided separately.

const REVENUE_KEYWORDS = /revenue|income|sales|earned|won|profit|margin/i;
const RISK_KEYWORDS    = /lost|churn|overdue|failed|risk|deficit|pending|unresolved/i;

function extractPersonName(insight: string | undefined): string | undefined {
  if (!insight) return undefined;
  const match = insight.match(/Name:\s*([^|]+)/i);
  return match ? match[1].trim() : undefined;
}

function normaliseKpi(raw: LooseRecord, index: number): KPI {
  const title = String(raw.title ?? raw.name ?? `Metric ${index + 1}`);
  const value = (typeof raw.value === "string" || typeof raw.value === "number") ? raw.value : 0;
  const unit = typeof raw.unit === "string"
    ? raw.unit
    : typeof raw.currency === "string"
      ? raw.currency
      : undefined;
  const insight = typeof raw.insight === "string"
    ? raw.insight
    : typeof raw.description === "string"
      ? raw.description
      : undefined;
  const trend = typeof raw.trend === "number" ? raw.trend : undefined;

  // Extract person name from insight if backend didn't send it separately
  const personName = typeof raw.person_name === "string" ? raw.person_name : undefined;
  const name = personName ?? extractPersonName(insight);

  // Heuristic variant: if already set, trust it; else infer from keyword match
  let variant: KPI["variant"] = isKpiVariant(raw.variant) ? raw.variant : undefined;
  if (!variant) {
    if (REVENUE_KEYWORDS.test(title) && !RISK_KEYWORDS.test(title)) {
      variant = index === 0 ? "success" : "primary";
    } else if (RISK_KEYWORDS.test(title)) {
      variant = "warning";
    } else {
      variant = "primary";
    }
  }

  return { title, value, unit, name, insight, trend, variant };
}

// ── AI insights derivation (fallback if backend omits field) ──────────────────
const RISK_RE   = /\b(risk|concern|challenge|limitation|issue|however|caution|low|below|failed|lost)\b/i;
const ACTION_RE = /\b(recommend|suggest|should|consider|improve|increase|focus|prioritize|action)\b/i;

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function deriveFallbackInsights(html: string, kpis: KPI[]): AIInsights {
  const text = stripHtml(html);
  const sentences = text.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length > 20);

  const key_insight = sentences[0];
  const top_risk =
    sentences.find(s => RISK_RE.test(s)) ??
    kpis.find(k => k.variant === "warning")?.insight;
  const recommended_action =
    sentences.find(s => ACTION_RE.test(s)) ??
    (kpis[0] ? `Continue analysing ${kpis[0].title} as the primary indicator.` : undefined);

  return { key_insight, top_risk, recommended_action };
}

// ── Public API ────────────────────────────────────────────────────────────────

export function parseApiResponse(data: ApiResponse): ParsedResponse {
  // 1. Extract raw answer text (may already be HTML)
  const rawAnswer = extractAnswerText(data).trim();

  // 2. Preserve backend HTML by default, but convert pipe-style text tables
  // into semantic HTML tables so the frontend can style them cleanly.
  const answerText = formatAnswerContent(rawAnswer);

  // 3. Normalise KPIs (name → title, add variant)
  const rawKpis: LooseRecord[] = Array.isArray(data.kpis) ? data.kpis.filter(isRecord) : [];
  const kpis: KPI[] = rawKpis.map((k, i) => normaliseKpi(k, i));

  // 4. Charts normalisation
  const charts: Chart[] = Array.isArray(data.charts)
    ? data.charts
      .map((chart, index) => normaliseChart(chart, index))
      .filter((chart): chart is Chart => chart !== null)
    : [];

  // 5. AI insights: prefer backend field; fall back to derivation
  let ai_insights: AIInsights | null = null;
  if (data.ai_insights && typeof data.ai_insights === "object") {
    ai_insights = data.ai_insights;
  } else if (answerText.length > 0 || kpis.length > 0) {
    const derived = deriveFallbackInsights(answerText, kpis);
    if (derived.key_insight || derived.top_risk || derived.recommended_action) {
      ai_insights = derived;
    }
  }

  return { answerText, kpis, charts, ai_insights };
}

/**
 * Formats PLAIN TEXT (not HTML) into HTML paragraphs.
 * Called only when the answer is not already HTML.
 */
export function formatAnswerText(text: string): string {
  return formatStructuredText(text);
}
