"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  ShieldCheck,
  ShieldX,
  HelpCircle,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  copyButtonLabel,
  copyTextToClipboard,
  copyResetDelay,
  describeVerificationFailure,
  formatPreviewDate,
  getPreviewLanguageLabel,
  getSnippetCode,
  getWalletDisplay,
  isVerificationConfirmed,
  isVerificationFailed,
  isVerificationPending,
  isVerificationUnverifiable,
  snippetPreviewLoadingMessage,
  verificationStatusIconName,
  verificationStatusLabel,
  type ClipboardResult,
  type SnippetPreviewData,
  type VerificationStatusSnapshot,
} from "@/lib/snippet-preview";

export type ReadOnlySnippetPreviewProps = {
  /** Full snippet data. The component renders read-only and never edits it. */
  snippet: SnippetPreviewData | null | undefined;
  /** Optional on-chain verification record from the existing service. */
  verification?: VerificationStatusSnapshot | null;
  /** When false, the copy button is disabled (e.g. the content is not shareable). */
  copyEnabled?: boolean;
  /** Called after a successful copy, e.g. to update parent state. */
  onCopied?: (codeLength: number) => void;
  /** Optional callback invoked when the wallet link is clicked. */
  onWalletClick?: (walletAddress: string) => void;
  /** Optional className applied to the outer wrapper. */
  className?: string;
  /** When true, the component shows a loading placeholder for the snippet. */
  loading?: boolean;
  /** Accessible name for the code panel, e.g. the snippet title. */
  codePanelLabel?: string;
  /** Optional id for the outer section. */
  id?: string;
};

type CopyState = "idle" | "copied" | "error";

const WALLET_EXPLORER_BASE = "https://stellar-expert.com/account/";

function WalletExplorerLink({
  walletAddress,
  onWalletClick,
}: {
  walletAddress: string;
  onWalletClick?: (address: string) => void;
}) {
  const href = `${WALLET_EXPLORER_BASE}${walletAddress}`;

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (onWalletClick) {
                event.preventDefault();
                onWalletClick(walletAddress);
              }
            }}
            aria-label={`Open ${walletAddress} in Stellar explorer`}
            className="inline-flex items-center gap-1 font-mono text-xs text-cyan-300 underline-offset-2 hover:text-cyan-200 hover:underline"
          >
            {walletAddress.slice(0, 6)}...{walletAddress.slice(-4)}
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[280px]">
          <p className="font-mono text-[11px] break-all">{walletAddress}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Opens the wallet in Stellar Expert (new tab).
          </p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function VerificationStatus({
  verification,
}: {
  verification?: VerificationStatusSnapshot | null;
}) {
  const status = verification?.status ?? null;
  const iconName = verificationStatusIconName(status);
  const Icon =
    iconName === "shield-check"
      ? ShieldCheck
      : iconName === "x-circle"
        ? ShieldX
        : iconName === "loader"
          ? Loader2
          : HelpCircle;

  const isPending = isVerificationPending(status);
  const isFailed = isVerificationFailed(status);
  const isUnverifiable = isVerificationUnverifiable(status);
  const isConfirmed = isVerificationConfirmed(status);

  const tone = cn(
    "inline-flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
    isConfirmed && "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
    isPending && "border-amber-500/40 bg-amber-500/10 text-amber-200",
    (isFailed || isUnverifiable) &&
      "border-rose-500/40 bg-rose-500/10 text-rose-200",
    !isConfirmed &&
      !isPending &&
      !isFailed &&
      !isUnverifiable &&
      "border-slate-600 bg-slate-800/50 text-slate-300",
  );

  const reasonText =
    isFailed || isUnverifiable
      ? describeVerificationFailure(status, verification?.failureReason)
      : null;

  const checkedAt =
    verification?.verificationTimestamp ?? verification?.lastCheckedAt;

  return (
    <div className={tone} role="status" aria-live="polite">
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 h-4 w-4 shrink-0", isPending && "animate-spin")}
      />
      <div className="min-w-0">
        <p className="font-semibold">{verificationStatusLabel(status)}</p>
        {reasonText && (
          <p className="mt-0.5 text-[11px] leading-snug">{reasonText}</p>
        )}
        {isConfirmed && (
          <p className="mt-0.5 text-[11px] leading-snug">
            Ownership was verified against Stellar
            {verifiedAtLabel(checkedAt) && ` on ${verifiedAtLabel(checkedAt)}`}
            {typeof verification?.ledgerReference === "number" && (
              <> (ledger {verification.ledgerReference})</>
            )}
          </p>
        )}
        {isPending && (
          <p className="mt-0.5 text-[11px] leading-snug">
            This page shows the latest known status. It will refresh when new
            verification data is available.
          </p>
        )}
        {!isConfirmed && !isPending && !isFailed && !isUnverifiable && (
          <p className="mt-0.5 text-[11px] leading-snug">
            No verification record is available for this snippet.
          </p>
        )}
        {checkedAt && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Last checked {formatPreviewDate(checkedAt)}
          </p>
        )}
      </div>
    </div>
  );
}

function verifiedAtLabel(value?: string | null): string | null {
  if (!value) return null;
  const formatted = formatPreviewDate(value);
  return formatted === "Unknown date" ? null : formatted;
}

export function ReadOnlySnippetPreview({
  snippet,
  verification = null,
  copyEnabled = true,
  onCopied,
  onWalletClick,
  className,
  loading = false,
  codePanelLabel,
  id,
}: ReadOnlySnippetPreviewProps) {
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const [copyError, setCopyError] = useState<string | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const code = useMemo(() => getSnippetCode(snippet), [snippet]);
  const languageLabel = useMemo(
    () => getPreviewLanguageLabel(snippet?.language),
    [snippet?.language],
  );
  const wallet = useMemo(
    () => getWalletDisplay(snippet?.owner_wallet_address),
    [snippet?.owner_wallet_address],
  );
  const hasCode = code.length > 0;

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    };
  }, []);

  const resetCopyState = useCallback(() => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setCopyState("idle");
      setCopyError(null);
    }, copyResetDelay());
  }, []);

  const handleCopy = useCallback(async () => {
    if (!copyEnabled) return;

    if (!hasCode) {
      setCopyState("error");
      setCopyError("There is no code to copy yet.");
      return;
    }

    setCopyState("idle");
    setCopyError(null);

    const result: ClipboardResult = await copyTextToClipboard(code);

    if (result.copied) {
      setCopyState("copied");
      onCopied?.(code.length);
      resetCopyState();
    } else {
      setCopyState("error");
      setCopyError(result.error ?? "The clipboard was not available.");
    }
  }, [code, copyEnabled, hasCode, onCopied, resetCopyState]);

  const lines = useMemo(() => {
    if (!hasCode) return [];
    const rawLines = code.split("\n");
    // Keep the final empty string out of the render so a trailing newline
    // does not add an extra empty row.
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
      rawLines.pop();
    }
    return rawLines;
  }, [code, hasCode]);

  if (loading) {
    return (
      <div
        className={cn(
          "rounded-xl border border-slate-700 bg-slate-900/60 p-4",
          className,
        )}
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {snippetPreviewLoadingMessage()}
        </div>
        <div className="mt-3 space-y-2" aria-hidden="true">
          <div className="h-3 w-1/3 rounded bg-slate-800" />
          <div className="h-3 w-2/3 rounded bg-slate-800" />
          <div className="h-3 w-1/2 rounded bg-slate-800" />
        </div>
      </div>
    );
  }

  if (!snippet) {
    return (
      <div
        className={cn(
          "rounded-xl border border-slate-700 bg-slate-900/60 p-6 text-center",
          className,
        )}
        role="alert"
      >
        <AlertCircle
          className="mx-auto h-6 w-6 text-rose-400"
          aria-hidden="true"
        />
        <p className="mt-2 text-sm font-medium text-slate-200">
          Snippet preview is unavailable.
        </p>
        <p className="mt-1 text-xs text-slate-400">
          The snippet could not be loaded or its data is incomplete.
        </p>
      </div>
    );
  }

  const description = (snippet.description ?? "").trim();

  return (
    <section
      id={id}
      aria-label={`${snippet.title || "Snippet"} preview`}
      className={cn(
        "overflow-hidden rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-sm",
        className,
      )}
    >
      <header className="border-b border-slate-800 bg-slate-950/60 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-white sm:text-lg">
              {snippet.title || "Untitled snippet"}
            </h2>
            {description && (
              <p className="mt-1 line-clamp-2 text-xs text-slate-400">
                {description}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <LanguageBadge language={snippet.language} label={languageLabel} />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-800/80 pt-3 text-xs">
          {wallet.full ? (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-slate-400">
              <span aria-hidden="true">Author:</span>
              <WalletExplorerLink
                walletAddress={wallet.full}
                onWalletClick={onWalletClick}
              />
              <span className="sr-only"> Full address: {wallet.full}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <span aria-hidden="true">Author:</span>
              <span>Unknown</span>
            </span>
          )}

          {snippet.created_at && (
            <span className="text-slate-500">
              Created {formatPreviewDate(snippet.created_at)}
            </span>
          )}

          {snippet.visibility && (
            <span className="inline-flex items-center rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
              {snippet.visibility}
            </span>
          )}
        </div>
      </header>

      <div className="relative">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-2 sm:px-4">
          <p className="min-w-0 truncate font-mono text-[11px] uppercase tracking-wide text-slate-400">
            {codePanelLabel ?? "Code"}
            <span className="ml-2 normal-case tracking-normal text-slate-500">
              {languageLabel}
            </span>
          </p>

          <div className="flex shrink-0 items-center gap-2">
            <CopyButton
              state={copyState}
              disabled={!copyEnabled}
              error={copyError}
              onClick={handleCopy}
            />
          </div>
        </div>

        {!hasCode ? (
          <div
            className="px-4 py-10 text-center"
            role="status"
            aria-live="polite"
          >
            <p className="text-sm font-medium text-slate-300">
              No code to display.
            </p>
            <p className="mt-1 text-xs text-slate-400">
              This snippet has empty or missing code.
            </p>
          </div>
        ) : (
          <CodeBlock
            lines={lines}
            label={
              codePanelLabel ?? `Code of ${snippet.title || "this snippet"}`
            }
            language={languageLabel}
          />
        )}
      </div>

      <div className="border-t border-slate-800 bg-slate-950/40 px-4 py-3 sm:px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Blockchain verification
            </h3>
            <VerificationStatus verification={verification} />
          </div>
          <p className="max-w-xs text-[11px] leading-snug text-slate-500 sm:max-w-[40%]">
            Read-only preview. The code is shown as stored; it cannot be edited
            here. Verification reflects the latest on-chain record.
          </p>
        </div>
      </div>
    </section>
  );
}

function LanguageBadge({
  language,
  label,
}: {
  language?: string | null;
  label: string;
}) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-purple-500/40 bg-purple-500/15 px-2.5 py-1 text-[11px] font-medium text-purple-200"
      data-testid="language-badge"
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-full bg-purple-400"
      />
      <span data-testid="language-label">{label}</span>
      <span className="sr-only"> Language: {language || "unknown"}</span>
    </span>
  );
}

function CopyButton({
  state,
  disabled,
  error,
  onClick,
}: {
  state: CopyState;
  disabled: boolean;
  error: string | null;
  onClick: () => void;
}) {
  const label = copyButtonLabel(state);

  return (
    <span className="inline-flex items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        data-testid="copy-code-button"
        data-copy-state={state}
        className="h-8 gap-1.5 border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
      >
        {state === "copied" ? (
          <>
            <Check
              className="h-3.5 w-3.5 text-emerald-400"
              aria-hidden="true"
            />
            Copied
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy code
          </>
        )}
      </Button>
      {state === "error" && (
        <span
          role="alert"
          className="max-w-[16rem] text-[11px] text-rose-300"
          data-testid="copy-error"
        >
          {error}
        </span>
      )}
      {state === "copied" && (
        <span
          className="text-[11px] font-medium text-emerald-400"
          data-testid="copy-success"
        >
          Copied to clipboard
        </span>
      )}
    </span>
  );
}

function CodeBlock({
  lines,
  label,
  language,
}: {
  lines: string[];
  label: string;
  language: string;
}) {
  return (
    <div className="max-h-[24rem] overflow-auto bg-slate-950">
      <pre
        className="m-0 min-w-full p-4 font-mono text-[12px] leading-relaxed text-slate-200 sm:text-[13px]"
        tabIndex={0}
        role="group"
        aria-label={label}
        data-testid="code-block"
        data-line-count={lines.length}
      >
        <code>
          {lines.map((line, index) => (
            <span
              key={`line-${index}`}
              className="block whitespace-pre break-all"
            >
              <span
                aria-hidden="true"
                className="mr-3 inline-block w-6 shrink-0 select-none text-right text-slate-600"
              >
                {index + 1}
              </span>
              <span className="text-slate-200">
                {line.length === 0 ? "\u200B" : line}
              </span>
            </span>
          ))}
        </code>
      </pre>
      <p className="sr-only">
        {`Language: ${language}. ${lines.length} lines of read-only code.`}
      </p>
    </div>
  );
}

export default ReadOnlySnippetPreview;
