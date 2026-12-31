"use client";
import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Search, Trash2, Upload } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useWorkspace } from "@/components/providers";
import {
  Empty,
  ErrorState,
  FileLabel,
  PageHeader,
  Status,
} from "@/components/ui";
import { api, DEMO, DocumentRecord, downloadLink } from "@/lib/api";

const PAGE = 25;

export default function DocumentsPage() {
  const { workspaceId } = useWorkspace();
  return <Documents key={workspaceId} workspaceId={workspaceId} />;
}
function Documents({ workspaceId }: { workspaceId: string }) {
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [deleting, setDeleting] = useState<DocumentRecord | null>(null);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["documents", workspaceId, offset],
    queryFn: () =>
      api<DocumentRecord[]>(
        // One more than a page, to know whether there is a next one.
        `/documents?workspace_id=${workspaceId}&limit=${PAGE + 1}&offset=${offset}`,
      ),
    enabled: !!workspaceId,
    refetchInterval: 5000,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api<void>(`/documents/${id}?workspace_id=${workspaceId}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      setDeleting(null);
      void client.invalidateQueries({ queryKey: ["documents", workspaceId] });
      void client.invalidateQueries({ queryKey: ["stats", workspaceId] });
    },
  });
  // Deleting the last document on a page leaves it empty. Step back to one that has some.
  if (offset > 0 && query.data?.length === 0) setOffset(offset - PAGE);
  const documents = (query.data ?? [])
    .slice(0, PAGE)
    .filter((d) => d.filename.toLowerCase().includes(search.toLowerCase()));
  return (
    <>
      <PageHeader
        title="Documents"
        description="The files your answers come from."
        action={
          <Link className="button primary" href="/upload">
            <Upload size={16} /> Upload documents
          </Link>
        }
      />
      <ErrorState error={query.error} />
      <section className="panel">
        <div className="section-heading">
          <h2>All documents</h2>
          <div className="search-input">
            <Search size={17} />
            <input
              aria-label="Filter by name"
              placeholder="Filter by name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        {!workspaceId ? (
          <Empty
            title="Select a workspace"
            text="Create one in the sidebar to start."
          />
        ) : query.isPending ? (
          <p className="loading">Loading documents...</p>
        ) : !documents.length ? (
          search ? (
            <Empty title="No matches" text="Try another name or page." />
          ) : (
            <Empty
              title="No documents yet"
              text={`Upload ${DEMO ? "DOCX" : "PDF, DOCX"} or TXT files.`}
              href="/upload"
              label="Add documents"
            />
          )
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Status</th>
                  <th>Passages</th>
                  <th>Uploaded</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => (
                  <tr key={doc.id}>
                    <td>
                      <FileLabel document={doc} />
                      {doc.error_message && (
                        <p className="document-error">{doc.error_message}</p>
                      )}
                    </td>
                    <td>
                      <Status status={doc.status} />
                    </td>
                    <td>{doc.chunk_count}</td>
                    <td className="date-cell">
                      {new Date(doc.created_at).toLocaleDateString()}
                    </td>
                    <td>
                      <div className="flex gap-1">
                        <a
                          className="icon-button"
                          title="Download original"
                          aria-label={`Download ${doc.filename}`}
                          {...downloadLink(doc.id, workspaceId, doc.filename)}
                        >
                          <Download size={17} />
                        </a>
                        <button
                          className="icon-button danger"
                          aria-label={`Delete ${doc.filename}`}
                          onClick={() => {
                            remove.reset();
                            setDeleting(doc);
                          }}
                        >
                          <Trash2 size={17} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!!workspaceId && (
          <div className="pagination">
            <span>Page {offset / PAGE + 1}</span>
            <div className="flex gap-2">
              <button
                className="button secondary"
                disabled={!offset}
                onClick={() => setOffset(offset - PAGE)}
              >
                Previous
              </button>
              <button
                className="button secondary"
                disabled={(query.data?.length || 0) <= PAGE}
                onClick={() => setOffset(offset + PAGE)}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
      {deleting && (
        <ConfirmDialog
          title="Delete this document?"
          action="Delete document"
          busyAction="Deleting..."
          busy={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate(deleting.id)}
          onCancel={() => setDeleting(null)}
        >
          <strong>{deleting.filename}</strong> will be removed. Past answers
          that used it stay in your conversations.
        </ConfirmDialog>
      )}
    </>
  );
}
