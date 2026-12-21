import {
  MAX_DOCUMENT_LENGTH,
  MAX_EXAMPLE_LENGTH,
  MAX_SECTION_LENGTH,
  containsUnsafeMarkup,
  documentationValidationBody,
  documentationValidationErrors,
  isSnippetDocumentationEmpty,
  normalizeSnippetDocumentation,
  snippetDocumentationInputSchema,
  totalDocumentationLength,
} from "./snippet-documentation";

const full = {
  overview: "Exports CSV rows from a snippet.",
  purpose: "Use it to download analytics tables.",
  compatibility: "Node.js 20+, browser ES2022.",
  prerequisites: "- Node.js\n- csv package",
  runtimeRequirements: "Needs 256 MB RAM.",
  environmentConfiguration: "Set CSV_DELIMITER=;",
  setupSteps:
    "Install dependencies\nConfigure the delimiter\nImport the function",
  executionInstructions: "Call exportCsv(rows, headers).",
  inputExample: { language: "JSON", format: "json", code: '{ "rows": [] }' },
  outputExample: { language: "text", code: "a,b\n1,2" },
  usageExamples: "```ts\nexportCsv(rows, headers);\n```",
  usageInstructions: "Call the function after installing dependencies.",
  limitations: "Not for very large files.",
  bestPractices: "Stream rows when possible.",
  troubleshooting: "Check CSV_DELIMITER if columns merge.",
  notes: "Markdown is stored as text.",
} as const;

function errorsFor(input: unknown): Record<string, string> {
  const result = snippetDocumentationInputSchema.safeParse(input);
  expect(result.success).toBe(false);
  if (result.success) return {};
  return documentationValidationErrors(result.error);
}

describe("snippet documentation model", () => {
  describe("validation and normalization", () => {
    it("accepts a complete document and normalizes values", () => {
      const parsed = snippetDocumentationInputSchema.parse({
        ...full,
        overview: "Line one\r\nLine two   \r\n",
        inputExample: { ...full.inputExample, language: "JSON" },
      });

      expect(parsed.overview).toBe("Line one\nLine two");
      expect(parsed.purpose).toBe(full.purpose);
      expect(parsed.compatibility).toBe(full.compatibility);
      expect(parsed.prerequisites).toBe(full.prerequisites);
      expect(parsed.runtimeRequirements).toBe(full.runtimeRequirements);
      expect(parsed.environmentConfiguration).toBe(
        full.environmentConfiguration,
      );
      expect(parsed.setupSteps).toEqual([
        "Install dependencies",
        "Configure the delimiter",
        "Import the function",
      ]);
      expect(parsed.executionInstructions).toBe(full.executionInstructions);
      expect(parsed.inputExample).toEqual({
        language: "json",
        format: "json",
        code: '{ "rows": [] }',
      });
      expect(parsed.outputExample).toEqual({
        language: "text",
        code: "a,b\n1,2",
      });
      expect(parsed.usageExamples).toBe(full.usageExamples);
      expect(parsed.usageInstructions).toBe(full.usageInstructions);
      expect(parsed.limitations).toBe(full.limitations);
      expect(parsed.bestPractices).toBe(full.bestPractices);
      expect(parsed.troubleshooting).toBe(full.troubleshooting);
      expect(parsed.notes).toBe(full.notes);
    });

    it("accepts a single section on its own", () => {
      expect(
        snippetDocumentationInputSchema.parse({ notes: "Only notes" }),
      ).toEqual({
        notes: "Only notes",
      });
    });

    it("accepts setupSteps as an array and removes blank steps", () => {
      const parsed = snippetDocumentationInputSchema.parse({
        setupSteps: ["  step one  ", "", "step two"],
      });
      expect(parsed.setupSteps).toEqual(["step one", "step two"]);
    });

    it("drops blank sections", () => {
      const parsed = snippetDocumentationInputSchema.parse({
        overview: "Real text",
        notes: "   \n  ",
      });
      expect(parsed).toEqual({ overview: "Real text" });
    });

    it("rejects blank examples and empty examples", () => {
      expect(
        errorsFor({ overview: "ok", inputExample: { code: "   " } })
          .inputExample,
      ).toBeDefined();
      expect(
        errorsFor({
          overview: "ok",
          inputExample: { format: "json", code: "   " },
        }).inputExample,
      ).toBeDefined();
    });

    it("rejects an empty document", () => {
      expect(errorsFor({}).form).toMatch(/at least one documentation section/i);
      expect(errorsFor({ overview: "  ", notes: "\n" }).form).toMatch(
        /at least one documentation section/i,
      );
    });

    it("rejects unsupported fields", () => {
      const errors = errorsFor({
        overview: "ok",
        ownerWalletAddress: "GABC",
        code: "const a = 1;",
      });
      expect(errors.ownerWalletAddress).toMatch(/unsupported field/i);
      expect(errors.code).toMatch(/unsupported field/i);
    });

    it("rejects a non-object body schema", () => {
      expect(snippetDocumentationInputSchema.safeParse([]).success).toBe(false);
      expect(snippetDocumentationInputSchema.safeParse("text").success).toBe(
        false,
      );
    });

    it("enforces section, step and example size limits", () => {
      expect(
        errorsFor({ overview: "x".repeat(MAX_SECTION_LENGTH + 1) }).overview,
      ).toMatch(/under/);

      const step = "x".repeat(1001);
      expect(errorsFor({ setupSteps: [step] }).setupSteps).toBeDefined();

      const example = errorsFor({
        inputExample: { code: "x".repeat(MAX_EXAMPLE_LENGTH + 1) },
      });
      expect(example.inputExample).toBeDefined();
    });

    it("enforces the total documentation size limit", () => {
      const bigSections = {
        overview: "a".repeat(4900),
        purpose: "b".repeat(4900),
        compatibility: "c".repeat(4900),
        prerequisites: "d".repeat(4900),
        runtimeRequirements: "e".repeat(4900),
        notes: "f".repeat(4900),
      };
      expect(
        totalDocumentationLength(normalizeSnippetDocumentation(bigSections)),
      ).toBeGreaterThan(MAX_DOCUMENT_LENGTH);
      expect(errorsFor(bigSections).form).toMatch(/in total/i);
    });

    it("rejects control characters", () => {
      expect(errorsFor({ overview: "bad\u0000value" }).overview).toMatch(
        /control characters/i,
      );
    });

    it("rejects an invalid example language label", () => {
      expect(
        errorsFor({ inputExample: { language: "js script", code: "x" } })
          .inputExample,
      ).toBeDefined();
    });

    it("validates JSON examples when the format or language is json", () => {
      expect(
        errorsFor({ inputExample: { format: "json", code: "{not json" } })
          .inputExample,
      ).toBe("Example code must be valid JSON when format is json");
      expect(
        errorsFor({ outputExample: { language: "json", code: "{not json" } })
          .outputExample,
      ).toBe("Example code must be valid JSON when format is json");
      expect(
        snippetDocumentationInputSchema.parse({
          inputExample: { language: "json", code: '{"ok":true}' },
        }).inputExample,
      ).toEqual({ language: "json", code: '{"ok":true}' });
    });
  });

  describe("HTML and script sanitization", () => {
    it("rejects embedded script tags", () => {
      expect(containsUnsafeMarkup("<script>alert(1)</script>")).toBe(true);
      expect(
        errorsFor({ overview: "<script>alert(1)</script>" }).overview,
      ).toMatch(/unsafe html/i);
    });

    it("rejects unsafe HTML tags and event handlers", () => {
      expect(containsUnsafeMarkup('<img src="x" onerror="alert(1)">')).toBe(
        true,
      );
      expect(
        containsUnsafeMarkup('<iframe src="https://evil.test"></iframe>'),
      ).toBe(true);
      expect(containsUnsafeMarkup('<div onclick="alert(1)">x</div>')).toBe(
        true,
      );
      expect(
        errorsFor({ notes: '<img src="x" onerror="alert(1)">' }).notes,
      ).toMatch(/unsafe html/i);
    });

    it("rejects dangerous URL schemes in Markdown links", () => {
      expect(containsUnsafeMarkup("[click](javascript:alert(1))")).toBe(true);
      expect(containsUnsafeMarkup("[click](vbscript:msgbox(1))")).toBe(true);
      expect(
        containsUnsafeMarkup(
          "[click](data:text/html,<script>alert(1)</script>)",
        ),
      ).toBe(true);
      expect(
        errorsFor({ usageInstructions: "[click](javascript:alert(1))" })
          .usageInstructions,
      ).toMatch(/dangerous links/i);
    });

    it("allows ordinary Markdown and plain comparisons", () => {
      const safe = {
        overview:
          "Use **bold**, `inline code`, and [docs](https://example.com/docs).",
        notes: "Values must satisfy a < b and c > d. Use <value> placeholders.",
        usageExamples: "```ts\nconst x = '<value>';\n```",
      };
      expect(containsUnsafeMarkup(safe.overview)).toBe(false);
      expect(containsUnsafeMarkup(safe.notes)).toBe(false);
      expect(containsUnsafeMarkup(safe.usageExamples)).toBe(false);
      expect(() => snippetDocumentationInputSchema.parse(safe)).not.toThrow();
    });

    it("keeps code examples as plain text content, never executed", () => {
      const parsed = snippetDocumentationInputSchema.parse({
        outputExample: { language: "html", code: "<script>alert(1)</script>" },
      });
      expect(parsed.outputExample).toEqual({
        language: "html",
        code: "<script>alert(1)</script>",
      });
    });
  });

  describe("helpers", () => {
    it("detects empty normalized documents", () => {
      expect(isSnippetDocumentationEmpty(null)).toBe(true);
      expect(isSnippetDocumentationEmpty({})).toBe(true);
      expect(isSnippetDocumentationEmpty({ overview: "x" })).toBe(false);
      expect(isSnippetDocumentationEmpty({ setupSteps: ["x"] })).toBe(false);
    });

    it("returns a consistent validation body with fields and details", () => {
      const result = snippetDocumentationInputSchema.safeParse({
        overview: "x".repeat(5001),
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        const body = documentationValidationBody(result.error);
        expect(body.error).toBe("Validation failed");
        expect(typeof body.message).toBe("string");
        expect(Array.isArray(body.details)).toBe(true);
        expect(body.details[0].field).toBe("overview");
        expect(body.fields.overview).toBe(body.details[0].message);
      }
    });
  });
});
