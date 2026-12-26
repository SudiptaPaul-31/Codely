import {
  SnippetRepository,
  PaginationOptions,
  PaginatedResult,
  SearchSnippetsOptions,
} from "./snippet.repository";
import { createSnippetSchema, updateSnippetSchema, forkDuplicateSchema } from "./snippet.validator";
import { appendActivityLog } from "@/lib/activity-logger";
import { submitHashToStellar } from "@/lib/stellar";
import { IPFSService } from "@/lib/ipfs.service";
import {
  hashSnippetContent,
  SnippetOwnershipProof,
  verifySnippetOwnershipProof,
} from "@/lib/snippet-ownership-proof";
import { StellarRecoveryService } from "@/lib/stellar-recovery.service";
import { FolderRepository } from "../folders/folder.repository";

export type BulkItemStatus = "success" | "failed";

export type BulkItemErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PROCESSING_ERROR";

export interface BulkItemResult {
  snippetId: string;
  status: BulkItemStatus;
  code?: BulkItemErrorCode;
  message?: string;
  reason?: string;
  data?: any;
}

export interface BulkOperationResult {
  results: BulkItemResult[];
  summary: {
    total: number;
    succeeded: number;
    failed: number;
  };
}

export class BulkOperationError extends Error {
  constructor(
    public readonly code: BulkItemErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BulkOperationError";
  }
}

const MAX_BULK_IDS = 500;

export class SnippetService {
  private recoveryService = new StellarRecoveryService();
  private folderRepository = new FolderRepository();

  constructor(private snippetRepository: SnippetRepository) {}

  async getAllSnippets(
    options?: PaginationOptions & { visibility?: string; viewerWalletAddress?: string },
  ): Promise<PaginatedResult<any>> {
    try {
      return await this.snippetRepository.findAll(options);
    } catch (error) {
      console.error("[Service] Error fetching snippets:", error);
      throw new Error("Failed to fetch snippets");
    }
  }

  async searchSnippets(
    options: SearchSnippetsOptions,
  ): Promise<PaginatedResult<any>> {
    try {
      return await this.snippetRepository.search(options);
    } catch (error) {
      console.error("[Service] Error searching snippets:", error);
      throw new Error("Failed to search snippets");
    }
  }

  async getSnippetById(id: string) {
    try {
      const snippet = await this.snippetRepository.findById(id);
      if (!snippet) {
        throw new Error("Snippet not found");
      }
      return snippet;
    } catch (error) {
      console.error("[Service] Error fetching snippet:", error);
      throw error instanceof Error
        ? error
        : new Error("Failed to fetch snippet");
    }
  }


  /**
   * Change snippet visibility (private/public/shared). Owner only.
   * Logs every change for audit/traceability.
   */
  async setVisibility(
    snippetId: string,
    visibility: "private" | "public" | "shared",
    actorWalletAddress: string | null,
    sharedWith?: string[],
  ) {
    const existing = await this.snippetRepository.findById(snippetId);
    if (!existing) {
      throw new Error("Snippet not found");
    }

    if (
      existing.owner_wallet_address &&
      actorWalletAddress &&
      existing.owner_wallet_address !== actorWalletAddress
    ) {
      throw new Error("Only the snippet owner can change visibility");
    }

    const updated = await this.snippetRepository.update(snippetId, {
      visibility,
    } as any);
    if (!updated) {
      throw new Error("Failed to update visibility");
    }

    if (visibility === "shared" && sharedWith) {
      const current = await this.snippetRepository.findSharedUsers(snippetId);
      const currentSet = new Set(
        current.map((u: any) => u.user_wallet_address),
      );
      const nextSet = new Set(sharedWith);
      for (const wallet of sharedWith) {
        if (!currentSet.has(wallet)) {
          await this.snippetRepository.addSharedUser(
            snippetId,
            wallet,
            actorWalletAddress || "system",
          );
          await appendActivityLog("snippet.shared_user_added", "snippet", {
            actorWallet: actorWalletAddress,
            resourceId: snippetId,
            metadata: { user: wallet },
          });
        }
      }
      for (const u of current) {
        if (!nextSet.has(u.user_wallet_address)) {
          await this.snippetRepository.removeSharedUser(
            snippetId,
            u.user_wallet_address,
          );
          await appendActivityLog("snippet.shared_user_removed", "snippet", {
            actorWallet: actorWalletAddress,
            resourceId: snippetId,
            metadata: { user: u.user_wallet_address },
          });
        }
      }
    }

    await appendActivityLog("snippet.visibility_changed", "snippet", {
      actorWallet: actorWalletAddress,
      resourceId: snippetId,
      metadata: {
        from: existing.visibility || "private",
        to: visibility,
        sharedWith: visibility === "shared" ? (sharedWith || null) : undefined,
      },
    });

    return updated;
  }

  async getSharedUsers(snippetId: string) {
    return this.snippetRepository.findSharedUsers(snippetId);
  }

  async createSnippet(data: unknown) {
    // 1. Validation (Throws ZodError if invalid)
    const validatedData = createSnippetSchema.parse(data);

    // 2. Database interaction via Repository
    try {
      // Upload code to IPFS
      let ipfsCid;
      try {
        ipfsCid = await IPFSService.uploadToIPFS(validatedData.code);
      } catch (ipfsError) {
        console.error("[Service] IPFS upload failed:", ipfsError);
        // We can either fail the creation or continue without CID. 
        // Requirements say: "system should generate and store IPFS CIDs in the database"
        throw new Error("Failed to upload snippet to IPFS");
      }

      // First create the snippet
      const requestedProof = validatedData.ownershipProof;
      if (requestedProof) {
        const proofCheck = verifySnippetOwnershipProof(requestedProof as SnippetOwnershipProof);
        if (
          !proofCheck.valid ||
          requestedProof.ownerWallet.toUpperCase() !== validatedData.ownerWalletAddress.toUpperCase() ||
          requestedProof.hash !== hashSnippetContent(validatedData.code)
        ) {
          await appendActivityLog("snippet.proof_verification_failed", "snippet", {
            actorWallet: requestedProof.ownerWallet,
            metadata: { error: proofCheck.error || "Proof does not match snippet" },
          });
          throw new Error("Invalid ownership proof");
        }
      }
      let snippet = await this.snippetRepository.create({
        ...validatedData,
        ipfsCid,
        // Only pin the id when an ownership proof names one; otherwise the
        // repository generates it.
        ...(requestedProof?.snippetId ? { id: requestedProof.snippetId } : {}),
      });

      if (validatedData.visibility === "shared" && validatedData.sharedWith?.length) {
        for (const wallet of validatedData.sharedWith) {
          await this.snippetRepository.addSharedUser(
            snippet.id,
            wallet,
            validatedData.ownerWalletAddress,
          );
        }
      }

      if (requestedProof) {
        const proof = requestedProof as SnippetOwnershipProof;
        if (proof.snippetId !== snippet.id) {
          throw new Error("Ownership proof does not match snippet");
        }
        const result = verifySnippetOwnershipProof(proof);
        if (
          !result.valid ||
          proof.ownerWallet.toUpperCase() !== String(snippet.owner_wallet_address).toUpperCase() ||
          proof.hash !== hashSnippetContent(snippet.code)
        ) {
          await appendActivityLog("snippet.proof_verification_failed", "snippet", {
            actorWallet: proof.ownerWallet,
            resourceId: snippet.id,
            metadata: { error: result.error || "Proof does not match snippet" },
          });
          throw new Error("Invalid ownership proof");
        }
        const anchor = await submitHashToStellar(
          process.env.STELLAR_SECRET_KEY || "",
          proof.signature,
          proof.snippetId,
          proof.createdAt,
        );
        if (!anchor.success || !anchor.transactionHash) {
          throw new Error(anchor.error || "Failed to anchor ownership proof");
        }
        await this.snippetRepository.saveOwnershipProof(
          proof,
          anchor.transactionHash,
        );
        await appendActivityLog("snippet.proof_generated", "snippet", {
          actorWallet: proof.ownerWallet,
          resourceId: snippet.id,
          metadata: { hash: proof.hash, createdAt: proof.createdAt },
        });
      }

      // If licenseType is provided, mint it via recovery service
      if (validatedData.licenseType && validatedData.licenseType !== "None") {
        const idempotencyKey = `lic:${snippet.id.slice(0, 8)}:${validatedData.licenseType}`;
        const record = await this.recoveryService.submitLicenseMint({
          idempotencyKey,
          snippetId: snippet.id,
          licenseType: validatedData.licenseType,
          ownerWalletAddress: validatedData.ownerWalletAddress,
        });

        if (record.status === "confirmed" && record.callback_status === "applied" && record.stellar_tx_hash) {
          snippet = await this.snippetRepository.update(snippet.id, {
            licenseTransactionHash: record.stellar_tx_hash,
            licenseMetadata: {
              type: validatedData.licenseType,
              memo: `lic:${snippet.id.slice(0, 8)}`,
            }
          } as any);
        } else if (record.status === "dead") {
          console.error("[Service] License minting failed permanently for snippet:", snippet.id);
        } else {
          console.warn("[Service] License minting queued for retry:", record.status, record.id);
        }
      }
      return snippet;
    } catch (error) {
      console.error("[Service] Error creating snippet:", error);
      if (error instanceof Error && (error.message === "Invalid ownership proof" || error.message.includes("ownership proof"))) {
        throw error;
      }
      throw new Error("Failed to create snippet");
    }
  }

  async getOwnershipProof(id: string) {
    const snippet = await this.getSnippetById(id);
    const proof = await this.snippetRepository.findOwnershipProof(id);
    const verification = proof
      ? verifySnippetOwnershipProof(proof as SnippetOwnershipProof)
      : { valid: false, error: "Ownership proof not found" };
    await appendActivityLog(
      verification.valid ? "snippet.proof_verified" : "snippet.proof_verification_failed",
      "snippet",
      { actorWallet: proof?.ownerWallet || snippet.owner_wallet_address, resourceId: id, metadata: { error: verification.error } },
    );
    return { proof, verified: verification.valid, error: verification.error };
  }

  async updateSnippet(id: string, data: unknown) {
    const validatedData = updateSnippetSchema.parse(data);

    try {
      const existing = await this.snippetRepository.findById(id);
      if (!existing) {
        throw new Error("Snippet not found");
      }

      let ipfsCid;
      if (validatedData.code !== undefined) {
        try {
          ipfsCid = await IPFSService.uploadToIPFS(validatedData.code);
        } catch (ipfsError) {
          console.error("[Service] IPFS upload failed during update:", ipfsError);
          throw new Error("Failed to upload snippet to IPFS");
        }
      }

      let updated = await this.snippetRepository.update(id, {
        ...validatedData,
        ipfsCid
      });

      // Mint license if it's being set for the first time
      if (
        validatedData.licenseType &&
        validatedData.licenseType !== "None" &&
        !existing.license_transaction_hash
      ) {
        const idempotencyKey = `lic:${id.slice(0, 8)}:${validatedData.licenseType}`;
        const record = await this.recoveryService.submitLicenseMint({
          idempotencyKey,
          snippetId: id,
          licenseType: validatedData.licenseType,
          ownerWalletAddress: existing.owner_wallet_address,
        });

        if (record.status === "confirmed" && record.callback_status === "applied" && record.stellar_tx_hash) {
          updated = await this.snippetRepository.update(id, {
            licenseTransactionHash: record.stellar_tx_hash,
            licenseMetadata: {
              type: validatedData.licenseType,
              memo: `lic:${id.slice(0, 8)}`,
            }
          } as any);
        } else if (record.status === "dead") {
          console.error("[Service] License minting failed permanently for snippet:", id);
        } else {
          console.warn("[Service] License minting queued for retry:", record.status, record.id);
        }
      }

      return updated;
    } catch (error) {
      if (error instanceof Error && error.message === "Snippet not found") {
        throw error;
      }
      console.error("[Service] Error updating snippet:", error);
      throw new Error("Failed to update snippet");
    }
  }

  /**
   * Duplicate a snippet (creates an identical copy in the user's collection)
   */
  async duplicateSnippet(
    snippetId: string,
    userWalletAddress: string,
    data?: unknown,
  ) {
    try {
      const original = await this.snippetRepository.findById(snippetId);
      if (!original) {
        throw new Error("Snippet not found");
      }

      // The duplicate route passes the request body ({ title?, ownerWalletAddress? }).
      // It used to be read as a bare title string, so `.trim()` on the object
      // threw and every duplicate request failed with a 500.
      const { duplicateSnippetSchema } = await import("./snippet.validator");
      const overrides = data === undefined || data === null ? {} : duplicateSnippetSchema.parse(data);
      const title = overrides.title?.trim() || `${original.title} (Copy)`;
      const tags = Array.isArray(original.tags)
        ? original.tags
        : (typeof original.tags === "string" ? JSON.parse(original.tags) : []);

      let ipfsCid = original.ipfs_cid;
      try {
        ipfsCid = await IPFSService.uploadToIPFS(original.code);
      } catch (ipfsErr) {
        console.warn("[Service] Non-critical IPFS upload failure on duplicate:", ipfsErr);
      }

      const duplicate = await this.snippetRepository.create({
        title,
        description: original.description || "",
        code: original.code,
        language: original.language,
        tags: tags.length > 0 ? tags : ["snippet"],
        ownerWalletAddress: userWalletAddress,
        forkedFromId: original.id,
        isFork: false,
        ipfsCid,
      });

      await appendActivityLog("snippet.duplicated", "snippet", {
        actorWallet: userWalletAddress,
        resourceId: duplicate.id,
        metadata: {
          originSnippetId: original.id,
          originTitle: original.title,
          title: duplicate.title,
          language: duplicate.language,
        },
      });

      return duplicate;
    } catch (error) {
      if (error instanceof Error && error.message === "Snippet not found") {
        throw error;
      }
      // Let the route answer 400 for a bad body instead of a generic failure.
      if (error instanceof Error && error.name === "ZodError") {
        throw error;
      }
      console.error("[Service] Error duplicating snippet:", error);
      throw new Error("Failed to duplicate snippet");
    }
  }

  /**
   * Fork a snippet (creates a derived snippet with editable content)
   */
  async forkSnippet(
    snippetId: string,
    userWalletAddress: string,
    data?: unknown,
  ) {
    try {
      const original = await this.snippetRepository.findById(snippetId);
      if (!original) {
        throw new Error("Snippet not found");
      }

      const validatedData = data ? (await import("./snippet.validator")).forkSnippetSchema.parse(data) : {};

      const originalTags = Array.isArray(original.tags)
        ? original.tags
        : (typeof original.tags === "string" ? JSON.parse(original.tags) : []);

      const title = validatedData.title?.trim() || `Fork of ${original.title}`;
      const description = validatedData.description !== undefined ? validatedData.description : (original.description || "");
      const code = validatedData.code !== undefined ? validatedData.code : original.code;
      const language = validatedData.language !== undefined ? validatedData.language : original.language;
      const tags = validatedData.tags && validatedData.tags.length > 0 ? validatedData.tags : (originalTags.length > 0 ? originalTags : ["fork"]);

      let ipfsCid = original.ipfs_cid;
      try {
        ipfsCid = await IPFSService.uploadToIPFS(code);
      } catch (ipfsErr) {
        console.warn("[Service] Non-critical IPFS upload failure on fork:", ipfsErr);
      }

      let forked = await this.snippetRepository.create({
        title,
        description,
        code,
        language,
        tags,
        ownerWalletAddress: userWalletAddress,
        forkedFromId: original.id,
        isFork: true,
        licenseType: validatedData.licenseType,
        ipfsCid,
      });

      if (validatedData.licenseType && validatedData.licenseType !== "None") {
        try {
          const { mintSnippetLicenseOnStellar } = await import("@/lib/stellar");
          const tx = await mintSnippetLicenseOnStellar({
            snippetId: forked.id,
            licenseType: validatedData.licenseType,
            ownerWalletAddress: userWalletAddress,
          });

          if (tx.success && tx.transactionHash) {
            forked = await this.snippetRepository.update(forked.id, {
              licenseTransactionHash: tx.transactionHash,
              licenseMetadata: {
                type: validatedData.licenseType,
                timestamp: tx.timestamp,
                memo: tx.memo,
              }
            } as any);
          }
        } catch (err) {
          console.error("[Service] License minting for fork failed:", err);
        }
      }

      await appendActivityLog("snippet.forked", "snippet", {
        actorWallet: userWalletAddress,
        resourceId: forked.id,
        metadata: {
          originSnippetId: original.id,
          originTitle: original.title,
          title: forked.title,
          language: forked.language,
        },
      });

      return forked;
    } catch (error) {
      if (error instanceof Error && error.message === "Snippet not found") {
        throw error;
      }
      console.error("[Service] Error forking snippet:", error);
      throw error instanceof Error ? error : new Error("Failed to fork snippet");
    }
  }

  /**
   * Get all snippets derived/forked from a snippet
   */
  async getSnippetForks(snippetId: string) {
    try {
      return await this.snippetRepository.findForksBySnippetId(snippetId);
    } catch (error) {
      console.error("[Service] Error fetching snippet forks:", error);
      throw new Error("Failed to fetch snippet forks");
    }
  }

  /**
   * Get origin/parent snippet of a forked snippet
   */
  async getSnippetOrigin(snippetId: string) {
    try {
      return await this.snippetRepository.findOriginSnippet(snippetId);
    } catch (error) {
      console.error("[Service] Error fetching snippet origin:", error);
      throw new Error("Failed to fetch snippet origin");
    }
  }

  /**
   * Soft delete a snippet (marks as deleted, preserves data)
   */
  async deleteSnippet(id: string, userWalletAddress: string | null = null) {
    try {
      const deleted = await this.snippetRepository.softDelete(id, userWalletAddress);
      if (!deleted) {
        throw new Error("Snippet not found");
      }

      // Log the delete action using appendActivityLog
      await appendActivityLog("snippet.deleted", "snippet", {
        actorWallet: userWalletAddress,
        resourceId: id,
        metadata: {
          title: deleted.title,
          language: deleted.language,
          deletedAt: new Date().toISOString(),
        },
      });

      return deleted;
    } catch (error) {
      if (error instanceof Error && error.message === "Snippet not found") {
        throw error;
      }
      console.error("[Service] Error deleting snippet:", error);
      throw new Error("Failed to delete snippet");
    }
  }

  /**
   * Restore a soft-deleted snippet
   */
  async restoreSnippet(id: string, userWalletAddress: string | null = null) {
    try {
      const restored = await this.snippetRepository.restore(id);
      if (!restored) {
        throw new Error("Snippet not found or not deleted");
      }

      // Log the restore action using appendActivityLog
      await appendActivityLog("snippet.restored", "snippet", {
        actorWallet: userWalletAddress,
        resourceId: id,
        metadata: {
          title: restored.title,
          language: restored.language,
          restoredAt: new Date().toISOString(),
        },
      });

      return restored;
    } catch (error) {
      console.error("[Service] Error restoring snippet:", error);
      throw error instanceof Error
        ? error
        : new Error("Failed to restore snippet");
    }
  }

  /**
   * Get trash (deleted snippets) for a user
   */
  async getUserTrash(
    userWalletAddress: string,
    options?: PaginationOptions,
  ): Promise<PaginatedResult<any>> {
    try {
      return await this.snippetRepository.findDeletedByUser(
        userWalletAddress,
        options,
      );
    } catch (error) {
      console.error("[Service] Error fetching trash:", error);
      throw new Error("Failed to fetch trash");
    }
  }

  /**
   * Get all deleted snippets (admin only)
   */
  async getAllDeletedSnippets(
    options?: PaginationOptions,
  ): Promise<PaginatedResult<any>> {
    try {
      return await this.snippetRepository.findAllDeleted(options);
    } catch (error) {
      console.error("[Service] Error fetching deleted snippets:", error);
      throw new Error("Failed to fetch deleted snippets");
    }
  }

  /**
   * Permanently delete a snippet (hard delete - admin only)
   */
  async permanentlyDeleteSnippet(id: string) {
    try {
      const deleted = await this.snippetRepository.permanentlyDelete(id);
      if (!deleted) {
        throw new Error("Snippet not found");
      }

      // Log the permanent delete using appendActivityLog
      await appendActivityLog("snippet.deleted", "snippet", {
        actorWallet: null,
        resourceId: id,
        metadata: {
          title: deleted.title,
          language: deleted.language,
          permanentlyDeleted: true,
          deletedAt: new Date().toISOString(),
        },
      });

      return deleted;
    } catch (error) {
      console.error("[Service] Error permanently deleting snippet:", error);
      throw error instanceof Error
        ? error
        : new Error("Failed to permanently delete snippet");
    }
  }

  // ---------------------------------------------------------------------------
  // Bulk operations
  // ---------------------------------------------------------------------------

  /**
   * Normalize and de-duplicate a list of snippet identifiers while preserving
   * the caller's original order. Invalid identifiers are reported as
   * VALIDATION_ERROR results without interrupting valid items.
   */
  private normalizeBulkIds(
    ids: unknown,
  ): { validIds: string[]; invalidResults: BulkItemResult[] } {
    const invalidResults: BulkItemResult[] = [];
    const seen = new Set<string>();
    const validIds: string[] = [];

    if (!Array.isArray(ids)) {
      return { validIds, invalidResults };
    }

    for (const raw of ids) {
      if (typeof raw !== "string" || raw.trim().length === 0) {
        invalidResults.push({
          snippetId: typeof raw === "string" ? raw : String(raw),
          status: "failed",
          code: "VALIDATION_ERROR",
          message: "Invalid snippet identifier",
          reason: "Invalid snippet identifier",
        });
        continue;
      }
      const id = raw.trim();
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      validIds.push(id);
    }

    return { validIds, invalidResults };
  }

  private summarize(results: BulkItemResult[]): BulkOperationResult {
    const succeeded = results.filter((r) => r.status === "success").length;
    return {
      results,
      summary: {
        total: results.length,
        succeeded,
        failed: results.length - succeeded,
      },
    };
  }

  private isOwner(snippet: any, wallet: string | null): boolean {
    if (!wallet) return false;
    const owner = snippet?.owner_wallet_address;
    if (!owner) return false;
    return String(owner).toUpperCase() === wallet.toUpperCase();
  }

  private async canViewSnippet(snippet: any, wallet: string | null): Promise<boolean> {
    if (this.isOwner(snippet, wallet)) return true;
    if (!wallet) return false;
    if (snippet?.visibility === "public") return true;
    if (snippet?.visibility === "shared") {
      try {
        const shared = await this.snippetRepository.findSharedUsers(snippet.id);
        return shared.some(
          (u: any) =>
            String(u.user_wallet_address).toUpperCase() === wallet.toUpperCase(),
        );
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * Bulk export: returns only snippets the viewer is authorized to view.
   * Unauthorized or missing snippets yield a generic failure result that does
   * not reveal existence or metadata.
   */
  async bulkExportSnippets(
    ids: unknown,
    viewerWallet: string | null,
  ): Promise<BulkOperationResult> {
    const { validIds, invalidResults } = this.normalizeBulkIds(ids);
    const results: BulkItemResult[] = [...invalidResults];

    if (validIds.length > MAX_BULK_IDS) {
      throw new BulkOperationError(
        "VALIDATION_ERROR",
        `Too many snippet identifiers (max ${MAX_BULK_IDS})`,
      );
    }

    for (const id of validIds) {
      try {
        const snippet = await this.snippetRepository.findById(id);
        if (!snippet || snippet.deleted_at) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "NOT_FOUND",
            message: "Snippet not found or not accessible",
            reason: "Snippet not found or not accessible",
          });
          continue;
        }

        const allowed = await this.canViewSnippet(snippet, viewerWallet);
        if (!allowed) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "FORBIDDEN",
            message: "Insufficient permissions",
            reason: "Insufficient permissions",
          });
          continue;
        }

        results.push({
          snippetId: id,
          status: "success",
          data: {
            id: snippet.id,
            title: snippet.title,
            description: snippet.description,
            code: snippet.code,
            language: snippet.language,
            tags: snippet.tags,
            visibility: snippet.visibility,
            ownerWalletAddress: snippet.owner_wallet_address,
            ipfsCid: snippet.ipfs_cid,
            createdAt: snippet.created_at,
            updatedAt: snippet.updated_at,
          },
        });
      } catch (error) {
        console.error("[Service] Bulk export item failed:", id, error);
        results.push({
          snippetId: id,
          status: "failed",
          code: "PROCESSING_ERROR",
          message: "Failed to process snippet",
          reason: "Failed to process snippet",
        });
      }
    }

    const outcome = this.summarize(results);
    await appendActivityLog("snippet.bulk_exported", "snippet", {
      actorWallet: viewerWallet,
      metadata: {
        operation: "bulk_export",
        snippetIds: validIds,
        timestamp: new Date().toISOString(),
        outcomes: results.map((r) => ({
          snippetId: r.snippetId,
          status: r.status,
          code: r.code,
        })),
      },
    });

    return outcome;
  }

  /**
   * Bulk move: assigns multiple snippets to a target folder. The destination
   * folder must be owned by the caller. Each snippet is processed
   * independently; already-in-folder is treated as success (idempotent).
   */
  async bulkMoveSnippets(
    ids: unknown,
    folderId: string,
    callerWallet: string | null,
  ): Promise<BulkOperationResult> {
    if (!callerWallet) {
      throw new BulkOperationError("UNAUTHORIZED", "Authentication required");
    }
    if (typeof folderId !== "string" || folderId.trim().length === 0) {
      throw new BulkOperationError("VALIDATION_ERROR", "Invalid folder identifier");
    }

    const folder = await this.folderRepository.findById(folderId);
    if (!folder) {
      throw new BulkOperationError("NOT_FOUND", "Folder not found");
    }
    if (
      !folder.owner_wallet_address ||
      String(folder.owner_wallet_address).toUpperCase() !== callerWallet.toUpperCase()
    ) {
      throw new BulkOperationError(
        "FORBIDDEN",
        "Insufficient permissions for destination folder",
      );
    }

    const { validIds, invalidResults } = this.normalizeBulkIds(ids);
    const results: BulkItemResult[] = [...invalidResults];

    if (validIds.length > MAX_BULK_IDS) {
      throw new BulkOperationError(
        "VALIDATION_ERROR",
        `Too many snippet identifiers (max ${MAX_BULK_IDS})`,
      );
    }

    for (const id of validIds) {
      try {
        const snippet = await this.snippetRepository.findById(id);
        if (!snippet || snippet.deleted_at) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "NOT_FOUND",
            message: "Snippet not found or not accessible",
            reason: "Snippet not found or not accessible",
          });
          continue;
        }

        if (!this.isOwner(snippet, callerWallet)) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "FORBIDDEN",
            message: "Insufficient permissions",
            reason: "Insufficient permissions",
          });
          continue;
        }

        if (snippet.folder_id === folderId) {
          results.push({ snippetId: id, status: "success" });
          continue;
        }

        const updated = await this.snippetRepository.update(id, {
          folderId,
        } as any);
        if (!updated) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "PROCESSING_ERROR",
            message: "Failed to move snippet",
            reason: "Failed to move snippet",
          });
          continue;
        }

        results.push({ snippetId: id, status: "success" });
      } catch (error) {
        console.error("[Service] Bulk move item failed:", id, error);
        results.push({
          snippetId: id,
          status: "failed",
          code: "PROCESSING_ERROR",
          message: "Failed to process snippet",
          reason: "Failed to process snippet",
        });
      }
    }

    const outcome = this.summarize(results);
    await appendActivityLog("snippet.bulk_moved", "snippet", {
      actorWallet: callerWallet,
      metadata: {
        operation: "bulk_move",
        folderId,
        snippetIds: validIds,
        timestamp: new Date().toISOString(),
        outcomes: results.map((r) => ({
          snippetId: r.snippetId,
          status: r.status,
          code: r.code,
        })),
      },
    });

    return outcome;
  }

  /**
   * Bulk delete: soft-deletes each owned snippet independently. Already-deleted
   * owned snippets are treated as success (idempotent). Non-owned snippets are
   * reported as FORBIDDEN without leaking existence.
   */
  async bulkDeleteSnippets(
    ids: unknown,
    callerWallet: string | null,
  ): Promise<BulkOperationResult> {
    if (!callerWallet) {
      throw new BulkOperationError("UNAUTHORIZED", "Authentication required");
    }

    const { validIds, invalidResults } = this.normalizeBulkIds(ids);
    const results: BulkItemResult[] = [...invalidResults];

    if (validIds.length > MAX_BULK_IDS) {
      throw new BulkOperationError(
        "VALIDATION_ERROR",
        `Too many snippet identifiers (max ${MAX_BULK_IDS})`,
      );
    }

    for (const id of validIds) {
      try {
        const snippet = await this.snippetRepository.findById(id);
        if (!snippet) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "NOT_FOUND",
            message: "Snippet not found or not accessible",
            reason: "Snippet not found or not accessible",
          });
          continue;
        }

        if (!this.isOwner(snippet, callerWallet)) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "FORBIDDEN",
            message: "Insufficient permissions",
            reason: "Insufficient permissions",
          });
          continue;
        }

        if (snippet.deleted_at) {
          results.push({ snippetId: id, status: "success" });
          continue;
        }

        const deleted = await this.snippetRepository.softDelete(id, callerWallet);
        if (!deleted) {
          results.push({
            snippetId: id,
            status: "failed",
            code: "PROCESSING_ERROR",
            message: "Failed to delete snippet",
            reason: "Failed to delete snippet",
          });
          continue;
        }

        results.push({ snippetId: id, status: "success" });
      } catch (error) {
        console.error("[Service] Bulk delete item failed:", id, error);
        results.push({
          snippetId: id,
          status: "failed",
          code: "PROCESSING_ERROR",
          message: "Failed to process snippet",
          reason: "Failed to process snippet",
        });
      }
    }

    const outcome = this.summarize(results);
    await appendActivityLog("snippet.bulk_deleted", "snippet", {
      actorWallet: callerWallet,
      metadata: {
        operation: "bulk_delete",
        snippetIds: validIds,
        timestamp: new Date().toISOString(),
        outcomes: results.map((r) => ({
          snippetId: r.snippetId,
          status: r.status,
          code: r.code,
        })),
      },
    });

    return outcome;
  }

}
