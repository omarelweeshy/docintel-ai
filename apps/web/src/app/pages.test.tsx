// The real pages against the demo's in-browser backend: no network and no mocks of our own code.
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_DEMO_MODE = "1";
});

import ChatPage from "./chat/page";
import DocumentsPage from "./documents/page";
import UploadPage from "./upload/page";
import { Providers } from "@/components/providers";
import {
  demoDownload,
  demoRequest,
  demoUpload,
  resetDemo,
} from "@/demo/server";
import type { Conversation, DocumentRecord, Workspace } from "@/lib/api";

const show = (page: React.ReactNode) => render(<Providers>{page}</Providers>);
const post = <T,>(path: string, body: object) =>
  demoRequest<T>(path, { method: "POST", body: JSON.stringify(body) });
const workspace = async () =>
  (await demoRequest<Workspace[]>("/workspaces"))[0].id;
const file = (name: string, text: string) =>
  new File([text], name, { type: "text/plain" });

beforeEach(() => resetDemo());
afterEach(cleanup);

const box = () => screen.findByLabelText<HTMLTextAreaElement>("Ask a question");
const QUESTION = "How quickly must a suspected incident be reported?";

describe("asking", () => {
  it("sends on Enter and shows the answer with its source", async () => {
    show(<ChatPage />);
    const input = await box();
    fireEvent.change(input, { target: { value: QUESTION } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(screen.queryByText("Searching your documents...")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      await screen.findByText("Searching your documents..."),
    ).toBeVisible();
    // The answer, and the passage under it.
    expect(
      (await screen.findAllByText(/30 minutes/, {}, { timeout: 4000 })).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Page 1")).toBeInTheDocument();
    expect(input).toHaveValue("");
  });

  it("keeps the question when the answer fails", async () => {
    const ws = await workspace();
    const open = await post<Conversation>("/conversations", {
      workspace_id: ws,
      title: "Reporting times",
    });
    show(<ChatPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Reporting times" }),
    );
    // Deleted in another tab.
    await demoRequest(`/conversations/${open.id}?workspace_id=${ws}`, {
      method: "DELETE",
    });
    const input = await box();
    fireEvent.change(input, { target: { value: QUESTION } });
    fireEvent.click(screen.getByRole("button", { name: "Send question" }));
    expect(
      (await screen.findAllByText("Conversation not found."))[0],
    ).toBeVisible();
    expect(input).toHaveValue(QUESTION);
  });

  it("keeps the open conversation when another one is deleted", async () => {
    const ws = await workspace();
    for (const title of ["First", "Second"])
      await post("/conversations", { workspace_id: ws, title });
    show(<ChatPage />);
    const first = await screen.findByRole("button", { name: "First" });
    fireEvent.click(first);
    fireEvent.click(
      screen.getByRole("button", { name: "Delete conversation Second" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete conversation" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Second" })).toBeNull(),
    );
    expect(first.parentElement).toHaveClass("selected");
  });
});

describe("documents", () => {
  it("asks before deleting, with Cancel first", async () => {
    show(<DocumentsPage />);
    const name = "meridian-data-export-policy.txt";
    fireEvent.click(await screen.findByLabelText(`Delete ${name}`));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toHaveFocus();
    fireEvent(dialog, new Event("cancel", { cancelable: true })); // Escape
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText(`Delete ${name}`)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(`Delete ${name}`));
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete document" }),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText(`Delete ${name}`)).toBeNull(),
    );
  });

  it("offers a next page only when there is one, and leaves an emptied page", async () => {
    const ws = await workspace();
    const samples = await demoRequest<DocumentRecord[]>(
      `/documents?workspace_id=${ws}`,
    );
    const notes = Array.from({ length: 25 - samples.length }, (_, n) =>
      file(`note-${n}.txt`, `Note number ${n}.`),
    );
    await Promise.all(notes.map((note) => demoUpload(ws, note, () => {})));
    show(<DocumentsPage />);
    await screen.findByText("note-0.txt");
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    cleanup();
    await demoUpload(ws, file("newest.txt", "The newest note."), () => {});
    show(<DocumentsPage />);
    await screen.findByText("newest.txt");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Page 2");
    await waitFor(() =>
      expect(screen.getAllByLabelText(/^Delete /)).toHaveLength(1),
    );
    fireEvent.click(screen.getByLabelText(/^Delete /));
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete document" }),
    );
    expect(await screen.findByText("newest.txt")).toBeInTheDocument();
    expect(screen.getByText("Page 1")).toBeInTheDocument();
  });

  it("can save an uploaded file again", async () => {
    // Browsers block a click on a data: link unless it carries a file name.
    const doc = await demoUpload(
      await workspace(),
      file("notes.txt", "أهلا & welcome"),
      () => {},
    );
    show(<DocumentsPage />);
    const link = await screen.findByLabelText("Download notes.txt");
    expect(link).toHaveAttribute("download", "notes.txt");
    expect(decodeURIComponent(link.getAttribute("href")!)).toMatch(
      /,أهلا & welcome$/,
    );
    expect(demoDownload("gone")).toEqual({});
    expect(doc.status).toBe("ready");
  });
});

describe("the demo's storage", () => {
  it("keeps what was saved while a file was being read", async () => {
    const ws = await workspace();
    const uploading = demoUpload(
      ws,
      file("a.txt", "Some words here."),
      () => {},
    );
    await post("/conversations", {
      workspace_id: ws,
      title: "Started meanwhile",
    });
    await uploading;
    const kept = await demoRequest<Conversation[]>(
      `/conversations?workspace_id=${ws}`,
    );
    expect(kept.map((c) => c.title)).toEqual(["Started meanwhile"]);
  });

  it("works when the browser blocks storage", async () => {
    const blocked = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
    try {
      show(<UploadPage />);
      expect(await screen.findByText("Add a document")).toBeInTheDocument();
    } finally {
      blocked.mockRestore();
    }
  });
});
