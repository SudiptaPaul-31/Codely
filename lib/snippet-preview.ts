import { getLanguageLabel, isKnownLanguage } from "@/lib/languages";

export type ShareVisibility = "public" | "shared" | "private";

/** Data the read-only preview needs. It works with API DTOs and local state. */
export interface SnippetPreviewData {
  id: string;
  title?: string | null;
  description?: string | null;
  /** Code may be missing while a snippet is loading or is empty. */
  code?: string | null;
  language?: string | null;
  owner_wallet_address?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  visibility?: ShareVisibility | null;
  /** Optional author display name when the wallet has no public name. */
  contributor?: string | null;
}

export interface VerificationStatusSnapshot {
  status:
    | "pending"
    | "confirmed"
    | "failed"
    | "unverifiable"
    | "retry_scheduled"
    | string
    | null
    | undefined;
  failureReason?: string | null;
  ledgerReference?: number | null;
  verificationTimestamp?: string | null;
  lastCheckedAt?: string | null;
}

export interface ClipboardResult {
  copied: boolean;
  error?: string;
}

export type CopyState = "idle" | "copied" | "error";

const CLIPBOARD_ERROR_MESSAGE =
  "Could not copy the code. Copy it manually from the code panel.";

/**
 * Return the snippet code, or an empty string when the code is missing.
 * Never returns undefined, so callers can safely render and copy.
 */
export function getSnippetCode(
  data: SnippetPreviewData | null | undefined,
): string {
  const code = data?.code;
  return typeof code === "string" ? code : "";
}

/**
 * Language label with a safe fallback for missing or unknown language values.
 */
export function getPreviewLanguageLabel(
  language: string | null | undefined,
): string {
  const trimmed = (language ?? "").trim();
  if (!trimmed) return "Plain Text";
  return isKnownLanguage(trimmed) ? getLanguageLabel(trimmed) : trimmed;
}

/**
 * Format a Stellar wallet address for display while keeping it selectable
 * and complete in the title/aria-label.
 */
export function formatWalletAddress(
  walletAddress: string | null | undefined,
): string | null {
  const trimmed = (walletAddress ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.length <= 12) return trimmed;
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

export function getWalletDisplay(walletAddress: string | null | undefined): {
  short: string | null;
  full: string | null;
} {
  const full = (walletAddress ?? "").trim() || null;
  if (!full) return { short: null, full: null };
  return { short: formatWalletAddress(full), full };
}

/**
 * Copy text with the Clipboard API and a legacy `execCommand` fallback.
 * Returns a result object instead of throwing, so callers can show error
 * feedback without try/catch boilerplate.
 */
export async function copyTextToClipboard(
  text: string,
): Promise<ClipboardResult> {
  if (!text) {
    return { copied: false, error: CLIPBOARD_ERROR_MESSAGE };
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return { copied: true };
    }
  } catch {
    // Fall through to the legacy method below.
  }

  try {
    if (typeof document === "undefined") {
      return { copied: false, error: CLIPBOARD_ERROR_MESSAGE };
    }

    const textArea = document.createElement("textarea");
    textArea.value = text;
    textArea.setAttribute("readonly", "");
    textArea.style.position = "fixed";
    textArea.style.top = "0";
    textArea.style.left = "-9999px";
    document.body.appendChild(textArea);
    try {
      textArea.focus();
      textArea.select();
      const succeeded = document.execCommand("copy");
      if (!succeeded) {
        return { copied: false, error: CLIPBOARD_ERROR_MESSAGE };
      }
      return { copied: true };
    } finally {
      document.body.removeChild(textArea);
    }
  } catch {
    return { copied: false, error: CLIPBOARD_ERROR_MESSAGE };
  }
}

/** Delay a pending copy-state reset. */
export function copyResetDelay(): number {
  return 2500;
}

/**
 * Format an ISO timestamp for the UI, returning a readable fallback when the
 * value is missing or invalid.
 */
export function formatPreviewDate(
  value: string | null | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (!value) return "Unknown date";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(options ?? {}),
  });
}

export function isVerificationConfirmed(
  status: VerificationStatusSnapshot["status"],
): boolean {
  return status === "confirmed";
}

export function isVerificationPending(
  status: VerificationStatusSnapshot["status"],
): boolean {
  return status === "pending" || status === "retry_scheduled";
}

export function isVerificationFailed(
  status: VerificationStatusSnapshot["status"],
): boolean {
  return status === "failed";
}

export function isVerificationUnverifiable(
  status: VerificationStatusSnapshot["status"],
): boolean {
  return status === "unverifiable";
}

export function describeVerificationFailure(
  status: VerificationStatusSnapshot["status"],
  failureReason: string | null | undefined,
): string | null {
  if (!isVerificationFailed(status) && !isVerificationUnverifiable(status)) {
    return null;
  }

  switch (failureReason) {
    case "transaction_missing":
      return "The Stellar transaction for this snippet was not found.";
    case "transaction_failed":
      return "The Stellar transaction was not successful.";
    case "wrong_network":
      return "The transaction is on a different Stellar network.";
    case "operation_mismatch":
      return "The transaction does not match this snippet.";
    case "expected_operation_unestablished":
      return "This snippet has no trusted blockchain operation metadata.";
    case "transaction_hash_missing":
      return "No transaction is linked to this snippet.";
    case "retry_exhausted":
      return "Verification could not be completed after several attempts.";
    case "horizon_unavailable":
    case "rpc_unavailable":
    case "network_timeout":
    case "network_error":
    case "rate_limited":
    case "transient_upstream_error":
    case "verification_lookup_timeout":
      return "The blockchain network is temporarily unavailable.";
    default:
      return failureReason ?? "Verification is unavailable.";
  }
}

export function verificationStatusLabel(
  status: VerificationStatusSnapshot["status"],
): string {
  switch (status) {
    case "confirmed":
      return "Verified on-chain";
    case "pending":
      return "Verification pending";
    case "retry_scheduled":
      return "Retry scheduled";
    case "failed":
      return "Verification failed";
    case "unverifiable":
      return "Not verified";
    default:
      return "Verification unavailable";
  }
}

export function verificationStatusIconName(
  status: VerificationStatusSnapshot["status"],
): "shield-check" | "loader" | "x-circle" | "help-circle" {
  if (isVerificationConfirmed(status)) return "shield-check";
  if (isVerificationPending(status)) return "loader";
  if (isVerificationFailed(status)) return "x-circle";
  return "help-circle";
}

/**
 * Stable aria/label for the copy button state.
 */
export function copyButtonLabel(state: CopyState): string {
  switch (state) {
    case "copied":
      return "Code copied to clipboard";
    case "error":
      return "Copy failed";
    default:
      return "Copy code";
  }
}

export function snippetPreviewLoadingMessage(): string {
  return "Loading snippet preview...";
}
