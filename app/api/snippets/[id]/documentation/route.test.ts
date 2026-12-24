/**
 * Tests for /api/snippets/[id]/documentation — GET, POST, PUT, DELETE.
 *
 * An in-memory documentation store backs the mocked repository so the tests
 * verify real persistence across consecutive requests, not only status codes.
 * Authorization uses a mocked verified JWT/session (verifyAuthentication);
 * the unauthenticated x-wallet-address header is rejected.
 */

jest.mock("next/server", () => ({
  NextRequest: class MockNextRequest {
    public headers: Headers;
    private _body: string | null;
    public url: string;
    constructor(
      input: string | URL,
      init?: { headers?: Headers; body?: string },
    ) {
      this.url = typeof input === "string" ? input : input.toString();
      this.headers = init?.headers ?? new Headers();
      this._body = init?.body ?? null;
    }
    async json() {
      if (this._body === null) throw new Error("no body");
      return JSON.parse(this._body);
    }
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const mockSnippetFindById = jest.fn();
const mockIsSharedWith = jest.fn();
jest.mock("../../snippet.repository", () => ({
  SnippetRepository: jest.fn().mockImplementation(() => ({
    findById: (...args: unknown[]) => mockSnippetFindById(...args),
    isSharedWith: (...args: unknown[]) => mockIsSharedWith(...args),
  })),
}));

const mockFindBySnippetId = jest.fn();
const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();
jest.mock("@/lib/snippet-documentation.repository", () => ({
  SnippetDocumentationRepository: jest.fn().mockImplementation(() => ({
    findBySnippetId: (...args: unknown[]) => mockFindBySnippetId(...args),
    create: (...args: unknown[]) => mockCreate(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
    deleteBySnippetId: (...args: unknown[]) => mockDelete(...args),
  })),
}));

jest.mock("@/lib/permissions.service", () => ({
  canEdit: jest.fn(),
  canView: jest.fn(),
}));
jest.mock("@/lib/auth-middleware", () => ({ verifyAuthentication: jest.fn() }));
jest.mock("@/lib/activity-logger", () => ({
  appendActivityLog: jest.fn().mockResolvedValue(undefined),
  extractIp: jest.fn().mockReturnValue("127.0.0.1"),
  extractUserAgent: jest.fn().mockReturnValue("test-agent"),
}));

import { NextRequest } from "next/server";
import { GET, POST, PUT, DELETE } from "./route";
import { canEdit, canView } from "@/lib/permissions.service";
import { verifyAuthentication } from "@/lib/auth-middleware";
import { appendActivityLog } from "@/lib/activity-logger";

const SNIPPET_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SNIPPET_ID = "22222222-2222-4222-8222-222222222222";
const OWNER = "GOWNER" + "A".repeat(50);
const COLLABORATOR = "GCOLLAB" + "B".repeat(49);
const VIEWER = "GVIEWER" + "C".repeat(49);
const STRANGER = "GSTRANGE" + "D".repeat(48);

const doc = {
  overview: "Exports CSV rows from a snippet.",
  prerequisites: "- Node.js 20+",
  setupSteps: "Install dependencies\nRun the example",
  inputExample: { language: "json", format: "json", code: '{"rows":[]}' },
  outputExample: { language: "text", code: "a,b" },
  usageInstructions: "Call exportCsv after install.",
  notes: "Markdown is stored as text.",
};

// In-memory persistence backing the mocked repository.
const mockStore = new Map<string, any>();
const mockClock = { value: 0 };

function resetStore() {
  mockStore.clear();
  mockClock.value = 0;

  mockFindBySnippetId.mockImplementation(
    async (id: string) => mockStore.get(id) ?? null,
  );
  mockCreate.mockImplementation(
    async (id: string, document: Record<string, unknown>) => {
      if (mockStore.has(id)) return null;
      const timestamp = new Date(
        Date.UTC(2026, 11, 1, 0, 0, mockClock.value++),
      ).toISOString();
      const record = {
        id: `doc-${mockStore.size + 1}`,
        snippetId: id,
        ...document,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      mockStore.set(id, record);
      return record;
    },
  );
  mockUpdate.mockImplementation(
    async (id: string, document: Record<string, unknown>, cutoff?: Date) => {
      const current = mockStore.get(id);
      if (!current) return null;
      if (cutoff && new Date(current.updatedAt).getTime() > cutoff.getTime())
        return null;
      const timestamp = new Date(
        Date.UTC(2026, 11, 1, 0, 0, mockClock.value++),
      ).toISOString();
      const record = {
        id: current.id,
        snippetId: id,
        ...document,
        createdAt: current.createdAt,
        updatedAt: timestamp,
      };
      mockStore.set(id, record);
      return record;
    },
  );
  mockDelete.mockImplementation(async (id: string, cutoff?: Date) => {
    const current = mockStore.get(id);
    if (!current) return null;
    if (cutoff && new Date(current.updatedAt).getTime() > cutoff.getTime())
      return null;
    mockStore.delete(id);
    return current;
  });
}

function req(
  method: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
) {
  return new NextRequest(
    `http://localhost/api/snippets/${SNIPPET_ID}/documentation`,
    {
      headers: new Headers(opts.headers ?? {}),
      body:
        opts.body === undefined
          ? undefined
          : typeof opts.body === "string"
            ? opts.body
            : JSON.stringify(opts.body),
    } as never,
  ) as unknown as Parameters<typeof POST>[0];
}

const params = (id = SNIPPET_ID) => ({ params: Promise.resolve({ id }) });

const signInAs = (wallet: string | null) =>
  (verifyAuthentication as jest.Mock).mockResolvedValue(
    wallet ? { walletAddress: wallet } : null,
  );

let consoleSpy: jest.SpyInstance;

beforeAll(() => {
  consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => {
  consoleSpy.mockRestore();
});

beforeEach(() => {
  jest.clearAllMocks();
  resetStore();
  (verifyAuthentication as jest.Mock).mockResolvedValue(null);
  (canEdit as jest.Mock).mockImplementation(
    async (_id: string, wallet: string) =>
      wallet === OWNER || wallet === COLLABORATOR,
  );
  (canView as jest.Mock).mockImplementation(
    async (_id: string, wallet: string) =>
      wallet === OWNER || wallet === COLLABORATOR || wallet === VIEWER,
  );
  mockSnippetFindById.mockImplementation(async (id: string) =>
    id === SNIPPET_ID
      ? { id: SNIPPET_ID, owner_wallet_address: OWNER, visibility: "public" }
      : id === OTHER_SNIPPET_ID
        ? {
            id: OTHER_SNIPPET_ID,
            owner_wallet_address: OWNER,
            visibility: "public",
          }
        : null,
  );
  mockIsSharedWith.mockResolvedValue(false);
});

describe("CRUD operations", () => {
  it("creates documentation for an existing snippet and persists it", async () => {
    signInAs(OWNER);

    const createRes = await POST(req("POST", { body: doc }), params());
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.documentation).toMatchObject({
      snippetId: SNIPPET_ID,
      overview: doc.overview,
      prerequisites: doc.prerequisites,
      setupSteps: ["Install dependencies", "Run the example"],
      inputExample: doc.inputExample,
      outputExample: doc.outputExample,
      usageInstructions: doc.usageInstructions,
      notes: doc.notes,
    });
    expect(typeof created.documentation.id).toBe("string");
    expect(typeof created.documentation.createdAt).toBe("string");
    expect(typeof created.documentation.updatedAt).toBe("string");

    // Consecutive GET sees the persisted document.
    const getRes = await GET(req("GET"), params());
    expect(getRes.status).toBe(200);
    const fetched = await getRes.json();
    expect(fetched.documentation).toEqual(created.documentation);
  });

  it("returns an empty-state response when a snippet has no documentation", async () => {
    const res = await GET(req("GET"), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ documentation: null });
  });

  it("updates existing documentation and reflects the change immediately", async () => {
    signInAs(OWNER);
    const created = await (
      await POST(req("POST", { body: doc }), params())
    ).json();

    const updateRes = await PUT(
      req("PUT", {
        body: { overview: "Updated overview only", notes: "New notes" },
      }),
      params(),
    );
    expect(updateRes.status).toBe(200);
    const updated = await updateRes.json();
    expect(updated.documentation.id).toBe(created.documentation.id);
    expect(updated.documentation.overview).toBe("Updated overview only");
    expect(updated.documentation.notes).toBe("New notes");
    // Full replacement: removed sections stay removed.
    expect(updated.documentation.prerequisites).toBeUndefined();
    expect(updated.documentation.setupSteps).toBeUndefined();

    const fetched = await (await GET(req("GET"), params())).json();
    expect(fetched.documentation.overview).toBe("Updated overview only");
    expect(fetched.documentation.prerequisites).toBeUndefined();
  });

  it("returns 404 when updating documentation that does not exist", async () => {
    signInAs(OWNER);
    const res = await PUT(req("PUT", { body: { overview: "x" } }), params());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Documentation not found");
  });

  it("deletes documentation without touching the snippet", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());

    const deleteRes = await DELETE(req("DELETE"), params());
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({
      documentation: null,
      deleted: true,
    });

    const fetched = await (await GET(req("GET"), params())).json();
    expect(fetched.documentation).toBeNull();
    // Snippet still exists for other requests.
    expect(mockSnippetFindById).toHaveBeenCalledWith(SNIPPET_ID);
  });

  it("returns 404 when deleting documentation that does not exist", async () => {
    signInAs(OWNER);
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Documentation not found");
  });

  it("returns 409 when creating documentation that already exists", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());

    const res = await POST(
      req("POST", { body: { overview: "second" } }),
      params(),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Conflict");
    expect(mockStore.size).toBe(1);
  });

  it("returns 409 when a concurrent create wins the race", async () => {
    signInAs(OWNER);
    mockCreate.mockResolvedValueOnce(null);
    const res = await POST(req("POST", { body: doc }), params());
    expect(res.status).toBe(409);
    expect(appendActivityLog).not.toHaveBeenCalled();
  });

  it("keeps documentation associated with the correct snippet", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());

    const other = await GET(req("GET"), params(OTHER_SNIPPET_ID));
    expect(other.status).toBe(200);
    expect(await other.json()).toEqual({ documentation: null });

    const own = await (await GET(req("GET"), params())).json();
    expect(own.documentation.snippetId).toBe(SNIPPET_ID);
  });

  it("returns a consistent response structure on success", async () => {
    signInAs(OWNER);
    const created = await POST(req("POST", { body: doc }), params());
    const createdBody = await created.json();
    expect(Object.keys(createdBody)).toEqual(["documentation"]);

    const fetchedBody = await (await GET(req("GET"), params())).json();
    expect(fetchedBody.documentation.id).toBe(createdBody.documentation.id);

    const updatedBody = await (
      await PUT(req("PUT", { body: { notes: "n" } }), params())
    ).json();
    expect(updatedBody.documentation.notes).toBe("n");

    const deletedBody = await (await DELETE(req("DELETE"), params())).json();
    expect(deletedBody).toEqual({ documentation: null, deleted: true });
  });
});

describe("authorization", () => {
  it("lets the owner create, update and delete", async () => {
    signInAs(OWNER);
    expect((await POST(req("POST", { body: doc }), params())).status).toBe(201);
    expect(
      (await PUT(req("PUT", { body: { notes: "owner edit" } }), params()))
        .status,
    ).toBe(200);
    expect((await DELETE(req("DELETE"), params())).status).toBe(200);
  });

  it("lets a collaborator with edit permission create, update and delete", async () => {
    signInAs(COLLABORATOR);
    expect((await POST(req("POST", { body: doc }), params())).status).toBe(201);
    expect(
      (await PUT(req("PUT", { body: { notes: "collab edit" } }), params()))
        .status,
    ).toBe(200);
    expect((await DELETE(req("DELETE"), params())).status).toBe(200);
  });

  it("refuses a signed-in user without edit access on every write", async () => {
    signInAs(STRANGER);
    expect((await POST(req("POST", { body: doc }), params())).status).toBe(403);
    expect(
      (await PUT(req("PUT", { body: { overview: "x" } }), params())).status,
    ).toBe(403);
    expect((await DELETE(req("DELETE"), params())).status).toBe(403);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(appendActivityLog).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated write and ignores a spoofed x-wallet-address header", async () => {
    signInAs(null);
    const headers = { "x-wallet-address": OWNER };

    expect(
      (await POST(req("POST", { body: doc, headers }), params())).status,
    ).toBe(401);
    expect(
      (await PUT(req("PUT", { body: doc, headers }), params())).status,
    ).toBe(401);
    expect((await DELETE(req("DELETE", { headers }), params())).status).toBe(
      401,
    );
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("refuses a JWT whose wallet is not a Stellar account", async () => {
    (verifyAuthentication as jest.Mock).mockResolvedValue({
      walletAddress: "not-a-wallet",
    });
    expect((await POST(req("POST", { body: doc }), params())).status).toBe(401);
  });

  describe("GET visibility", () => {
    beforeEach(() => {
      mockStore.set(SNIPPET_ID, {
        id: "doc-1",
        snippetId: SNIPPET_ID,
        overview: "Private overview",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      });
    });

    it("allows anonymous read of a public snippet", async () => {
      const res = await GET(req("GET"), params());
      expect(res.status).toBe(200);
      expect((await res.json()).documentation.overview).toBe(
        "Private overview",
      );
    });

    it("refuses anonymous read of a private snippet", async () => {
      mockSnippetFindById.mockResolvedValueOnce({
        id: SNIPPET_ID,
        owner_wallet_address: OWNER,
        visibility: "private",
      });
      const res = await GET(req("GET"), params());
      expect(res.status).toBe(401);
      expect(mockFindBySnippetId).not.toHaveBeenCalled();
    });

    it("refuses a signed-in stranger on a private snippet", async () => {
      signInAs(STRANGER);
      mockSnippetFindById.mockResolvedValueOnce({
        id: SNIPPET_ID,
        owner_wallet_address: OWNER,
        visibility: "private",
      });
      const res = await GET(req("GET"), params());
      expect(res.status).toBe(403);
    });

    it("allows the owner and a user with view permission on a private snippet", async () => {
      mockSnippetFindById.mockResolvedValue({
        id: SNIPPET_ID,
        owner_wallet_address: OWNER,
        visibility: "private",
      });

      signInAs(OWNER);
      expect((await GET(req("GET"), params())).status).toBe(200);

      signInAs(VIEWER);
      expect((await GET(req("GET"), params())).status).toBe(200);
    });

    it("allows a shared user on a shared snippet", async () => {
      mockSnippetFindById.mockResolvedValueOnce({
        id: SNIPPET_ID,
        owner_wallet_address: OWNER,
        visibility: "shared",
      });
      (canView as jest.Mock).mockResolvedValueOnce(false);
      mockIsSharedWith.mockResolvedValueOnce(true);
      signInAs(STRANGER);

      const res = await GET(req("GET"), params());
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        documentation: { overview: "Private overview" },
      });
    });
  });
});

describe("validation and security", () => {
  it.each([
    ["an embedded script", { overview: "<script>alert(1)</script>" }],
    ["an event handler in HTML", { notes: '<img src="x" onerror="alert(1)">' }],
    [
      "a javascript: link",
      { usageInstructions: "[click](javascript:alert(1))" },
    ],
    [
      "an invalid JSON example",
      { inputExample: { language: "json", code: "{not json" } },
    ],
    ["an unsupported field", { overview: "ok", ownerWalletAddress: OWNER }],
    ["an empty submission", {}],
    ["only blank sections", { overview: "   ", notes: "\n" }],
    ["an oversized section", { overview: "x".repeat(5001) }],
    ["an oversized example", { outputExample: { code: "x".repeat(5001) } }],
  ])("returns 400 for %s and does not persist it", async (_label, body) => {
    signInAs(OWNER);
    const res = await POST(req("POST", { body }), params());

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("Validation failed");
    expect(Array.isArray(json.details)).toBe(true);
    expect(Object.keys(json.fields).length).toBeGreaterThan(0);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(appendActivityLog).not.toHaveBeenCalled();
  });

  it("returns 400 for a body that is not JSON", async () => {
    signInAs(OWNER);
    const res = await POST(req("POST", { body: "{not json" }), params());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Validation failed");
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for a non-object JSON body", async () => {
    signInAs(OWNER);
    const res = await POST(
      req("POST", { body: ["not", "an", "object"] }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid content on update and leaves the stored document unchanged", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());

    const res = await PUT(
      req("PUT", { body: { overview: "<iframe src=x></iframe>" } }),
      params(),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Validation failed");
    expect(mockStore.get(SNIPPET_ID).overview).toBe(doc.overview);
  });

  it("accepts a valid JSON example and returns code examples as text content", async () => {
    signInAs(OWNER);
    const res = await POST(
      req("POST", {
        body: {
          inputExample: { language: "json", format: "json", code: '{"a":1}' },
          outputExample: {
            language: "html",
            code: "<script>alert(1)</script>",
          },
        },
      }),
      params(),
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.documentation.inputExample.code).toBe('{"a":1}');
    expect(json.documentation.outputExample.code).toBe(
      "<script>alert(1)</script>",
    );
  });

  it("does not leak internal error details on unexpected failures", async () => {
    signInAs(OWNER);
    mockCreate.mockRejectedValueOnce(
      new Error("connection refused: secret-host"),
    );
    const res = await POST(req("POST", { body: doc }), params());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain(
      "connection refused",
    );
  });
});

describe("reliability", () => {
  it("returns 404 for a missing snippet on every endpoint", async () => {
    signInAs(OWNER);
    const missing = "99999999-9999-4999-8999-999999999999";

    expect((await GET(req("GET"), params(missing))).status).toBe(404);
    expect(
      (await POST(req("POST", { body: doc }), params(missing))).status,
    ).toBe(404);
    expect((await PUT(req("PUT", { body: doc }), params(missing))).status).toBe(
      404,
    );
    expect((await DELETE(req("DELETE"), params(missing))).status).toBe(404);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("returns 404 for a malformed snippet id without querying", async () => {
    signInAs(OWNER);
    expect((await GET(req("GET"), params("not-a-uuid"))).status).toBe(404);
    expect(
      (await POST(req("POST", { body: doc }), params("not-a-uuid"))).status,
    ).toBe(404);
    expect(mockSnippetFindById).not.toHaveBeenCalled();
  });

  it("rejects a stale If-Unmodified-Since update with 409 and keeps the stored document", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());
    const storedBefore = mockStore.get(SNIPPET_ID);

    const res = await PUT(
      req("PUT", {
        body: { overview: "stale write" },
        headers: { "If-Unmodified-Since": "2000-01-01T00:00:00.000Z" },
      }),
      params(),
    );

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Conflict");
    expect(mockStore.get(SNIPPET_ID).overview).toBe(storedBefore.overview);
  });

  it("accepts an If-Unmodified-Since update when nothing changed since the cutoff", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());

    const res = await PUT(
      req("PUT", {
        body: { overview: "fresh write" },
        headers: { "If-Unmodified-Since": "2030-01-01T00:00:00.000Z" },
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).documentation.overview).toBe("fresh write");
  });

  it("returns 409 when another write wins the race during update", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());
    (appendActivityLog as jest.Mock).mockClear();
    mockUpdate.mockResolvedValueOnce(null);

    const res = await PUT(
      req("PUT", { body: { overview: "race loser" } }),
      params(),
    );
    expect(res.status).toBe(409);
    expect(appendActivityLog).not.toHaveBeenCalled();
  });

  it("returns 404 when documentation disappears before the update is persisted", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());
    mockUpdate.mockImplementationOnce(async () => {
      mockStore.delete(SNIPPET_ID);
      return null;
    });

    const res = await PUT(req("PUT", { body: { overview: "gone" } }), params());
    expect(res.status).toBe(404);
  });

  it("rejects a malformed If-Unmodified-Since header with 400", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());
    const res = await PUT(
      req("PUT", {
        body: { overview: "x" },
        headers: { "If-Unmodified-Since": "not-a-date" },
      }),
      params(),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Validation failed");
  });

  it("rejects a stale If-Unmodified-Since delete with 409", async () => {
    signInAs(OWNER);
    await POST(req("POST", { body: doc }), params());

    const res = await DELETE(
      req("DELETE", {
        headers: { "If-Unmodified-Since": "2000-01-01T00:00:00.000Z" },
      }),
      params(),
    );
    expect(res.status).toBe(409);
    expect(mockStore.has(SNIPPET_ID)).toBe(true);
  });

  it("returns 500 without details when retrieval fails", async () => {
    mockFindBySnippetId.mockRejectedValueOnce(new Error("database timeout"));
    const res = await GET(req("GET"), params());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("database timeout");
  });

  it("records audit logs for create, update and delete without exposing content", async () => {
    signInAs(OWNER);
    const secret = "Sensitive documentation body 42";
    const created = await (
      await POST(req("POST", { body: { overview: secret } }), params())
    ).json();

    expect(appendActivityLog).toHaveBeenCalledWith(
      "snippet.documentation_created",
      "snippet",
      expect.objectContaining({
        actorWallet: OWNER,
        resourceId: SNIPPET_ID,
        metadata: expect.objectContaining({
          documentationId: created.documentation.id,
          sections: ["overview"],
        }),
      }),
    );

    await PUT(
      req("PUT", { body: { overview: secret, notes: "more" } }),
      params(),
    );
    expect(appendActivityLog).toHaveBeenCalledWith(
      "snippet.documentation_updated",
      "snippet",
      expect.objectContaining({
        actorWallet: OWNER,
        resourceId: SNIPPET_ID,
        metadata: expect.objectContaining({
          documentationId: created.documentation.id,
          sections: ["overview", "notes"],
        }),
      }),
    );

    await DELETE(req("DELETE"), params());
    expect(appendActivityLog).toHaveBeenCalledWith(
      "snippet.documentation_deleted",
      "snippet",
      expect.objectContaining({
        actorWallet: OWNER,
        resourceId: SNIPPET_ID,
        metadata: { documentationId: created.documentation.id },
      }),
    );

    const logged = JSON.stringify((appendActivityLog as jest.Mock).mock.calls);
    expect(logged).not.toContain(secret);
  });
});
