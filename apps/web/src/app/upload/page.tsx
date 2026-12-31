"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileText, UploadCloud, ArrowRight } from "lucide-react";
import { useWorkspace } from "@/components/providers";
import { Empty, PageHeader } from "@/components/ui";
import {
  api,
  formatBytes,
  IngestJob,
  PublicConfig,
  uploadDocument,
  validateFile,
} from "@/lib/api";

const STAGES: Record<string, string> = {
  queued: "Waiting for its turn",
  starting: "Reading the document",
  parsing: "Reading the document",
  embedding: "Making it searchable",
  "waiting to retry": "Waiting to try again",
};

export default function UploadPage() {
  const { workspaceId } = useWorkspace();
  const client = useQueryClient();
  const config = useQuery({
    queryKey: ["config"],
    queryFn: () => api<PublicConfig>("/config"),
  });
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState("");
  const [job, setJob] = useState<IngestJob | null>(null);
  const maxBytes = config.data?.max_upload_bytes ?? 20 * 1024 * 1024;
  function choose(candidate?: File) {
    if (busy || !candidate) return;
    setError("");
    setSuccess("");
    setProgress(0);
    const validation = validateFile(candidate, maxBytes);
    if (validation) {
      setError(validation);
      setFile(null);
      return;
    }
    setFile(candidate);
  }
  async function submit() {
    if (!file || !workspaceId || busy) return;
    const targetWorkspace = workspaceId;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      setJob(null);
      const result = await uploadDocument(
        targetWorkspace,
        file,
        setProgress,
        setJob,
      );
      if (result.status === "failed")
        setError(
          result.error_message ||
            "Could not read this file. See Documents for details.",
        );
      else
        setSuccess(
          `${result.filename} is ready. ${result.chunk_count} ${result.chunk_count === 1 ? "passage" : "passages"} found.`,
        );
      setFile(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy(false);
      setJob(null);
      void client.invalidateQueries({
        queryKey: ["documents", targetWorkspace],
      });
      void client.invalidateQueries({ queryKey: ["stats", targetWorkspace] });
    }
  }
  return (
    <>
      <PageHeader
        title="Upload documents"
        description="Add files to search and ask about."
      />
      {config.data?.demo && (
        <div className="notice">
          Try it with your own Word or TXT file, in English or Arabic. It stays
          in your browser. The full version also reads PDF.
        </div>
      )}
      {config.data && !config.data.demo && !config.data.ai_configured && (
        <div className="notice">
          The AI is not set up yet, so uploads will fail. Add your provider
          details first.
        </div>
      )}
      {!config.data?.demo && config.data?.ai_provider === "ollama" && (
        <div className="notice">
          This uses local AI. Start Ollama with its models before you upload.
        </div>
      )}
      {!workspaceId ? (
        <section className="panel">
          <Empty
            title="Create a workspace first"
            text="Use the + button in the sidebar."
          />
        </section>
      ) : (
        <div className="upload-layout">
          <section className="panel upload-panel">
            <div className="section-heading">
              <div>
                <h2>Add a document</h2>
                <p>One file at a time.</p>
              </div>
            </div>
            <div
              className={`dropzone ${dragging ? "dragging" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (e.dataTransfer.files.length > 1)
                  setError("Please upload one file at a time.");
                else choose(e.dataTransfer.files[0]);
              }}
            >
              <span className="upload-icon">
                <UploadCloud size={34} />
              </span>
              <h3>Drop your document here</h3>
              <p>or choose a file</p>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => input.current?.click()}
              >
                Browse files
              </button>
              <small>
                {config.data?.demo ? "DOCX or TXT" : "PDF, DOCX or TXT"}, up to{" "}
                {Math.round(maxBytes / 1024 / 1024)} MB
              </small>
              <input
                ref={input}
                className="sr-only"
                type="file"
                aria-label="Choose document"
                accept={config.data?.demo ? ".docx,.txt" : ".pdf,.docx,.txt"}
                disabled={busy}
                onChange={(e) => {
                  choose(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>
            {file && (
              <div className="selected-file">
                <FileText size={24} />
                <div>
                  <strong>{file.name}</strong>
                  <small>{formatBytes(file.size)}</small>
                </div>
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={() => void submit()}
                >
                  {busy ? "Working..." : "Upload & index"}
                </button>
              </div>
            )}
            {busy && (
              <div className="upload-progress" role="status">
                <div>
                  <span>
                    {progress < 100
                      ? "Uploading file"
                      : job
                        ? `${STAGES[job.stage] ?? "Working"}${job.attempts > 1 ? ` (attempt ${job.attempts} of ${job.max_attempts})` : ""}`
                        : "Reading the document"}
                  </span>
                  <span>
                    {progress < 100
                      ? `${progress}%`
                      : job
                        ? `${job.progress}%`
                        : "Processing..."}
                  </span>
                </div>
                <progress
                  max={100}
                  value={progress < 100 || !job ? progress : job.progress}
                />
                <p>See its status on the Documents page.</p>
              </div>
            )}
            {error && (
              <div className="alert m-6" role="alert">
                {error}{" "}
                <Link href="/documents" className="underline">
                  View documents
                </Link>
              </div>
            )}
            {success && (
              <div className="success-notice" role="status">
                <CheckCircle2 size={20} />
                <div>
                  {success}
                  <Link href="/chat">
                    Ask a question <ArrowRight size={15} />
                  </Link>
                </div>
              </div>
            )}
          </section>
          <aside className="upload-guide" aria-label="How it works">
            <h2>What happens next</h2>
            {[
              ["01", "Check", "We check the type, size and duplicates."],
              [
                "02",
                "Read",
                "The text is split into passages with page numbers.",
              ],
              ["03", "Search", "The passages become searchable."],
            ].map(([n, title, text]) => (
              <div className="guide-step" key={n}>
                <span>{n}</span>
                <div>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </div>
              </div>
            ))}
            <div className="guide-note">
              <strong>
                {config.data?.demo ? "Page numbers" : "Scanned files"}
              </strong>
              <p>
                {config.data?.demo
                  ? "DOCX and TXT files have no page numbers, so their sources show the passage."
                  : config.data?.reads_scans
                    ? "Scanned PDF pages in English are read too. It takes a few seconds a page."
                    : "PDFs need text you can select. Scanned pages cannot be read here."}
              </p>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
