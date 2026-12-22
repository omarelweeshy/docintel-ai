"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Upload,
  Files,
  Layers3,
  CheckCircle2,
  Clock3,
  ArrowRight,
} from "lucide-react";
import { useWorkspace } from "@/components/providers";
import {
  Empty,
  ErrorState,
  FileLabel,
  PageHeader,
  Status,
} from "@/components/ui";
import { api, DocumentRecord, Stats } from "@/lib/api";

export default function Dashboard() {
  const { workspaceId, loading } = useWorkspace();
  const stats = useQuery({
    queryKey: ["stats", workspaceId],
    queryFn: () => api<Stats>(`/workspaces/${workspaceId}/stats`),
    enabled: !!workspaceId,
    refetchInterval: 5000,
  });
  const docs = useQuery({
    queryKey: ["documents", workspaceId, "recent"],
    queryFn: () =>
      api<DocumentRecord[]>(`/documents?workspace_id=${workspaceId}&limit=5`),
    enabled: !!workspaceId,
    refetchInterval: 5000,
  });
  return (
    <>
      <PageHeader
        title="Overview"
        description="Your documents at a glance."
        action={
          <Link className="button primary" href="/upload">
            <Upload size={16} /> Upload documents
          </Link>
        }
      />
      <section className="hero-panel">
        <div>
          <h2>
            Ask your documents.
            <br />
            See the source.
          </h2>
          <p>
            Type a question and get an answer
            <br />
            with the page it came from.
          </p>
          <Link href="/chat" className="button hero-button">
            Ask a question <ArrowUpRight size={17} />
          </Link>
        </div>
        <div className="evidence-graphic" aria-hidden="true">
          <div className="graphic-document">
            <div className="graphic-top">
              <Files size={20} />
              <span>YOUR FILES</span>
            </div>
            <i />
            <i />
            <i className="short" />
            <div className="highlight-line" />
            <i />
            <i className="short" />
          </div>
          <div className="graphic-source">
            <CheckCircle2 size={19} />
            <div>
              <strong>Always with a source</strong>
              <span>Document, page and passage</span>
            </div>
          </div>
        </div>
      </section>
      <ErrorState error={stats.error || docs.error} />
      <section className="stats-grid">
        {[
          {
            label: "Total documents",
            value: stats.data?.documents,
            icon: Files,
            note: "In this workspace",
          },
          {
            label: "Ready",
            value: stats.data?.ready,
            icon: CheckCircle2,
            note: "Ready to search",
          },
          {
            label: "Passages",
            value: stats.data?.chunks,
            icon: Layers3,
            note: "Searchable pieces of text",
          },
          {
            label: "Processing",
            value: stats.data?.processing,
            icon: Clock3,
            note: stats.data?.failed
              ? `${stats.data.failed} failed`
              : "Being read now",
          },
        ].map(({ label, value, icon: Icon, note }) => (
          <article key={label} className="stat-card">
            <div>
              {label}
              <Icon size={18} />
            </div>
            <strong>{value ?? (workspaceId ? "..." : "0")}</strong>
            <p>{note}</p>
          </article>
        ))}
      </section>
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>Recent documents</h2>
            <p>The latest uploads.</p>
          </div>
          <Link href="/documents">
            View all <ArrowRight size={15} />
          </Link>
        </div>
        {loading || (workspaceId && docs.isPending) ? (
          <p className="loading">Loading workspace...</p>
        ) : !workspaceId ? (
          <Empty
            title="Create your first workspace"
            text="Use the + button in the sidebar."
          />
        ) : !docs.data?.length ? (
          <Empty
            title="No documents yet"
            text="Add a policy, report or guide to start."
            href="/upload"
            label="Upload a document"
          />
        ) : (
          <div className="document-rows">
            {docs.data.map((doc) => (
              <div className="document-row" key={doc.id}>
                <FileLabel document={doc} />
                <Status status={doc.status} />
                <span className="row-meta">{doc.chunk_count} passages</span>
              </div>
            ))}
          </div>
        )}
      </section>
      <p className="page-footnote">
        Always check the source before you rely on an answer.
      </p>
    </>
  );
}
