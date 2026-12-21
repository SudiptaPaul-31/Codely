import { NextRequest, NextResponse } from "next/server";
import { BlockchainVerificationService } from "@/lib/blockchain-verification.service";

/**
 * GET /api/snippets/[id]/public-verification
 *
 * Returns the latest verification record for a snippet so read-only preview
 * pages can show an honest status without requiring snippet ownership.
 *
 * This endpoint never changes state and never fabricates a result. When no
 * record exists it returns status "unverifiable" with a clear reason.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;

    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return NextResponse.json(
        { error: "Invalid snippet ID format. Must be a valid UUID." },
        { status: 400 },
      );
    }

    const service = new BlockchainVerificationService();
    const { verification } = await service.getVerificationStatus(id);

    if (!verification) {
      return NextResponse.json({
        snippetId: id,
        verification: {
          id: null,
          status: "unverifiable",
          transactionHash: null,
          stellarNetwork: null,
          ledgerReference: null,
          verificationTimestamp: null,
          lastCheckedAt: null,
          retryCount: 0,
          failureReason: "verification_record_missing",
          expectedOperationMeta: null,
        },
      });
    }

    return NextResponse.json({
      snippetId: id,
      verification: {
        id: verification.id,
        status: verification.status,
        transactionHash: verification.transactionHash,
        stellarNetwork: verification.stellarNetwork,
        ledgerReference: verification.ledgerReference,
        verificationTimestamp: verification.verificationTimestamp,
        lastCheckedAt: verification.lastCheckedAt,
        retryCount: verification.retryCount,
        failureReason: verification.failureReason,
        expectedOperationMeta: verification.expectedOperationMeta,
      },
    });
  } catch (error) {
    console.error("[API] Error reading public verification status:", error);
    return NextResponse.json(
      { error: "Could not load verification status" },
      { status: 500 },
    );
  }
}
