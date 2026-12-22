"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Layers3,
  LayoutDashboard,
  Files,
  UploadCloud,
  MessagesSquare,
  Plus,
  ArrowUpRight,
} from "lucide-react";
import { useWorkspace } from "./providers";
import { ThemeToggle } from "./theme-toggle";
import { api, DEMO, Workspace } from "@/lib/api";
import { resetDemo } from "@/demo/server";

const links = [
  { href: "/", name: "Overview", short: "Overview", icon: LayoutDashboard },
  { href: "/documents", name: "Documents", short: "Documents", icon: Files },
  { href: "/upload", name: "Upload", short: "Upload", icon: UploadCloud },
  {
    href: "/chat",
    name: "Ask your documents",
    short: "Ask",
    icon: MessagesSquare,
  },
];
export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { workspaceId, selectWorkspace, workspaces, error } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: () =>
      api<Workspace>("/workspaces", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    onSuccess: async (workspace) => {
      await queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      selectWorkspace(workspace.id);
      setCreating(false);
      setName("");
    },
  });
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand" href="/">
          <span className="brand-icon">
            <Layers3 size={23} />
          </span>
          <span>
            docintel<span className="brand-ai">AI</span>
          </span>
        </Link>
        <div className="workspace-picker">
          <label htmlFor="workspace">WORKSPACE</label>
          <div className="flex gap-2">
            <select
              id="workspace"
              value={workspaceId}
              onChange={(e) => selectWorkspace(e.target.value)}
              disabled={!workspaces.length}
            >
              {!workspaces.length && (
                <option value="">Create a workspace</option>
              )}
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <button
              className="icon-button"
              aria-label="Create workspace"
              onClick={() => setCreating(!creating)}
            >
              <Plus size={17} />
            </button>
          </div>
          {creating && (
            <form
              className="workspace-form"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <label htmlFor="workspace-name" className="sr-only">
                Workspace name
              </label>
              <input
                id="workspace-name"
                autoFocus
                placeholder="Workspace name"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                className="button primary"
                disabled={!name.trim() || create.isPending}
              >
                {create.isPending ? "Creating..." : "Create"}
              </button>
              {create.error && (
                <p role="alert" className="error-text">
                  {create.error.message}
                </p>
              )}
            </form>
          )}
        </div>
        <p className="nav-label">KNOWLEDGE</p>
        <nav aria-label="Pages">
          {links.map(({ href, name, short, icon: Icon }) => (
            <Link
              className={path === href ? "nav-link active" : "nav-link"}
              key={href}
              href={href}
              aria-current={path === href ? "page" : undefined}
            >
              <Icon size={18} />
              <span className="nav-full">{name}</span>
              <span className="nav-short">{short}</span>
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="edition mono">GROUNDED RAG</span>
          <h3>Evidence comes first.</h3>
          <p>Answers connected to the passages that support them.</p>
          <Link href="/chat">
            Explore your knowledge <ArrowUpRight size={15} />
          </Link>
        </div>
        <div className="local-notice">
          <span className="status-dot" />{" "}
          {DEMO ? "Public demo" : "Local development"}{" "}
          <span className="version mono">v0.2</span>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <span>
            <span className="mono crumb">workspace</span>
            <span className="crumb-sep">/</span>
            <strong>
              {workspaces.find((w) => w.id === workspaceId)?.name ||
                "Getting started"}
            </strong>
          </span>
          <span className="topbar-actions">
            <span className="topbar-note">Document intelligence console</span>
            <ThemeToggle />
          </span>
        </header>
        <main>
          {DEMO && (
            <div className="demo-banner">
              <div>
                <strong>Interactive portfolio demo</strong>
                <span>
                  Fictional sample documents. Retrieval runs in your browser and
                  answers are extracted passages; no language model is called.
                  Changes stay in this browser.
                </span>
              </div>
              <a
                href="https://github.com/omarelweeshy/docintel-ai"
                target="_blank"
                rel="noopener noreferrer"
              >
                Source &amp; architecture <ArrowUpRight size={13} />
              </a>
              <button
                className="button secondary"
                onClick={() => {
                  resetDemo();
                  window.location.assign("/");
                }}
              >
                Reset demo
              </button>
            </div>
          )}
          {error && (
            <div className="alert" role="alert">
              {DEMO
                ? `The demo could not load. ${error.message}`
                : `Cannot connect to the API. Start the backend and database, then refresh. ${error.message}`}
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
