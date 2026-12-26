"use client";

import { useEffect } from "react";

export interface KeyboardShortcutHandlers {
  onSaveSnippet?: () => void;
  onOpenSearch?: () => void;
  onCreateSnippet?: () => void;
}

export function useKeyboardShortcuts(handlers: KeyboardShortcutHandlers) {
  const { onSaveSnippet, onOpenSearch, onCreateSnippet } = handlers;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const isMod = event.ctrlKey || event.metaKey;
      if (!isMod) return;

      const key = event.key.toLowerCase();

      if (key === "s" && onSaveSnippet) {
        event.preventDefault();
        onSaveSnippet();
      } else if (key === "k" && onOpenSearch) {
        event.preventDefault();
        onOpenSearch();
      } else if (key === "n" && onCreateSnippet) {
        event.preventDefault();
        onCreateSnippet();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onSaveSnippet, onOpenSearch, onCreateSnippet]);
}

export default useKeyboardShortcuts;
