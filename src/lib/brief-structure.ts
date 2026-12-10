/**
 * Canonical layout for AI Project Architect's generated Master AI Context Brief.
 * A stage has one authoritative section. Re-running a stage updates that section
 * instead of appending a second copy; user-authored content outside these known
 * sections stays intact.
 */
export const BRIEF_SECTION_TITLES = [
  "🔍 Competitive Analysis",
  "Brand & Identity",
  "PRD",
  "SRS",
  "SDD",
  "UI/UX Flow",
  "Task Breakdown",
] as const;

export type BriefSectionTitle = (typeof BRIEF_SECTION_TITLES)[number];

interface BriefSection {
  title: BriefSectionTitle;
  content: string;
}

interface ParsedBrief {
  preamble: string;
  sections: BriefSection[];
}

const HEADER_REGEX = /^## (🔍 Competitive Analysis|Brand & Identity|PRD|SRS|SDD|UI\/UX Flow|Task Breakdown)[ \t]*$/gm;
const FENCE = "\x60\x60\x60";

export function cleanGeneratedStageText(text: string): string {
  const value = text.trim();
  // Some models wrap the entire stage in a Markdown code fence, making inner
  // headings and code examples render incorrectly. Unwrap only that outer fence.
  if (/^\x60\x60\x60(?:markdown|md)\s*\n/i.test(value) &&
      value.endsWith("\n" + FENCE)) {
    const start = value.indexOf("\n");
    return value.slice(start + 1, -FENCE.length).trim();
  }
  return value;
}

export function parseGeneratedBrief(document: string): ParsedBrief {
  const source = typeof document === "string" ? document : "";
  const headers = [...source.matchAll(HEADER_REGEX)];
  if (headers.length === 0) return { preamble: source, sections: [] };

  const sections: BriefSection[] = [];
  for (let index = 0; index < headers.length; index++) {
    const heading = headers[index];
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headers[index + 1]?.index ?? source.length;
    const content = source.slice(start, end)
      .replace(/(?:\n[ \t]*---[ \t]*(?=\n|$))+[ \t\n]*$/g, "")
      .trim();
    sections.push({ title: heading[1] as BriefSectionTitle, content });
  }

  return {
    preamble: source.slice(0, headers[0].index ?? 0).replace(/(?:\n[ \t]*---[ \t]*)+[ \t\n]*$/g, "").trim(),
    sections,
  };
}

export function findDuplicateBriefSections(document: string): BriefSectionTitle[] {
  const seen = new Set<BriefSectionTitle>();
  const repeated = new Set<BriefSectionTitle>();
  for (const section of parseGeneratedBrief(document).sections) {
    if (seen.has(section.title)) repeated.add(section.title);
    seen.add(section.title);
  }
  return BRIEF_SECTION_TITLES.filter((title) => repeated.has(title));
}

function assemble(preamble: string, sections: Map<BriefSectionTitle, string>): string {
  const parts: string[] = [];
  if (preamble.trim()) parts.push(preamble.trim());
  for (const title of BRIEF_SECTION_TITLES) {
    const body = sections.get(title)?.trim();
    if (body) parts.push("## " + title + "\n\n" + body);
  }
  return parts.length ? parts.join("\n\n---\n\n").trim() + "\n" : "";
}

export function normalizeGeneratedBrief(document: string): string {
  const parsed = parseGeneratedBrief(document);
  if (!parsed.sections.length) return document;
  const latest = new Map<BriefSectionTitle, string>();
  for (const section of parsed.sections) {
    // The most recently generated non-empty version becomes authoritative.
    if (section.content.trim()) latest.set(section.title, cleanGeneratedStageText(section.content));
  }
  return assemble(parsed.preamble, latest);
}

export function upsertGeneratedBriefSection(
  document: string,
  title: BriefSectionTitle,
  generatedText: string,
): string {
  const parsed = parseGeneratedBrief(document);
  const sections = new Map<BriefSectionTitle, string>();
  for (const section of parsed.sections) {
    if (section.content.trim()) sections.set(section.title, cleanGeneratedStageText(section.content));
  }
  const updated = cleanGeneratedStageText(generatedText);
  if (!updated) return normalizeGeneratedBrief(document);
  sections.set(title, updated);
  return assemble(parsed.preamble, sections);
}
