import { FolderRepository } from "./folder.repository";
import { CreateFolderDTO, UpdateFolderDTO } from "./folder.validator";

export type FolderErrorCode = "NOT_FOUND" | "FORBIDDEN" | "VALIDATION_ERROR" | "PROCESSING_ERROR";

export class FolderServiceError extends Error {
  constructor(
    public readonly code: FolderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FolderServiceError";
  }
}

export class FolderService {
  constructor(private readonly repo: FolderRepository) {}

  /**
   * Validates that the caller may access the given folder.
   * Throws a typed error with a `code` property so bulk routes can map it to
   * standardized per-item codes. Non-owners receive FORBIDDEN (never NOT_FOUND)
   * so the existence of a folder is not disclosed to unauthorized callers.
   */
  async assertFolderAccess(folderId: string, callerWallet: string) {
    if (!folderId || typeof folderId !== "string") {
      throw new FolderServiceError("VALIDATION_ERROR", "Invalid folder id");
    }

    let folder;
    try {
      folder = await this.repo.findById(folderId);
    } catch (err) {
      throw new FolderServiceError("PROCESSING_ERROR", "Failed to load folder");
    }

    if (!folder) {
      throw new FolderServiceError("NOT_FOUND", "Folder not found");
    }

    if (folder.owner_wallet_address !== callerWallet) {
      throw new FolderServiceError("FORBIDDEN", "Insufficient permissions");
    }

    return folder;
  }

  /**
   * Moves a snippet to the target folder (or removes it from any folder when
   * folderId is null). Validates destination folder access before delegating
   * to the repository. Safe to retry: assigning the same folder twice is a no-op.
   */
  async moveSnippetToFolder(snippetId: string, folderId: string | null, callerWallet: string) {
    if (!snippetId || typeof snippetId !== "string") {
      throw new FolderServiceError("VALIDATION_ERROR", "Invalid snippet id");
    }

    if (folderId !== null) {
      await this.assertFolderAccess(folderId, callerWallet);
    }

    try {
      return await this.repo.moveSnippetToFolder(snippetId, folderId, callerWallet);
    } catch (err) {
      if (err instanceof FolderServiceError) throw err;
      throw new FolderServiceError("PROCESSING_ERROR", "Failed to move snippet to folder");
    }
  }

  async getFoldersByOwner(ownerWallet: string) {
    try {
      return await this.repo.findByOwner(ownerWallet);
    } catch (err) {
      throw new Error("Failed to fetch folders");
    }
  }

  async getFolderById(id: string) {
    try {
      const folder = await this.repo.findById(id);
      if (!folder) throw new Error("Folder not found");
      return folder;
    } catch (err) {
      if (err instanceof Error && err.message === "Folder not found") throw err;
      throw new Error("Failed to fetch folder");
    }
  }

  async createFolder(data: CreateFolderDTO, ownerWallet: string) {
    try {
      return await this.repo.create(data, ownerWallet);
    } catch (err) {
      throw new Error("Failed to create folder");
    }
  }

  async updateFolder(id: string, data: UpdateFolderDTO, callerWallet: string) {
    try {
      const isOwner = await this.repo.isOwner(id, callerWallet);
      if (!isOwner) throw new Error("Unauthorized: caller is not the folder owner");
      const updated = await this.repo.update(id, data);
      if (!updated) throw new Error("Folder not found");
      return updated;
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("Failed to update folder");
    }
  }

  async deleteFolder(id: string, callerWallet: string) {
    try {
      const isOwner = await this.repo.isOwner(id, callerWallet);
      if (!isOwner) throw new Error("Unauthorized: caller is not the folder owner");
      return await this.repo.delete(id);
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("Failed to delete folder");
    }
  }

  async addSnippet(folderId: string, snippetId: string, callerWallet: string) {
    try {
      const isOwner = await this.repo.isOwner(folderId, callerWallet);
      if (!isOwner) throw new Error("Unauthorized: caller is not the folder owner");
      return await this.repo.addSnippet(folderId, snippetId);
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("Failed to add snippet to folder");
    }
  }

  async removeSnippet(folderId: string, snippetId: string, callerWallet: string) {
    try {
      const isOwner = await this.repo.isOwner(folderId, callerWallet);
      if (!isOwner) throw new Error("Unauthorized: caller is not the folder owner");
      return await this.repo.removeSnippet(folderId, snippetId);
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("Failed to remove snippet from folder");
    }
  }

  async getSnippets(folderId: string, callerWallet: string) {
    try {
      const folder = await this.repo.findById(folderId);
      if (!folder) throw new Error("Folder not found");

      if (folder.owner_wallet_address !== callerWallet) {
        throw new Error("Unauthorized: this folder is private");
      }

      return await this.repo.getSnippets(folderId);
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("Failed to fetch folder snippets");
    }
  }
}
