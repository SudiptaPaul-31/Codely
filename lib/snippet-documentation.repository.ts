import { neon } from "@neondatabase/serverless";
import {
  normalizeSnippetDocumentation,
  STRUCTURED_DOCUMENTATION_SECTIONS,
  type DocumentationExample,
  type SnippetDocumentation,
  type SnippetDocumentationRecord,
} from "./snippet-documentation";

/**
 * Database row shape (snake_case) for `snippet_documentation`.
 */
export interface SnippetDocumentationRow {
  id: string;
  snippet_id: string;
  overview: string | null;
  prerequisites: string | null;
  setup_steps: unknown;
  input_example: unknown;
  output_example: unknown;
  usage_instructions: string | null;
  notes: string | null;
  sections: unknown;
  created_at: string | Date;
  updated_at: string | Date;
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value ?? null;
}

function toIsoString(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function parseExample(value: unknown): DocumentationExample | undefined {
  const raw = parseJsonValue(value);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record.code !== "string") return undefined;
  const format =
    record.format === "json" || record.format === "text"
      ? record.format
      : undefined;
  return {
    language: typeof record.language === "string" ? record.language : "",
    ...(format ? { format } : {}),
    code: record.code,
  };
}

/**
 * Convert a stored row into the API record. Malformed or legacy values are
 * normalized defensively so a bad row never crashes documentation retrieval.
 */
export function rowToDocumentationRecord(
  row: SnippetDocumentationRow,
): SnippetDocumentationRecord {
  const parsedSections = parseJsonValue(row.sections);
  const sections =
    parsedSections &&
    typeof parsedSections === "object" &&
    !Array.isArray(parsedSections)
      ? (parsedSections as Record<string, unknown>)
      : {};

  const rawSteps = parseJsonValue(row.setup_steps);
  const setupSteps = Array.isArray(rawSteps)
    ? rawSteps.filter((step): step is string => typeof step === "string")
    : undefined;

  const structured: Partial<SnippetDocumentation> = {};
  for (const { key } of STRUCTURED_DOCUMENTATION_SECTIONS) {
    if (typeof sections[key] === "string") {
      structured[key] = sections[key] as string;
    }
  }

  const document = normalizeSnippetDocumentation({
    overview: row.overview ?? undefined,
    prerequisites: row.prerequisites ?? undefined,
    setupSteps,
    inputExample: parseExample(row.input_example),
    outputExample: parseExample(row.output_example),
    usageInstructions: row.usage_instructions ?? undefined,
    notes: row.notes ?? undefined,
    ...structured,
  });

  return {
    id: row.id,
    snippetId: row.snippet_id,
    ...document,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function serializeSections(document: SnippetDocumentation): string {
  const sections: Record<string, string> = {};
  for (const { key } of STRUCTURED_DOCUMENTATION_SECTIONS) {
    const value = document[key];
    if (typeof value === "string" && value.trim()) sections[key] = value;
  }
  return JSON.stringify(sections);
}

function serializeSteps(document: SnippetDocumentation): string {
  return JSON.stringify(document.setupSteps ?? []);
}

function serializeExample(
  example: DocumentationExample | undefined,
): string | null {
  return example ? JSON.stringify(example) : null;
}

export class SnippetDocumentationRepository {
  private sql;

  constructor() {
    this.sql = neon(process.env.DATABASE_URL!);
  }

  async findBySnippetId(
    snippetId: string,
  ): Promise<SnippetDocumentationRecord | null> {
    const result = await this.sql`
      SELECT * FROM snippet_documentation
      WHERE snippet_id = ${snippetId}
      LIMIT 1
    `;
    const row = (result as SnippetDocumentationRow[])[0];
    return row ? rowToDocumentationRecord(row) : null;
  }

  /**
   * Insert documentation for a snippet. Uses ON CONFLICT DO NOTHING so a
   * concurrent create cannot attach a second document to the same snippet.
   * Returns null when documentation already exists.
   */
  async create(
    snippetId: string,
    document: SnippetDocumentation,
  ): Promise<SnippetDocumentationRecord | null> {
    const sections = serializeSections(document);
    const result = await this.sql`
      INSERT INTO snippet_documentation (
        snippet_id,
        overview,
        prerequisites,
        setup_steps,
        input_example,
        output_example,
        usage_instructions,
        notes,
        sections,
        created_at,
        updated_at
      ) VALUES (
        ${snippetId},
        ${document.overview ?? ""},
        ${document.prerequisites ?? ""},
        ${serializeSteps(document)}::jsonb,
        ${serializeExample(document.inputExample)}::jsonb,
        ${serializeExample(document.outputExample)}::jsonb,
        ${document.usageInstructions ?? ""},
        ${document.notes ?? ""},
        ${sections}::jsonb,
        NOW(),
        NOW()
      )
      ON CONFLICT (snippet_id) DO NOTHING
      RETURNING *
    `;
    const row = (result as SnippetDocumentationRow[])[0];
    return row ? rowToDocumentationRecord(row) : null;
  }

  /**
   * Replace the documentation for a snippet in one atomic statement.
   *
   * When `ifUnmodifiedSince` is supplied, the row is only updated if it has
   * not changed after that timestamp (optimistic concurrency). Returns null
   * when the row is missing or the concurrency check failed; callers can
   * re-read the row to distinguish 404 from 409.
   */
  async update(
    snippetId: string,
    document: SnippetDocumentation,
    ifUnmodifiedSince?: Date,
  ): Promise<SnippetDocumentationRecord | null> {
    const sections = serializeSections(document);
    const cutoff = ifUnmodifiedSince ? ifUnmodifiedSince.toISOString() : null;
    const result = await this.sql`
      UPDATE snippet_documentation
      SET
        overview = ${document.overview ?? ""},
        prerequisites = ${document.prerequisites ?? ""},
        setup_steps = ${serializeSteps(document)}::jsonb,
        input_example = ${serializeExample(document.inputExample)}::jsonb,
        output_example = ${serializeExample(document.outputExample)}::jsonb,
        usage_instructions = ${document.usageInstructions ?? ""},
        notes = ${document.notes ?? ""},
        sections = ${sections}::jsonb,
        updated_at = NOW()
      WHERE snippet_id = ${snippetId}
        AND (${cutoff}::timestamptz IS NULL OR updated_at <= ${cutoff}::timestamptz)
      RETURNING *
    `;
    const row = (result as SnippetDocumentationRow[])[0];
    return row ? rowToDocumentationRecord(row) : null;
  }

  /**
   * Delete documentation for a snippet. Follows the existing snippet
   * documentation retention behavior: the document row is removed, the
   * snippet itself is not changed. Supports the same optimistic concurrency
   * guard as update.
   */
  async deleteBySnippetId(
    snippetId: string,
    ifUnmodifiedSince?: Date,
  ): Promise<SnippetDocumentationRecord | null> {
    const cutoff = ifUnmodifiedSince ? ifUnmodifiedSince.toISOString() : null;
    const result = await this.sql`
      DELETE FROM snippet_documentation
      WHERE snippet_id = ${snippetId}
        AND (${cutoff}::timestamptz IS NULL OR updated_at <= ${cutoff}::timestamptz)
      RETURNING *
    `;
    const row = (result as SnippetDocumentationRow[])[0];
    return row ? rowToDocumentationRecord(row) : null;
  }
}
