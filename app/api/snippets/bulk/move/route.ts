import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { OwnershipMiddleware } from '@/lib/middleware/ownership';
import { SnippetService } from '@/lib/services/snippetService';
import { FolderService } from '@/lib/services/folderService';
import { appendActivityLog } from '@/lib/services/activityLogService';
import { rateLimit } from '@/lib/middleware/rateLimit';
import { logger } from '@/lib/logger';

const bulkMoveSchema = z.object({
  snippetIds: z
    .array(z.string().trim().min(1, 'Snippet ID must not be empty'))
    .min(1, 'At least one snippet ID is required')
    .max(500, 'Too many snippet IDs in a single request'),
  folderId: z.string().trim().min(1).nullable(),
});

type BulkMoveResult = {
  snippetId: string;
  status: 'success' | 'failed';
  code?: string;
  message?: string;
};

export async function POST(request: NextRequest) {
  const rateLimitResponse = await rateLimit(request, {
    key: 'snippets:bulk:move',
    limit: 30,
    windowSeconds: 60,
  });
  if (rateLimitResponse) {
    return rateLimitResponse;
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

  const parsed = bulkMoveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'Validation failed',
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload',
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const { folderId } = parsed.data;

  // Deduplicate snippet IDs while preserving order
  const snippetIds = Array.from(new Set(parsed.data.snippetIds));

  // Validate destination folder access for the caller. The destination is shared
  // across all items, so a failure here is a top-level error. We do not leak
  // whether the folder exists when access is denied.
  if (folderId !== null) {
    try {
      const folderAccess = await FolderService.getAccessibleFolder(folderId, walletAddress);
      if (!folderAccess) {
        await appendActivityLog({
          actor: walletAddress,
          operation: 'snippets.bulk.move',
          snippetIds,
          metadata: { folderId, outcome: 'forbidden' },
          timestamp: new Date().toISOString(),
        });
        return NextResponse.json(
          { error: 'Forbidden', code: 'FORBIDDEN', message: 'Insufficient permissions for destination folder' },
          { status: 403 }
        );
      }
    } catch (error) {
      logger.error('Bulk move folder validation failed', { error, walletAddress, folderId });
      await appendActivityLog({
        actor: walletAddress,
        operation: 'snippets.bulk.move',
        snippetIds,
        metadata: { folderId, outcome: 'error' },
        timestamp: new Date().toISOString(),
      });
      return NextResponse.json(
        { error: 'Processing failure', code: 'PROCESSING_ERROR', message: 'Unable to validate destination folder' },
        { status: 500 }
      );
    }
  }

  let results: BulkMoveResult[];
  try {
    results = await SnippetService.bulkMoveSnippets({
      snippetIds,
      folderId,
      actor: walletAddress,
    });
  } catch (error) {
    logger.error('Bulk move processing failed', { error, walletAddress, folderId, snippetIds });
    await appendActivityLog({
      actor: walletAddress,
      operation: 'snippets.bulk.move',
      snippetIds,
      metadata: { folderId, outcome: 'error' },
      timestamp: new Date().toISOString(),
    });
    return NextResponse.json(
      { error: 'Processing failure', code: 'PROCESSING_ERROR', message: 'Bulk move operation failed' },
      { status: 500 }
    );
  }

  const succeeded = results.filter((r) => r.status === 'success').length;
  const failed = results.length - succeeded;

  await appendActivityLog({
    actor: walletAddress,
    operation: 'snippets.bulk.move',
    snippetIds,
    metadata: {
      folderId,
      outcome: failed === 0 ? 'success' : succeeded === 0 ? 'failed' : 'partial',
      succeeded,
      failed,
    },
    timestamp: new Date().toISOString(),
  });

  return NextResponse.json({ results }, { status: 200 });
}