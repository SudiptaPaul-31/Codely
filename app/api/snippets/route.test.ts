jest.mock("next/server", () => ({
  NextRequest: class MockNextRequest {
    public headers: Headers;
    public url: string;
    private rawBody: string | null;

    constructor(input: string | URL, init?: RequestInit & { headers: Headers }) {
      this.url = typeof input === "string" ? input : input.toString();
      this.headers = init?.headers ?? new Headers();
      this.rawBody = (init?.body as string | null) ?? null;
    }

    async json() {
      return JSON.parse(this.rawBody as string);
    }
  },
  NextResponse: {
    json: (body: any, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
      headers: new Headers({ "content-type": "application/json" }),
    }),
  },
}));

jest.mock("@/lib/rateLimiter", () => ({
  rateLimit: jest.fn(() => ({ allowed: true })),
}));

jest.mock("@/lib/activity-logger", () => ({
  appendActivityLog: jest.fn().mockResolvedValue(undefined),
  extractIp: jest.fn(() => "127.0.0.1"),
  extractUserAgent: jest.fn(() => null),
}));

jest.mock("@/lib/db", () => ({
  createTransaction: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/ipfs.service", () => ({
  IPFSService: {
    uploadToIPFS: jest.fn().mockResolvedValue("QmMockCID-route"),
  },
}));

jest.mock("./ownership.middleware", () => ({
  OwnershipMiddleware: {
    extractWalletAddress: jest.fn(),
  },
}));

jest.mock("./snippet.repository", () => ({
  SnippetRepository: jest.fn().mockImplementation(() => ({
    create: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    findAll: jest.fn(),
    search: jest.fn(),
  })),
}));

import { NextRequest } from "next/server";
import { POST } from "./route";
import { POST as bulkExport } from "./bulk/export/route";
import { POST as bulkMove } from "./bulk/move/route";
import { POST as bulkDelete } from "./bulk/delete/route";
import { SnippetRepository } from "./snippet.repository";
import { OwnershipMiddleware } from "./ownership.middleware";
import { createTransaction } from "@/lib/db";
import { appendActivityLog } from "@/lib/activity-logger";

const WALLET = "GCRKPWEEZPKBMQ7L3FAKKZL7TPJBKEHIWUBMN554ASGZKDJXJ7FCXRRU";

const validBody = {
  title: "My Snippet",
  description: "Does something useful",
  code: 'console.log("hi")',
  language: "typescript",
  tags: ["demo"],
};

// Captured after route module load (constructors run at import time).
const repositoryInstance = (SnippetRepository as unknown as jest.Mock).mock
  .results[0].value as { create: jest.Mock };

function makeRequest(body: unknown, wallet: string | null = WALLET): NextRequest {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (wallet) {
    headers.set("x-wallet-address", wallet);
  }
  const init: any = { method: "POST", headers, body: JSON.stringify(body) };
  return new (NextRequest as any)("http://localhost:3000/api/snippets", init);
}

let consoleSpy: jest.SpyInstance;
beforeAll(() => {
  consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  consoleSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => {
  consoleSpy.mockRestore();
});

beforeEach(() => {
  jest.clearAllMocks();
  (OwnershipMiddleware.extractWalletAddress as jest.Mock).mockResolvedValue(WALLET);
  repositoryInstance.create.mockResolvedValue({ id: "snippet-1", ...validBody });
});

describe("POST /api/snippets", () => {
  it("creates a snippet with valid data", async () => {
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.id).toBe("snippet-1");
    // The authenticated wallet is injected into the body by the route.
    expect(repositoryInstance.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ...validBody,
        ownerWalletAddress: WALLET,
        visibility: "private",
      }),
    );
    expect(createTransaction).toHaveBeenCalled();
  });

  it("creates a snippet with an explicit valid visibility", async () => {
    const res = await POST(makeRequest({ ...validBody, visibility: "public" }));
    expect(res.status).toBe(201);
    expect(repositoryInstance.create).toHaveBeenCalledWith(
      expect.objectContaining({ visibility: "public" }),
    );
  });

  it("returns 400 with the consistent error shape for a missing title", async () => {
    const rest = { ...validBody } as Record<string, unknown>;
    delete rest.title;
    const res = await POST(makeRequest(rest));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("Validation failed");
    expect(typeof json.message).toBe("string");
    expect(Array.isArray(json.details)).toBe(true);
    expect(json.details.some((d: any) => d.field === "title")).toBe(true);
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("returns 400 for an empty request body", async () => {
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("Validation failed");
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("returns 400 for a title below the 3-character minimum", async () => {
    const res = await POST(makeRequest({ ...validBody, title: "ab" }));
    expect(res.status).toBe(400);
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("returns 400 for an unsupported language", async () => {
    const res = await POST(makeRequest({ ...validBody, language: "cobol" }));
    expect(res.status).toBe(400);
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("returns 400 for empty or whitespace-only code", async () => {
    let res = await POST(makeRequest({ ...validBody, code: "" }));
    expect(res.status).toBe(400);
    res = await POST(makeRequest({ ...validBody, code: "   \n " }));
    expect(res.status).toBe(400);
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("returns 400 for oversized code", async () => {
    const res = await POST(makeRequest({ ...validBody, code: "x".repeat(10001) }));
    expect(res.status).toBe(400);
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("returns 400 for a wallet address with an invalid checksum", async () => {
    // No authenticated header, so the body's wallet address is validated as-is.
    (OwnershipMiddleware.extractWalletAddress as jest.Mock).mockResolvedValue(null);
    const badWallet = "G" + "A".repeat(55);
    const res = await POST(
      makeRequest({ ...validBody, ownerWalletAddress: badWallet }, null),
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.details.some((d: any) => d.field === "ownerWalletAddress")).toBe(true);
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid visibility", async () => {
    const res = await POST(makeRequest({ ...validBody, visibility: "friends" }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.details.some((d: any) => d.field === "visibility")).toBe(true);
    expect(repositoryInstance.create).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON bodies", async () => {
    const headers = new Headers({ "Content-Type": "application/json" });
    headers.set("x-wallet-address", WALLET);
    const init: any = { method: "POST", headers, body: "{invalid json" };
    const req = new (NextRequest as any)("http://localhost:3000/api/snippets", init);
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("does not leak internal details in validation errors", async () => {
    const res = await POST(makeRequest({ ...validBody, title: 123 }));
    const json = await res.json();
    const serialized = JSON.stringify(json);
    expect(serialized).not.toContain("stack");
    expect(serialized).not.toContain("node_modules");
  });
});

// ---------------------------------------------------------------------------
// Bulk snippet operations
// ---------------------------------------------------------------------------

const OTHER_WALLET = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

type BulkSnippet = {
  id: string;
  ownerWalletAddress: string;
  folderId: string | null;
  deletedAt?: Date | null;
  title?: string;
  code?: string;
  language?: string;
};

function makeBulkRequest(
  path: string,
  body: unknown,
  wallet: string | null = WALLET,
): NextRequest {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (wallet) {
    headers.set("x-wallet-address", wallet);
  }
  const init: any = { method: "POST", headers, body: JSON.stringify(body) };
  return new (NextRequest as any)(`http://localhost:3000${path}`, init);
}

function makeStore(initial: BulkSnippet[]) {
  const store = new Map<string, BulkSnippet>();
  for (const s of initial) {
    store.set(s.id, { ...s });
  }
  const repo = {
    findById: jest.fn(async (id: string) => {
      const found = store.get(id);
      return found ? { ...found } : null;
    }),
    update: jest.fn(async (id: string, patch: Partial<BulkSnippet>) => {
      const existing = store.get(id);
      if (!existing) return null;
      const next = { ...existing, ...patch };
      store.set(id, next);
      return { ...next };
    }),
    softDelete: jest.fn(async (id: string) => {
      const existing = store.get(id);
      if (!existing) return null;
      const next = { ...existing, deletedAt: new Date() };
      store.set(id, next);
      return { ...next };
    }),
  };
  return { store, repo };
}

function installRepo(repo: Record<string, jest.Mock>) {
  (SnippetRepository as unknown as jest.Mock).mockImplementation(() => repo);
}

describe("Bulk snippet operations", () => {
  const baseSnippets: BulkSnippet[] = [
    {
      id: "snippet_001",
      ownerWalletAddress: WALLET,
      folderId: null,
      title: "Owned One",
      code: "const a = 1;",
      language: "typescript",
    },
    {
      id: "snippet_002",
      ownerWalletAddress: OTHER_WALLET,
      folderId: null,
      title: "Secret Two",
      code: "const secret = true;",
      language: "typescript",
    },
    {
      id: "snippet_003",
      ownerWalletAddress: WALLET,
      folderId: "folder-a",
      title: "Owned Three",
      code: "const c = 3;",
      language: "javascript",
    },
  ];

  beforeEach(() => {
    (appendActivityLog as jest.Mock).mockClear();
  });

  describe("authentication", () => {
    it.each([
      ["export", bulkExport, "/api/snippets/bulk/export"],
      ["move", bulkMove, "/api/snippets/bulk/move"],
      ["delete", bulkDelete, "/api/snippets/bulk/delete"],
    ])("returns 401 for unauthenticated %s requests", async (_name, handler, path) => {
      (OwnershipMiddleware.extractWalletAddress as jest.Mock).mockResolvedValue(null);
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const res = await handler(
        makeBulkRequest(path, { snippetIds: ["snippet_001"] }, null),
      );
      expect(res.status).toBe(401);
      expect(repo.findById).not.toHaveBeenCalled();
    });
  });

  describe("payload validation", () => {
    it.each([
      ["empty array", { snippetIds: [] }],
      ["non-array", { snippetIds: "snippet_001" }],
      ["missing field", {}],
      ["invalid id type", { snippetIds: [123] }],
      ["too many ids", { snippetIds: Array.from({ length: 501 }, (_, i) => `s_${i}`) }],
    ])("returns 400 VALIDATION_ERROR for %s", async (_label, body) => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const res = await bulkDelete(
        makeBulkRequest("/api/snippets/bulk/delete", body),
      );
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe("VALIDATION_ERROR");
      expect(repo.findById).not.toHaveBeenCalled();
    });
  });

  describe("duplicate identifiers", () => {
    it("deduplicates ids and processes each snippet once", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const res = await bulkDelete(
        makeBulkRequest("/api/snippets/bulk/delete", {
          snippetIds: ["snippet_001", "snippet_001", "snippet_001"],
        }),
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.results).toHaveLength(1);
      expect(json.results[0]).toMatchObject({
        snippetId: "snippet_001",
        status: "success",
      });
      expect(repo.findById).toHaveBeenCalledTimes(1);
      expect(repo.softDelete).toHaveBeenCalledTimes(1);
    });
  });

  describe("authorization and non-disclosure", () => {
    it("returns per-item FORBIDDEN and NOT_FOUND without leaking metadata", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const res = await bulkExport(
        makeBulkRequest("/api/snippets/bulk/export", {
          snippetIds: ["snippet_001", "snippet_002", "snippet_missing"],
        }),
      );
      expect(res.status).toBe(200);
      const json = await res.json();

      const byId = Object.fromEntries(
        json.results.map((r: any) => [r.snippetId, r]),
      );
      expect(byId.snippet_001.status).toBe("success");
      expect(byId.snippet_002).toMatchObject({
        status: "failed",
        code: "FORBIDDEN",
      });
      expect(byId.snippet_missing).toMatchObject({
        status: "failed",
        code: "NOT_FOUND",
      });

      const serialized = JSON.stringify(json);
      expect(serialized).not.toContain("Secret Two");
      expect(serialized).not.toContain("const secret = true;");
      expect(serialized).not.toContain(OTHER_WALLET);
    });

    it("only exports authorized snippet content", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const res = await bulkExport(
        makeBulkRequest("/api/snippets/bulk/export", {
          snippetIds: ["snippet_001", "snippet_002", "snippet_003"],
        }),
      );
      const json = await res.json();
      const exported = json.results.filter((r: any) => r.status === "success");
      expect(exported.map((r: any) => r.snippetId)).toEqual([
        "snippet_001",
        "snippet_003",
      ]);
      expect(exported[0].snippet).toMatchObject({
        id: "snippet_001",
        title: "Owned One",
      });
    });
  });

  describe("partial success", () => {
    it("processes valid items even when others fail", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const res = await bulkMove(
        makeBulkRequest("/api/snippets/bulk/move", {
          snippetIds: ["snippet_001", "snippet_002", "snippet_missing"],
          folderId: "folder-target",
        }),
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      const byId = Object.fromEntries(
        json.results.map((r: any) => [r.snippetId, r]),
      );
      expect(byId.snippet_001.status).toBe("success");
      expect(byId.snippet_002.code).toBe("FORBIDDEN");
      expect(byId.snippet_missing.code).toBe("NOT_FOUND");
      expect(repo.update).toHaveBeenCalledTimes(1);
      expect(repo.update).toHaveBeenCalledWith(
        "snippet_001",
        expect.objectContaining({ folderId: "folder-target" }),
      );
    });
  });

  describe("idempotency", () => {
    it("re-deleting an already deleted snippet succeeds", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const first = await bulkDelete(
        makeBulkRequest("/api/snippets/bulk/delete", {
          snippetIds: ["snippet_001"],
        }),
      );
      expect(first.status).toBe(200);

      const second = await bulkDelete(
        makeBulkRequest("/api/snippets/bulk/delete", {
          snippetIds: ["snippet_001"],
        }),
      );
      expect(second.status).toBe(200);
      const json = await second.json();
      expect(json.results[0]).toMatchObject({
        snippetId: "snippet_001",
        status: "success",
      });
    });

    it("re-moving a snippet to the same folder succeeds", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const body = { snippetIds: ["snippet_001"], folderId: "folder-target" };
      const first = await bulkMove(
        makeBulkRequest("/api/snippets/bulk/move", body),
      );
      const second = await bulkMove(
        makeBulkRequest("/api/snippets/bulk/move", body),
      );
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const json = await second.json();
      expect(json.results[0]).toMatchObject({
        snippetId: "snippet_001",
        status: "success",
      });
    });
  });

  describe("destination folder authorization", () => {
    it("rejects moves into a folder the user cannot access", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      const res = await bulkMove(
        makeBulkRequest("/api/snippets/bulk/move", {
          snippetIds: ["snippet_001"],
          folderId: "folder-forbidden",
        }),
      );
      const json = await res.json();
      expect(json.results[0]).toMatchObject({
        snippetId: "snippet_001",
        status: "failed",
        code: "FORBIDDEN",
      });
      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe("audit logging", () => {
    it("logs actor, operation, snippet ids, timestamp and outcome", async () => {
      const { repo } = makeStore(baseSnippets);
      installRepo(repo);

      await bulkDelete(
        makeBulkRequest("/api/snippets/bulk/delete", {
          snippetIds: ["snippet_001", "snippet_002"],
        }),
      );

      expect(appendActivityLog).toHaveBeenCalled();
      const entry = (appendActivityLog as jest.Mock).mock.calls[0][0];
      expect(entry).toMatchObject({
        actor: WALLET,
        operation: "bulk_delete",
      });
      expect(entry.snippetIds).toEqual(
        expect.arrayContaining(["snippet_001", "snippet_002"]),
      );
      expect(entry.timestamp).toBeDefined();
      expect(entry.outcome).toBeDefined();
    });
  });

  describe("concurrency", () => {
    it("handles concurrent bulk requests without corrupting state", async () => {
      const { store, repo } = makeStore(baseSnippets);
      installRepo(repo);

      const [a, b] = await Promise.all([
        bulkDelete(
          makeBulkRequest("/api/snippets/bulk/delete", {
            snippetIds: ["snippet_001"],
          }),
        ),
        bulkDelete(
          makeBulkRequest("/api/snippets/bulk/delete", {
            snippetIds: ["snippet_001", "snippet_003"],
          }),
        ),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(store.get("snippet_001")?.deletedAt).toBeDefined();
      expect(store.get("snippet_003")?.deletedAt).toBeDefined();
      expect(store.get("snippet_002")?.deletedAt).toBeUndefined();
    });
  });
});
