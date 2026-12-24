/**
 * Repository tests for snippet_documentation.
 *
 * The neon() SQL client is mocked at the driver boundary: each test inspects
 * the tagged-template SQL and bound values sent to Postgres, verifying
 * mapping, conflict handling and optimistic concurrency guards.
 */

jest.mock("@neondatabase/serverless", () => ({
  neon: jest.fn(() => sqlTag),
}));

import {
  SnippetDocumentationRepository,
  rowToDocumentationRecord,
  type SnippetDocumentationRow,
} from "./snippet-documentation.repository";

const sqlTag = jest.fn();

function sqlText(callIndex: number): string {
  const [strings] = sqlTag.mock.calls[callIndex] as [TemplateStringsArray];
  return strings.join("");
}

function boundValues(callIndex: number): unknown[] {
  const call = sqlTag.mock.calls[callIndex] as unknown[];
  return call.slice(1);
}

const SNIPPET_ID = "11111111-1111-4111-8111-111111111111";

function makeRow(
  overrides: Partial<SnippetDocumentationRow> = {},
): SnippetDocumentationRow {
  return {
    id: "doc-1",
    snippet_id: SNIPPET_ID,
    overview: "Overview text",
    prerequisites: "Prerequisites text",
    setup_steps: ["Step one", "Step two"],
    input_example: { language: "json", format: "json", code: '{"a":1}' },
    output_example: { language: "text", code: "ok" },
    usage_instructions: "Usage text",
    notes: "Notes text",
    sections: {
      purpose: "Purpose text",
      troubleshooting: "Troubleshooting text",
    },
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-02T10:00:00.000Z",
    ...overrides,
  };
}

describe("rowToDocumentationRecord", () => {
  it("maps columns, JSONB sections and examples into the API record", () => {
    const record = rowToDocumentationRecord(makeRow());

    expect(record).toEqual({
      id: "doc-1",
      snippetId: SNIPPET_ID,
      overview: "Overview text",
      purpose: "Purpose text",
      prerequisites: "Prerequisites text",
      setupSteps: ["Step one", "Step two"],
      inputExample: { language: "json", format: "json", code: '{"a":1}' },
      outputExample: { language: "text", code: "ok" },
      usageInstructions: "Usage text",
      troubleshooting: "Troubleshooting text",
      notes: "Notes text",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
  });

  it("reads JSONB columns stored as strings", () => {
    const record = rowToDocumentationRecord(
      makeRow({
        setup_steps: '["A","B"]',
        input_example: '{"language":"json","code":"{}"}',
        sections: '{"purpose":"P"}',
      }),
    );

    expect(record.setupSteps).toEqual(["A", "B"]);
    expect(record.inputExample).toEqual({ language: "json", code: "{}" });
    expect(record.purpose).toBe("P");
  });

  it("tolerates malformed or missing stored values without crashing", () => {
    const record = rowToDocumentationRecord(
      makeRow({
        overview: null,
        prerequisites: null,
        usage_instructions: null,
        notes: null,
        setup_steps: "not json",
        input_example: { nope: true },
        output_example: "{bad",
        sections: "also bad",
      }),
    );

    expect(record.id).toBe("doc-1");
    expect(record.setupSteps).toBeUndefined();
    expect(record.inputExample).toBeUndefined();
    expect(record.outputExample).toBeUndefined();
    expect(record.purpose).toBeUndefined();
    expect(record.overview).toBeUndefined();
  });

  it("converts Date timestamps to ISO strings", () => {
    const created = new Date("2026-01-01T00:00:00.000Z");
    const updated = new Date("2026-01-02T00:00:00.000Z");
    const record = rowToDocumentationRecord(
      makeRow({ created_at: created, updated_at: updated }),
    );
    expect(record.createdAt).toBe(created.toISOString());
    expect(record.updatedAt).toBe(updated.toISOString());
  });
});

describe("SnippetDocumentationRepository", () => {
  let repository: SnippetDocumentationRepository;

  beforeEach(() => {
    sqlTag.mockReset();
    repository = new SnippetDocumentationRepository();
  });

  describe("findBySnippetId", () => {
    it("returns the mapped record for a snippet", async () => {
      sqlTag.mockResolvedValueOnce([makeRow()]);

      const record = await repository.findBySnippetId(SNIPPET_ID);

      expect(sqlText(0)).toContain("SELECT * FROM snippet_documentation");
      expect(sqlText(0)).toContain("WHERE snippet_id =");
      expect(boundValues(0)).toEqual([SNIPPET_ID]);
      expect(record?.id).toBe("doc-1");
    });

    it("returns null when the snippet has no documentation", async () => {
      sqlTag.mockResolvedValueOnce([]);
      await expect(repository.findBySnippetId(SNIPPET_ID)).resolves.toBeNull();
    });
  });

  describe("create", () => {
    it("inserts normalized documentation and returns the created record", async () => {
      sqlTag.mockResolvedValueOnce([makeRow()]);

      const record = await repository.create(SNIPPET_ID, {
        overview: "Overview text",
        setupSteps: ["Install", "Run"],
        inputExample: { language: "json", code: '{"a":1}' },
        purpose: "Purpose text",
      });

      expect(sqlText(0)).toContain("INSERT INTO snippet_documentation");
      expect(sqlText(0)).toContain("ON CONFLICT (snippet_id) DO NOTHING");
      const values = boundValues(0);
      expect(values).toContain(SNIPPET_ID);
      expect(values).toContain("Overview text");
      expect(values).toContain('["Install","Run"]');
      expect(values).toContain('{"language":"json","code":"{\\"a\\":1}"}');
      expect(values).toContain('{"purpose":"Purpose text"}');
      expect(record?.snippetId).toBe(SNIPPET_ID);
    });

    it("returns null when documentation already exists (conflict)", async () => {
      sqlTag.mockResolvedValueOnce([]);
      const created = await repository.create(SNIPPET_ID, { overview: "x" });
      expect(created).toBeNull();
    });

    it("stores null for missing examples", async () => {
      sqlTag.mockResolvedValueOnce([
        makeRow({ input_example: null, output_example: null }),
      ]);
      await repository.create(SNIPPET_ID, { overview: "x" });
      const values = boundValues(0);
      expect(values.filter((value) => value === null).length).toBe(2);
    });
  });

  describe("update", () => {
    it("updates the row by snippet id and returns the mapped record", async () => {
      sqlTag.mockResolvedValueOnce([makeRow({ overview: "New overview" })]);

      const record = await repository.update(SNIPPET_ID, {
        overview: "New overview",
      });

      expect(sqlText(0)).toContain("UPDATE snippet_documentation");
      expect(sqlText(0)).toContain("WHERE snippet_id =");
      expect(record?.overview).toBe("New overview");
    });

    it("applies the optimistic concurrency cutoff in SQL", async () => {
      const cutoff = new Date("2026-12-02T10:00:00.000Z");
      sqlTag.mockResolvedValueOnce([makeRow()]);

      await repository.update(SNIPPET_ID, { overview: "x" }, cutoff);

      expect(sqlText(0)).toContain("updated_at <=");
      expect(boundValues(0)).toContain(cutoff.toISOString());
    });

    it("returns null when the row is missing or changed after the cutoff", async () => {
      sqlTag.mockResolvedValueOnce([]);
      await expect(
        repository.update(SNIPPET_ID, { overview: "x" }),
      ).resolves.toBeNull();
    });
  });

  describe("deleteBySnippetId", () => {
    it("deletes and returns the removed record", async () => {
      sqlTag.mockResolvedValueOnce([makeRow()]);
      const deleted = await repository.deleteBySnippetId(SNIPPET_ID);
      expect(sqlText(0)).toContain("DELETE FROM snippet_documentation");
      expect(deleted?.id).toBe("doc-1");
    });

    it("applies the optimistic concurrency cutoff and returns null when nothing matched", async () => {
      const cutoff = new Date("2026-12-02T10:00:00.000Z");
      sqlTag.mockResolvedValueOnce([]);
      const deleted = await repository.deleteBySnippetId(SNIPPET_ID, cutoff);
      expect(sqlText(0)).toContain("updated_at <=");
      expect(boundValues(0)).toContain(cutoff.toISOString());
      expect(deleted).toBeNull();
    });
  });
});
