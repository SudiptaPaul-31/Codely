import { z } from "zod";

/**
 * Structured documentation attached to a snippet.
 *
 * Documentation lives in its own table (`snippet_documentation`, see
 * scripts/migrations/007_add_snippet_documentation.sql) so it is stored
 * separately from the snippet source code. One row per snippet.
 *
 * All prose is Markdown *text*, never HTML. Validation rejects raw HTML tags,
 * event handlers and dangerous URL schemes so stored content cannot carry
 * scripts. Rendering goes through `lib/safe-markdown.tsx`, which builds React
 * elements and only links http(s)/mailto URLs. Examples are stored as plain
 * text and are never executed.
 */

/** Longest single prose section. */
export const MAX_SECTION_LENGTH = 5000;
/** Longest single setup step. */
export const MAX_STEP_LENGTH = 1000;
/** Most setup steps allowed. */
export const MAX_STEPS = 50;
/** Longest input or output example payload. */
export const MAX_EXAMPLE_LENGTH = 5000;
/** Longest documentation document in total (all sections and examples). */
export const MAX_DOCUMENT_LENGTH = 25000;

/** Prose sections stored in the `sections` JSONB column. */
export const STRUCTURED_DOCUMENTATION_SECTIONS = [
  { key: "purpose", label: "Purpose and use cases" },
  { key: "compatibility", label: "Compatibility" },
  { key: "runtimeRequirements", label: "Runtime requirements" },
  { key: "environmentConfiguration", label: "Environment configuration" },
  { key: "executionInstructions", label: "Execution instructions" },
  { key: "usageExamples", label: "Usage examples" },
  { key: "limitations", label: "Limitations and warnings" },
  { key: "bestPractices", label: "Best practices" },
  { key: "troubleshooting", label: "Troubleshooting guidance" },
] as const;

export type StructuredSectionKey =
  (typeof STRUCTURED_DOCUMENTATION_SECTIONS)[number]["key"];

/** Core prose sections stored in their own columns. */
export const CORE_DOCUMENTATION_SECTIONS = [
  { key: "overview", label: "Overview" },
  { key: "prerequisites", label: "Prerequisites and dependencies" },
  { key: "usageInstructions", label: "Usage instructions" },
  { key: "notes", label: "Notes" },
] as const;

export type CoreSectionKey =
  (typeof CORE_DOCUMENTATION_SECTIONS)[number]["key"];

export type ExampleFormat = "text" | "json";

export interface DocumentationExample {
  language: string;
  format?: ExampleFormat;
  code: string;
}

/** What a caller submits. Every section is optional; at least one is required. */
export interface SnippetDocumentationInput {
  overview?: string;
  purpose?: string;
  compatibility?: string;
  prerequisites?: string;
  runtimeRequirements?: string;
  environmentConfiguration?: string;
  setupSteps?: string | string[];
  executionInstructions?: string;
  inputExample?: DocumentationExample;
  outputExample?: DocumentationExample;
  usageExamples?: string;
  usageInstructions?: string;
  limitations?: string;
  bestPractices?: string;
  troubleshooting?: string;
  notes?: string;
}

/** Normalized document that is stored and returned. */
export interface SnippetDocumentation {
  overview?: string;
  purpose?: string;
  compatibility?: string;
  prerequisites?: string;
  runtimeRequirements?: string;
  environmentConfiguration?: string;
  setupSteps?: string[];
  executionInstructions?: string;
  inputExample?: DocumentationExample;
  outputExample?: DocumentationExample;
  usageExamples?: string;
  usageInstructions?: string;
  limitations?: string;
  bestPractices?: string;
  troubleshooting?: string;
  notes?: string;
}

/** Persisted record, as returned by the API. */
export interface SnippetDocumentationRecord extends SnippetDocumentation {
  id: string;
  snippetId: string;
  createdAt: string;
  updatedAt: string;
}

/** NUL and other non-printing control characters, except tab, LF and CR. */
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

const DANGEROUS_TAG =
  /<\s*\/?\s*(script|iframe|object|embed|applet|style|link|meta|form|base|svg|math)\b/i;
const HTML_TAG_WITH_ATTRS = /<[a-z][a-z0-9-]*\s[^>]*>/i;
const CLOSING_HTML_TAG = /<\/[a-z][a-z0-9-]*\s*>/i;
const EVENT_HANDLER_ATTR = /\son[a-z]+\s*=/i;
const DANGEROUS_SCHEME = /(javascript|vbscript)\s*:/i;
const DATA_HTML_URL = /data\s*:\s*text\/html/i;

/**
 * True when Markdown text contains raw HTML, embedded scripts, inline event
 * handlers, or dangerous URL schemes. Such content is rejected at write time.
 */
export function containsUnsafeMarkup(value: string): boolean {
  return (
    DANGEROUS_TAG.test(value) ||
    HTML_TAG_WITH_ATTRS.test(value) ||
    CLOSING_HTML_TAG.test(value) ||
    EVENT_HANDLER_ATTR.test(value) ||
    DANGEROUS_SCHEME.test(value) ||
    DATA_HTML_URL.test(value)
  );
}

const UNSAFE_MARKUP_MESSAGE =
  "Remove unsafe HTML, scripts, event handlers or dangerous links from documentation text";

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
}

const sectionSchema = z
  .string()
  .max(
    MAX_SECTION_LENGTH,
    `Each section must be under ${MAX_SECTION_LENGTH} characters`,
  )
  .refine(
    (value) => !hasControlChars(value),
    "Remove unsupported control characters",
  )
  .refine((value) => !containsUnsafeMarkup(value), UNSAFE_MARKUP_MESSAGE)
  .transform(normalizeLineEndings);

const stepSchema = z
  .string()
  .max(
    MAX_STEP_LENGTH,
    `Each setup step must be under ${MAX_STEP_LENGTH} characters`,
  )
  .refine(
    (value) => !hasControlChars(value),
    "Remove unsupported control characters",
  )
  .refine((value) => !containsUnsafeMarkup(value), UNSAFE_MARKUP_MESSAGE)
  .transform((value) => normalizeLineEndings(value).trim());

const setupStepsSchema = z
  .union([
    z
      .string()
      .max(
        MAX_SECTION_LENGTH,
        `Setup steps must be under ${MAX_SECTION_LENGTH} characters`,
      ),
    z
      .array(z.string())
      .max(MAX_STEPS, `At most ${MAX_STEPS} setup steps are allowed`),
  ])
  .transform((value) =>
    typeof value === "string" ? value.split(/\r?\n/) : value,
  )
  .pipe(z.array(stepSchema))
  .transform((steps) => steps.filter((step) => step.length > 0));

const exampleLanguageSchema = z
  .string()
  .trim()
  .max(20, "Example language must be under 20 characters")
  .regex(
    /^[A-Za-z0-9+#._-]*$/,
    "Example language may only contain letters, digits and + # . _ -",
  )
  .transform((value) => value.toLowerCase());

const exampleCodeSchema = z
  .string()
  .max(
    MAX_EXAMPLE_LENGTH,
    `Examples must be under ${MAX_EXAMPLE_LENGTH} characters`,
  )
  .refine(
    (value) => !hasControlChars(value),
    "Remove unsupported control characters",
  )
  .transform(normalizeLineEndings)
  .refine((value) => value.trim().length > 0, "Example code cannot be empty");

const exampleSchema = z
  .object({
    language: exampleLanguageSchema.default(""),
    format: z.enum(["text", "json"]).optional(),
    code: exampleCodeSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.format === "json" || value.language === "json") {
      try {
        JSON.parse(value.code);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["code"],
          message: "Example code must be valid JSON when format is json",
        });
      }
    }
  });

/** What a caller submits. Unknown fields are rejected. */
export const snippetDocumentationInputSchema = z
  .object({
    overview: sectionSchema.optional(),
    purpose: sectionSchema.optional(),
    compatibility: sectionSchema.optional(),
    prerequisites: sectionSchema.optional(),
    runtimeRequirements: sectionSchema.optional(),
    environmentConfiguration: sectionSchema.optional(),
    setupSteps: setupStepsSchema.optional(),
    executionInstructions: sectionSchema.optional(),
    inputExample: exampleSchema.optional(),
    outputExample: exampleSchema.optional(),
    usageExamples: sectionSchema.optional(),
    usageInstructions: sectionSchema.optional(),
    limitations: sectionSchema.optional(),
    bestPractices: sectionSchema.optional(),
    troubleshooting: sectionSchema.optional(),
    notes: sectionSchema.optional(),
  })
  .strict()
  .transform(normalizeSnippetDocumentation)
  .refine((value) => !isSnippetDocumentationEmpty(value), {
    message:
      "Add at least one documentation section. To remove all documentation, delete it instead.",
  })
  .refine((value) => totalDocumentationLength(value) <= MAX_DOCUMENT_LENGTH, {
    message: `Documentation must be under ${MAX_DOCUMENT_LENGTH} characters in total`,
  });

/** Drop blank sections and examples so storage and rendering agree on "empty". */
export function normalizeSnippetDocumentation(
  value: Partial<SnippetDocumentation>,
): SnippetDocumentation {
  const out: SnippetDocumentation = {};

  for (const { key } of CORE_DOCUMENTATION_SECTIONS) {
    const text = value[key];
    if (typeof text === "string" && text.trim()) out[key] = text;
  }
  for (const { key } of STRUCTURED_DOCUMENTATION_SECTIONS) {
    const text = value[key];
    if (typeof text === "string" && text.trim()) out[key] = text;
  }

  if (Array.isArray(value.setupSteps)) {
    const steps = value.setupSteps
      .filter((step): step is string => typeof step === "string")
      .map((step) => step.trim())
      .filter((step) => step.length > 0);
    if (steps.length) out.setupSteps = steps;
  }

  for (const key of ["inputExample", "outputExample"] as const) {
    const example = value[key];
    if (example && typeof example.code === "string" && example.code.trim()) {
      out[key] = {
        language: typeof example.language === "string" ? example.language : "",
        ...(example.format ? { format: example.format } : {}),
        code: example.code,
      };
    }
  }

  return out;
}

export function isSnippetDocumentationEmpty(
  value: SnippetDocumentation | null | undefined,
): boolean {
  if (!value) return true;
  const hasProse =
    CORE_DOCUMENTATION_SECTIONS.some(({ key }) => !!value[key]?.trim()) ||
    STRUCTURED_DOCUMENTATION_SECTIONS.some(({ key }) => !!value[key]?.trim());
  const hasSteps =
    Array.isArray(value.setupSteps) && value.setupSteps.some((s) => s.trim());
  const hasExamples =
    !!value.inputExample?.code?.trim() || !!value.outputExample?.code?.trim();
  return !hasProse && !hasSteps && !hasExamples;
}

export function totalDocumentationLength(value: SnippetDocumentation): number {
  let total = 0;
  for (const { key } of CORE_DOCUMENTATION_SECTIONS) {
    total += value[key]?.length ?? 0;
  }
  for (const { key } of STRUCTURED_DOCUMENTATION_SECTIONS) {
    total += value[key]?.length ?? 0;
  }
  for (const step of value.setupSteps ?? []) {
    total += step.length;
  }
  total += value.inputExample?.code.length ?? 0;
  total += value.outputExample?.code.length ?? 0;
  return total;
}

/** Field-level validation messages, keyed by section, for API clients. */
export function documentationValidationErrors(
  error: z.ZodError,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        if (!errors[key]) errors[key] = `Unsupported field: ${key}`;
      }
      continue;
    }
    const key = issue.path.length ? String(issue.path[0]) : "form";
    if (!errors[key]) errors[key] = issue.message;
  }
  return errors;
}

export interface DocumentationValidationDetail {
  field: string;
  message: string;
}

/** Consistent 400 body matching the project's validation error format. */
export function documentationValidationBody(error: z.ZodError): {
  error: "Validation failed";
  message: string;
  fields: Record<string, string>;
  details: DocumentationValidationDetail[];
} {
  const fields = documentationValidationErrors(error);
  const details = Object.entries(fields).map(([field, message]) => ({
    field,
    message,
  }));
  return {
    error: "Validation failed",
    message: details[0]?.message ?? "Request validation failed",
    fields,
    details,
  };
}
