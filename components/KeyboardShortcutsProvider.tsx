"use client";

import { useRouter } from "next/navigation";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";

export default function KeyboardShortcutsProvider() {
  const router = useRouter();

  useKeyboardShortcuts({
    onSaveSnippet: () => {
      // Trigger save if a snippet form is open via a submit button
      const saveButton = document.querySelector<HTMLButtonElement>(
        'button[type="submit"]'
      );
      saveButton?.click();
    },
    onOpenSearch: () => {
      const searchInput = document.querySelector<HTMLInputElement>(
        'input[type="search"], input[placeholder*="Search"]'
      );
      if (searchInput) {
        searchInput.focus();
      } else {
        router.push("/snippets");
      }
    },
    onCreateSnippet: () => {
      router.push("/snippets");
    },
  });

  return null;
}
