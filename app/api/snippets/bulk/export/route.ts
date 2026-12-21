import { NextRequest, NextResponse } from 'next/server';
import { OwnershipMiddleware } from '@/lib/middleware/ownership';
import { SnippetService } from '@/lib/services/snippetService';
import { bulkExportSchema } from '@/lib/validation/snippetSchemas';
import { validationErrorBody } from '@/lib/validation/helpers';
import { appendActivityLog } from '@/lib/audit/activityLog';
import { rateLimit } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export interface BulkItemResult {
  snippetId: string;
  status: 'success' | 'failed';
  code?: string;
  message?: string;
  snippet?: {
    id: string;
    title: string;
    description: string | null;
    code: string;
    language: string;
    tags: string[];
    visibility: string;
    createdAt: string;
    updatedAt: string;
  };
}

const RATE_LIMIT = { limit: 30, windowMs: 60_000 };

export async function POST(request: NextRequest) {
  const walletAddress = OwnershipMiddleware.extractWalletAddress(request);
  if (!walletAddress) {
    return NextResponse.json(
      { error: 'UNAUTHORIZED', message: 'Authentication required' },
      { status: 401 }
    );
  }

  const limited = rateLimit(`bulk-export:${walletAddress}`, RATE_LIMIT);
  if (!limited.allowed) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(limited.retryAfterSeconds ?? 60) } }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'VALIDATION_ERROR', message: 'Invalid JSON body' },
      { status: 400 }
    );
  }

  const parsed = bulkExportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(validationErrorBody(parsed.error), { status: 400 });
  }

  const uniqueIds = Array.from(new Set(parsed.data.snippetIds));

  let results: BulkItemResult[];
  try {
    const outcome = await SnippetService.bulkExportSnippets(walletAddress, uniqueIds);
    results = outcome.results.map((item) => {
      if (item.status === 'success' && item.snippet) {
        return {
          snippetId: item.snippetId,
          status: 'success',
          snippet: {
            id: item.snippet.id,
            title: item.snippet.title,
            description: item.snippet.description ?? null,
            code: item.snippet.code,
            language: item.snippet.language,
            tags: item.snippet.tags ?? [],
            visibility: item.snippet.visibility,
            createdAt:
              item.snippet.createdAt instanceof Date
                ? item.snippet.createdAt.toISOString()
                : String(item.snippet.createdAt),
            updatedAt:
              item.snippet.updatedAt instanceof Date
                ? item.snippet.updatedAt.toISOString()
                : String(item.snippet.updatedAt),
          },
        };
      }
      return {
        snippetId: item.snippetId,
        status: 'failed',
        code: item.code ?? 'PROCESSING_FAILURE',
        message: item.message ?? 'Unable to export snippet',
      };
    });
  } catch (error) {
    results = uniqueIds.map((snippetId) => ({
      snippetId,
      status: 'failed',
      code: 'PROCESSING_FAILURE',
      message: 'Unable to export snippet',
    }));
  }

  const successCount = results.filter((r) => r.status === 'success').length;
  const failureCount = results.length - successCount;

  try {
    await appendActivityLog({
      actor: walletAddress,
      operation: 'BULK_EXPORT',
      snippetIds: uniqueIds,
      timestamp: new Date().toISOString(),
      outcome: {
        total: uniqueIds.length,
        succeeded: successCount,
        failed: failureCount,
      },
    });
  } catch {
    // Audit logging failures must not break the response.
  }

  return NextResponse.json({ results }, { status: 200 });
}