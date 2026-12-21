import { NextRequest, NextResponse } from "next/server";
import { SnippetRepository } from "../../snippet.repository";
import { SnippetDocumentationRepository } from "@/lib/snippet-documentation.repository";
import { canEdit, canView } from "@/lib/permissions.service";
import { verifyAuthentication } from "@/lib/auth-middleware";
import {
  appendActivityLog,
  extractIp,
  extractUserAgent,
} from "@/lib/activity-logger";
import {
  documentationValidationBody,
  snippetDocumentationInputSchema,
  type SnippetDocumentation,
} from "@/lib/snippet-documentation";

/**
 * /api/snippets/[id]/documentation — structured documentation for a snippet.
 *
 *   GET    → read documentation (empty state returns { documentation: null })
 *   POST   → create documentation (409 if it already exists)
 *   PUT    → update existing documentation (optimistic concurrency with
 *            If-Unmodified-Since; 409 when the document changed)
 *   DELETE → delete documentation (snippet is untouched)
 *
 * Writes require a verified JWT *and* a live session (verifyAuthentication).
 * The unauthenticated `x-wallet-address` header is not trusted here. Editing
 * is limited to the owner or a collaborator granted "edit" (canEdit).
 *
 * Reads follow snippet visibility: public snippets are readable, otherwise
 * the caller must be the owner or have view access.
 *
 * Each write is one atomic SQL statement in the repository, so a create,
 * update or delete cannot leave partial documentation behind.
 */

const snippets = new SnippetRepository();
const documentation = new SnippetDocumentationRepository();

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WALLET_REGEX = /^G[A-Z2-7]{55}$/;

type Params = { params: Promise<{ id: string }> };

async function authenticatedWallet(req: NextRequest): Promise<string | null> {
  const payload = await verifyAuthentication(req);
  const wallet = payload?.walletAddress ?? payload?.sub;
  return typeof wallet === "string" && WALLET_REGEX.test(wallet)
    ? wallet
    : null;
}

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

const snippetNotFound = () =>
  NextResponse.json({ error: "Snippet not found" }, { status: 404 });

const documentationNotFound = () =>
  NextResponse.json({ error: "Documentation not found" }, { status: 404 });

const unauthorized = () =>
  NextResponse.json(
    {
      error: "Unauthorized",
      message: "Sign in with your wallet to manage documentation.",
    },
    { status: 401 },
  );

const forbidden = () =>
  NextResponse.json(
    {
      error: "Forbidden",
      message:
        "Only the snippet owner or an editor can manage its documentation.",
    },
    { status: 403 },
  );

const alreadyExists = () =>
  NextResponse.json(
    {
      error: "Conflict",
      message:
        "Documentation already exists for this snippet. Use PUT to update it.",
    },
    { status: 409 },
  );

const concurrencyConflict = () =>
  NextResponse.json(
    {
      error: "Conflict",
      message:
        "Documentation was modified in another session. Refresh and try again.",
    },
    { status: 409 },
  );

function invalidBody(message: string) {
  return NextResponse.json(
    {
      error: "Validation failed",
      message,
      fields: { body: message },
      details: [{ field: "body", message }],
    },
    { status: 400 },
  );
}

type WriteContext =
  | { ok: true; wallet: string; snippet: Record<string, unknown> }
  | { ok: false; response: NextResponse };

async function authorizeWrite(
  req: NextRequest,
  id: string,
): Promise<WriteContext> {
  const wallet = await authenticatedWallet(req);
  if (!wallet) return { ok: false, response: unauthorized() };
  if (!isUuid(id)) return { ok: false, response: snippetNotFound() };

  const snippet = await snippets.findById(id);
  if (!snippet) return { ok: false, response: snippetNotFound() };

  if (!(await canEdit(id, wallet))) {
    return { ok: false, response: forbidden() };
  }

  return { ok: true, wallet, snippet: snippet as Record<string, unknown> };
}

async function parseBody(
  req: NextRequest,
): Promise<
  | { ok: true; document: SnippetDocumentation }
  | { ok: false; response: NextResponse }
> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { ok: false, response: invalidBody("Request body must be JSON") };
  }

  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return {
      ok: false,
      response: invalidBody("Request body must be a JSON object"),
    };
  }

  const parsed = snippetDocumentationInputSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(documentationValidationBody(parsed.error), {
        status: 400,
      }),
    };
  }

  return { ok: true, document: parsed.data };
}

/**
 * Parse the optional If-Unmodified-Since header. Returns a 400 response for a
 * malformed date so a bad header cannot silently disable the conflict guard.
 */
function parseIfUnmodifiedSince(
  req: NextRequest,
): { ok: true; date?: Date } | { ok: false; response: NextResponse } {
  const header = req.headers.get("If-Unmodified-Since");
  if (!header) return { ok: true };
  const date = new Date(header);
  if (Number.isNaN(date.getTime())) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Validation failed",
          message: "If-Unmodified-Since must be a valid date string",
          fields: { "If-Unmodified-Since": "Must be a valid date string" },
          details: [
            {
              field: "If-Unmodified-Since",
              message: "Must be a valid date string",
            },
          ],
        },
        { status: 400 },
      ),
    };
  }
  return { ok: true, date };
}

function isStale(updatedAt: string, cutoff?: Date): boolean {
  if (!cutoff) return false;
  const updatedTime = new Date(updatedAt).getTime();
  if (Number.isNaN(updatedTime)) return false;
  return updatedTime > cutoff.getTime();
}

async function audit(
  req: NextRequest,
  action:
    | "snippet.documentation_created"
    | "snippet.documentation_updated"
    | "snippet.documentation_deleted",
  wallet: string,
  snippetId: string,
  metadata: Record<string, unknown>,
) {
  await appendActivityLog(action, "snippet", {
    actorWallet: wallet,
    resourceId: snippetId,
    metadata,
    ipAddress: extractIp(req.headers),
    userAgent: extractUserAgent(req.headers),
  });
}

/** GET /api/snippets/[id]/documentation */
export async function GET(req: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    if (!isUuid(id)) return snippetNotFound();

    const snippet = await snippets.findById(id);
    if (!snippet) return snippetNotFound();

    const visibility =
      (snippet as Record<string, unknown>).visibility ?? "private";
    const owner =
      (snippet as Record<string, unknown>).owner_wallet_address ?? null;

    if (visibility !== "public") {
      const wallet = await authenticatedWallet(req);
      if (!wallet) {
        return NextResponse.json(
          {
            error: "Unauthorized",
            message: "Sign in with your wallet to view this documentation.",
          },
          { status: 401 },
        );
      }

      const isOwner = typeof owner === "string" && owner === wallet;
      const hasViewAccess = isOwner || (await canView(id, wallet));

      let hasSharedAccess = false;
      if (
        !hasViewAccess &&
        visibility === "shared" &&
        typeof snippets.isSharedWith === "function"
      ) {
        hasSharedAccess = await snippets.isSharedWith(id, wallet);
      }

      if (!hasViewAccess && !hasSharedAccess) {
        return NextResponse.json(
          {
            error: "Forbidden",
            message: "You do not have access to this snippet's documentation.",
          },
          { status: 403 },
        );
      }
    }

    const doc = await documentation.findBySnippetId(id);
    return NextResponse.json({ documentation: doc ?? null });
  } catch (error) {
    console.error("[documentation] GET failed:", error);
    return NextResponse.json(
      { error: "Failed to load documentation" },
      { status: 500 },
    );
  }
}

/** POST /api/snippets/[id]/documentation */
export async function POST(req: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const auth = await authorizeWrite(req, id);
    if (!auth.ok) return auth.response;

    const parsed = await parseBody(req);
    if (!parsed.ok) return parsed.response;
    const document = parsed.document;

    const existing = await documentation.findBySnippetId(id);
    if (existing) return alreadyExists();

    const created = await documentation.create(id, document);
    if (!created) return alreadyExists();

    await audit(req, "snippet.documentation_created", auth.wallet, id, {
      documentationId: created.id,
      sections: Object.keys(document),
    });

    return NextResponse.json({ documentation: created }, { status: 201 });
  } catch (error) {
    console.error("[documentation] create failed:", error);
    return NextResponse.json(
      { error: "Failed to create documentation" },
      { status: 500 },
    );
  }
}

/** PUT /api/snippets/[id]/documentation */
export async function PUT(req: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const auth = await authorizeWrite(req, id);
    if (!auth.ok) return auth.response;

    const parsed = await parseBody(req);
    if (!parsed.ok) return parsed.response;
    const document = parsed.document;

    const since = parseIfUnmodifiedSince(req);
    if (!since.ok) return since.response;

    const existing = await documentation.findBySnippetId(id);
    if (!existing) return documentationNotFound();
    if (isStale(existing.updatedAt, since.date)) return concurrencyConflict();

    const updated = await documentation.update(id, document, since.date);
    if (!updated) {
      // Lost a race: either the document was deleted or another write
      // changed it after the client's cutoff.
      const current = await documentation.findBySnippetId(id);
      return current ? concurrencyConflict() : documentationNotFound();
    }

    await audit(req, "snippet.documentation_updated", auth.wallet, id, {
      documentationId: updated.id,
      sections: Object.keys(document),
    });

    return NextResponse.json({ documentation: updated });
  } catch (error) {
    console.error("[documentation] update failed:", error);
    return NextResponse.json(
      { error: "Failed to update documentation" },
      { status: 500 },
    );
  }
}

/** DELETE /api/snippets/[id]/documentation */
export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const auth = await authorizeWrite(req, id);
    if (!auth.ok) return auth.response;

    const since = parseIfUnmodifiedSince(req);
    if (!since.ok) return since.response;

    const existing = await documentation.findBySnippetId(id);
    if (!existing) return documentationNotFound();
    if (isStale(existing.updatedAt, since.date)) return concurrencyConflict();

    const deleted = await documentation.deleteBySnippetId(id, since.date);
    if (!deleted) {
      const current = await documentation.findBySnippetId(id);
      return current ? concurrencyConflict() : documentationNotFound();
    }

    await audit(req, "snippet.documentation_deleted", auth.wallet, id, {
      documentationId: deleted.id,
    });

    return NextResponse.json({ documentation: null, deleted: true });
  } catch (error) {
    console.error("[documentation] delete failed:", error);
    return NextResponse.json(
      { error: "Failed to delete documentation" },
      { status: 500 },
    );
  }
}
