"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import type { Citation } from "@/lib/api";

/** The answer followed by its sources, ready to paste in an email or report. */
export function answerText(content: string, citations: Citation[]) {
  const sources = [
    ...new Set(
      citations.map((c) =>
        c.page_number === null
          ? c.filename
          : `${c.filename}, page ${c.page_number}`,
      ),
    ),
  ];
  if (!sources.length) return content;
  return `${content}\n\n${sources.length === 1 ? "Source" : "Sources"}: ${sources.join("; ")}`;
}

export function CopyAnswer({
  content,
  citations,
}: {
  content: string;
  citations: Citation[];
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      type="button"
      className="copy-answer"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(answerText(content, citations));
          setState("copied");
        } catch {
          setState("failed");
        }
        setTimeout(() => setState("idle"), 2000);
      }}
    >
      {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
      <span aria-live="polite">
        {state === "copied"
          ? "Copied"
          : state === "failed"
            ? "Could not copy"
            : "Copy"}
      </span>
    </button>
  );
}
