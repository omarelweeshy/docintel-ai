"use client";
import { FileText, ChevronDown, Download } from "lucide-react";
import { Citation, downloadLink } from "@/lib/api";
export function Citations({
  citations,
  workspaceId,
}: {
  citations: Citation[];
  workspaceId: string;
}) {
  if (!citations.length) return null;
  return (
    <div className="citations">
      <p>
        SOURCES <span>{citations.length}</span>
      </p>
      {citations.map((citation, index) => (
        <details key={citation.chunk_id} className="citation-card">
          <summary>
            <span className="citation-number">{index + 1}</span>
            <FileText size={15} />
            <strong>{citation.filename}</strong>
            <span className="citation-page">
              {citation.page_number !== null
                ? `Page ${citation.page_number}`
                : "Passage"}
            </span>
            <ChevronDown size={15} />
          </summary>
          <div className="citation-content">
            <blockquote dir="auto">{citation.snippet}</blockquote>
            <a
              {...downloadLink(
                citation.document_id,
                workspaceId,
                citation.filename,
              )}
            >
              <Download size={14} />
              Download document
            </a>
            <small>
              Saved with the answer. Deleted files cannot be downloaded.
            </small>
          </div>
        </details>
      ))}
    </div>
  );
}
