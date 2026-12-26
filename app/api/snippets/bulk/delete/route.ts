import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { OwnershipMiddleware } from '@/lib/middleware/ownership';
import { SnippetService } from '@/lib/services/snippetService';
import { appendActivityLog } from '@/lib/activityLog';
import { logEvent } from '@/lib/logger';
import { rateLimit } from '@/lib/rateLimit';

const bulkDeleteSchema = z.object({
  snippetIds: z
    .array(z.string().min(1, 'Snippet ID must not be empty'))
    .min(1, 'At least one snippet ID is required')
    .max(100, 'Cannot process more than 100 snippets at once'),
});

type BulkDeleteResult = {
  snippetId: string;
  status: 'success' | 'failed';
  code?: string;
  message?: string;
};

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, { limit: 30, windowMs: 60_000 });
  if (limited) {
    return limited;
  }

  const walletAddress = OwnershipMiddleware.extractWalletAddress(request);
  if (!walletAddress) {
    return NextResponse.json(
      { error: 'Unauthorized', code: 'UNAUTHORIZED', message: 'Authentication required' },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON body', code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON' },
      { status: 400 }
    );
  }

  const parsed = bulkDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'Validation failed',
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues.map((issue) => issue.message).join('; '),
      },
      { status: 400 }
    );
  }

  // Deduplicate IDs while preserving order
  const seen = new Set<string>();
  const uniqueIds: string[] = [];
  for (const id of parsed.data.snippetIds) {
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  const results: BulkDeleteResult[] = [];
  const timestamp = new Date().toISOString();

  try {
    const serviceResults = await SnippetService.bulkDeleteSnippets(uniqueIds, walletAddress);

    for (const id of uniqueIds) {
      const outcome = serviceResults[id];
      if (!outcome) {
        results.push({
          snippetId: id,
          status: 'failed',
          code: 'PROCESSING_ERROR',
          message: 'Unable to process snippet',
        });
        continue;
      }

      if (outcome.status === 'success') {
        results.push({ snippetId: id, status: 'success' });
      } else {
        results.push({
          snippetId: id,
          status: 'failed',
          code: outcome.code ?? 'PROCESSING_ERROR',
          message: outcome.message ?? 'Unable to delete snippet',
        });
      }
    }
  } catch (error) {
    logEvent('error', 'Bulk delete processing failed', {
      actor: walletAddress,
      operation: 'bulk_delete',
      snippetIds: uniqueIds,
      error: error instanceof Error ? error.message : String(error),
    });

    for (const id of uniqueIds) {
      results.push({
        snippetId: id,
        status: 'failed',
        code: 'PROCESSING_ERROR',
        message: 'Unable to process snippet',
      });
    }
  }

  try {
    await appendActivityLog({
      actor: walletAddress,
      operation: 'bulk_delete',
      snippetIds: uniqueIds,
      timestamp,
      outcome: results.map((r) => ({
        snippetId: r.snippetId,
        status: r.status,
        code: r.code,
      })),
    });
  } catch (logError) {
    logEvent('error', 'Failed to write bulk delete audit log', {
      actor: walletAddress,
      operation: 'bulk_delete',
      snippetIds: uniqueIds,
      error: logError instanceof Error ? logError.message : String(logError),
    });
  }

  logEvent('info', 'Bulk delete completed', {
    actor: walletAddress,
    operation: 'bulk_delete',
    snippetIds: uniqueIds,
    timestamp,
    successCount: results.filter((r) => r.status === 'success').length,
    failureCount: results.filter((r) => r.status === 'failed').length,
  });

  return NextResponse.json({ results }, { status: 200 });
}