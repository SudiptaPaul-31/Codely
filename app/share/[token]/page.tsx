"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { AlertCircle, Loader2 } from "lucide-react";
import { ReadOnlySnippetPreview } from "@/components/ReadOnlySnippetPreview";
import {
  getSnippetCode,
  type SnippetPreviewData,
  type VerificationStatusSnapshot,
} from "@/lib/snippet-preview";

interface SharedSnippetResponse {
  snippet?: SnippetPreviewData & { description?: string | null };
  isReadOnly?: boolean;
  error?: string;
}

interface VerificationResponse {
  verification?: VerificationStatusSnapshot;
  error?: string;
}

export default function SharedSnippetPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;

  const [snippet, setSnippet] = useState<SnippetPreviewData | null>(null);
  const [verification, setVerification] =
    useState<VerificationStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;

    let active = true;

    async function load() {
      setLoading(true);
      setError(null);

      try {
        const snippetRes = await fetch(
          `/api/snippets/shared/${encodeURIComponent(token)}`,
        );
        const snippetData = (await snippetRes
          .json()
          .catch(() => null)) as SharedSnippetResponse | null;

        if (!snippetRes.ok || !snippetData?.snippet) {
          throw new Error(
            snippetData?.error || "This share link is invalid or has expired.",
          );
        }

        if (!active) return;
        const raw = snippetData.snippet as SnippetPreviewData & {
          code?: string | null;
        };
        setSnippet({
          id: raw.id,
          title: raw.title,
          description: raw.description ?? null,
          code: getSnippetCode(raw),
          language: raw.language ?? null,
          owner_wallet_address: raw.owner_wallet_address ?? null,
          created_at: raw.created_at ?? null,
          updated_at: raw.updated_at ?? null,
          visibility: "public",
        });
      } catch (reason) {
        if (!active) return;
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not load this shared snippet.",
        );
      }

      if (active) setLoading(false);
    }

    void load();
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    if (!snippet) return;

    let active = true;

    async function loadVerification() {
      if (!snippet) return;
      try {
        const res = await fetch(
          `/api/snippets/${encodeURIComponent(snippet.id)}/public-verification`,
        );
        const data = (await res
          .json()
          .catch(() => null)) as VerificationResponse | null;

        if (!active) return;
        setVerification(
          data?.verification ?? {
            status: "unverifiable",
            failureReason: "verification_record_missing",
          },
        );
      } catch {
        if (!active) return;
        setVerification({
          status: "unverifiable",
          failureReason: "verification_lookup_failed",
        });
      }
    }

    void loadVerification();
    return () => {
      active = false;
    };
  }, [snippet?.id]);

  const shareUrl = useMemo(
    () => (typeof window !== "undefined" ? window.location.href : ""),
    [],
  );

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-300">
        <div className="flex flex-col items-center gap-3">
          <Loader2
            className="h-8 w-8 animate-spin text-purple-400"
            aria-hidden="true"
          />
          <p>Loading shared snippet...</p>
        </div>
      </div>
    );
  }

  if (error || !snippet) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
        <div
          role="alert"
          className="flex max-w-md flex-col items-center gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-6 text-center text-rose-200"
        >
          <AlertCircle className="h-8 w-8" aria-hidden="true" />
          <h1 className="text-lg font-semibold">Unable to open this snippet</h1>
          <p className="text-sm">
            {error ?? "This share link is invalid or has expired."}
          </p>
          <Link
            href="/"
            className="text-sm underline underline-offset-2 hover:text-rose-100"
          >
            Go to Codely
          </Link>
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-slate-950 px-3 py-6 text-slate-100 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-3xl">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/"
            className="text-sm font-medium text-purple-300 hover:text-purple-200"
          >
            ← Codely
          </Link>
          <p className="text-xs text-slate-400">
            Public read-only preview
            {shareUrl ? ` · ${shareUrl}` : ""}
          </p>
        </header>

        <ReadOnlySnippetPreview
          snippet={snippet ? (snippet as SnippetPreviewData) : null}
          verification={verification}
          copyEnabled
        />

        <p className="mt-3 text-center text-[11px] text-slate-500">
          This snippet was shared with you. You can copy the code, but you
          cannot edit or save it here.
        </p>
      </div>
    </main>
  );
}
