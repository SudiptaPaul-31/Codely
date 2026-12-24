/**
 * Integration: GET /api/snippets/[id] attaches structured documentation to
 * the snippet response. Documentation is optional and must never break
 * snippet retrieval.
 */

jest.mock("next/server", () => ({
  NextRequest: class MockNextRequest {
    public headers: Headers;
    public url: string;
    constructor(input: string | URL, init?: { headers?: Headers }) {
      this.url = typeof input === "string" ? input : input.toString();
      this.headers = init?.headers ?? new Headers();
    }
    async json() {
      return {};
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

jest.mock("@/lib/db", () => ({
  createTransaction: jest.fn(),
  createSnippetVersion: jest.fn(),
  getVersionHistory: jest.fn(),
  getVersionById: jest.fn(),
  restoreVersion: jest.fn(),
}));
jest.mock("@/lib/ipfs.service", () => ({
  IPFSService: { uploadToIPFS: jest.fn() },
}));
jest.mock("@/lib/activity-logger", () => ({
  appendActivityLog: jest.fn().mockResolvedValue(undefined),
  extractIp: jest.fn(() => "127.0.0.1"),
  extractUserAgent: jest.fn(() => null),
}));
jest.mock("@/lib/permissions.service", () => ({
  canView: jest.fn(),
  canEdit: jest.fn(),
}));

const mockGetSnippetById = jest.fn();
jest.mock("../snippet.service", () => ({
  SnippetService: jest.fn().mockImplementation(() => ({
    getSnippetById: (...args: unknown[]) => mockGetSnippetById(...args),
  })),
}));

jest.mock("../snippet.repository", () => ({
  SnippetRepository: jest.fn().mockImplementation(() => ({
    findById: jest.fn(),
    update: jest.fn(),
    isSharedWith: jest.fn(),
  })),
}));

jest.mock("../ownership.middleware", () => {
  const extractWalletAddress = jest.fn();
  return {
    OwnershipMiddleware: class {
      static extractWalletAddress = extractWalletAddress;
    },
  };
});
jest.mock("../signature.middleware", () => ({
  SignatureMiddleware: jest
    .fn()
    .mockImplementation(() => ({ verifySignature: jest.fn() })),
}));
jest.mock("../share.service", () => ({
  ShareService: jest
    .fn()
    .mockImplementation(() => ({ getSharedSnippet: jest.fn() })),
}));
jest.mock("../share.repository", () => ({
  ShareRepository: jest.fn().mockImplementation(() => ({})),
}));

const mockFindDocumentation = jest.fn();
jest.mock("@/lib/snippet-documentation.repository", () => ({
  SnippetDocumentationRepository: jest.fn().mockImplementation(() => ({
    findBySnippetId: (...args: unknown[]) => mockFindDocumentation(...args),
  })),
}));

import { NextRequest } from "next/server";
import { GET } from "./route";

const SNIPPET_ID = "11111111-1111-4111-8111-111111111111";
const documentation = {
  id: "doc-1",
  snippetId: SNIPPET_ID,
  overview: "Exports CSV rows.",
  setupSteps: ["Install", "Run"],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function makeRequest() {
  return new NextRequest(
    `http://localhost/api/snippets/${SNIPPET_ID}`,
  ) as unknown as Parameters<typeof GET>[0];
}

const params = { params: Promise.resolve({ id: SNIPPET_ID }) };
let consoleSpy: jest.SpyInstance;

beforeAll(() => {
  consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => {
  consoleSpy.mockRestore();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGetSnippetById.mockResolvedValue({
    id: SNIPPET_ID,
    title: "CSV exporter",
    code: "export function exportCsv() {}",
    visibility: "public",
    owner_wallet_address: "GOWNER",
  });
});

describe("GET /api/snippets/[id] documentation integration", () => {
  it("includes attached documentation alongside the snippet", async () => {
    mockFindDocumentation.mockResolvedValue(documentation);

    const res = await GET(makeRequest(), params);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.title).toBe("CSV exporter");
    expect(json.code).toBe("export function exportCsv() {}");
    expect(json.documentation).toEqual(documentation);
    expect(mockFindDocumentation).toHaveBeenCalledWith(SNIPPET_ID);
  });

  it("returns the snippet with documentation null when no documentation exists", async () => {
    mockFindDocumentation.mockResolvedValue(null);

    const res = await GET(makeRequest(), params);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.title).toBe("CSV exporter");
    expect(json.documentation).toBeNull();
  });

  it("still returns the snippet when the documentation lookup fails", async () => {
    mockFindDocumentation.mockRejectedValue(
      new Error("documentation table unavailable"),
    );

    const res = await GET(makeRequest(), params);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.title).toBe("CSV exporter");
    expect(json.documentation).toBeNull();
  });
});
