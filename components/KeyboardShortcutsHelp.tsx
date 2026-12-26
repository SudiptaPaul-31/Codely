"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Keyboard } from "lucide-react";

const SHORTCUTS = [
  { keys: "Ctrl + S", label: "Save snippet" },
  { keys: "Ctrl + K", label: "Open search" },
  { keys: "Ctrl + N", label: "Create snippet" },
];

export default function KeyboardShortcutsHelp() {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts"
        >
          <Keyboard className="w-4 h-4" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Keyboard Shortcuts</DialogTitle>
        </DialogHeader>
        <ul className="space-y-2">
          {SHORTCUTS.map((shortcut) => (
            <li
              key={shortcut.keys}
              className="flex items-center justify-between gap-4"
            >
              <span className="text-sm text-slate-700 dark:text-slate-200">
                {shortcut.label}
              </span>
              <kbd className="rounded border px-2 py-1 text-xs font-mono">
                {shortcut.keys}
              </kbd>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-slate-500">
          Non-keyboard users can use the buttons throughout the app to perform
          the same actions.
        </p>
      </DialogContent>
    </Dialog>
  );
}
