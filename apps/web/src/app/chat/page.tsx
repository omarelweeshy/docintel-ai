"use client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, MessagesSquare, Plus, Sparkles, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useWorkspace } from "@/components/providers";
import { Empty, ErrorState, PageHeader } from "@/components/ui";
import { Citations } from "@/components/citations";
import { CopyAnswer } from "@/components/copy-answer";
import { SentenceAnswer } from "@/components/sentences";
import { SAMPLE_QUESTIONS } from "@/demo/samples";
import {
  api,
  Conversation,
  ConversationDetail,
  DEMO,
  DocumentRecord,
  PublicConfig,
  streamChat,
} from "@/lib/api";

const STAGE_LABELS: Record<string, string> = {
  planning: "Reading your question...",
  retrieving: "Searching your documents...",
  generating: "Writing the answer...",
};

export default function ChatPage() {
  const { workspaceId } = useWorkspace();
  return <Chat key={workspaceId} workspaceId={workspaceId} />;
}
function Chat({ workspaceId }: { workspaceId: string }) {
  const client = useQueryClient();
  const [conversationId, setConversationId] = useState("");
  const [question, setQuestion] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  // Streamed text is provisional: shown dimmed and replaced by the validated saved answer.
  const [provisional, setProvisional] = useState("");
  const [stage, setStage] = useState("");
  const [deleting, setDeleting] = useState<Conversation | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const config = useQuery({
    queryKey: ["config"],
    queryFn: () => api<PublicConfig>("/config"),
  });
  const conversations = useQuery({
    queryKey: ["conversations", workspaceId],
    queryFn: () =>
      api<Conversation[]>(`/conversations?workspace_id=${workspaceId}`),
    enabled: !!workspaceId,
  });
  const history = useQuery({
    queryKey: ["conversation", workspaceId, conversationId],
    queryFn: () =>
      api<ConversationDetail>(
        `/conversations/${conversationId}?workspace_id=${workspaceId}`,
      ),
    enabled: !!conversationId,
  });
  const documents = useQuery({
    queryKey: ["documents", workspaceId, "chat"],
    queryFn: () =>
      api<DocumentRecord[]>(`/documents?workspace_id=${workspaceId}&limit=100`),
    enabled: !!workspaceId,
  });
  const send = useMutation({
    mutationFn: async (text: string) => {
      let id = conversationId;
      if (!id) {
        const conversation = await api<Conversation>("/conversations", {
          method: "POST",
          body: JSON.stringify({
            workspace_id: workspaceId,
            title: text.slice(0, 80),
          }),
        });
        id = conversation.id;
        setConversationId(id);
        void client.invalidateQueries({
          queryKey: ["conversations", workspaceId],
        });
      }
      const body = {
        workspace_id: workspaceId,
        conversation_id: id,
        question: text,
        document_ids: documentId ? [documentId] : null,
      };
      if (DEMO) {
        await api("/chat", { method: "POST", body: JSON.stringify(body) });
      } else {
        await streamChat(body, {
          onStage: setStage,
          onDelta: (delta) => setProvisional((current) => current + delta),
        });
      }
      return id;
    },
    onSuccess: async (id) => {
      await client.invalidateQueries({
        queryKey: ["conversation", workspaceId, id],
      });
      setQuestion("");
      setPendingQuestion("");
      setProvisional("");
      setStage("");
    },
    onError: (_, text) => {
      // Keep the question, so trying again does not mean typing it again.
      setQuestion(text);
      setPendingQuestion("");
      setProvisional("");
      setStage("");
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api(`/conversations/${id}?workspace_id=${workspaceId}`, {
        method: "DELETE",
      }),
    onSuccess: (_, id) => {
      setDeleting(null);
      if (id === conversationId) setConversationId("");
      void client.invalidateQueries({
        queryKey: ["conversations", workspaceId],
      });
    },
  });
  // Show the newest question at the top of the panel, with its answer under it.
  const count = history.data?.messages.length ?? 0;
  useEffect(() => {
    const asked = messages.current?.querySelectorAll(".message.user");
    const latest = asked?.[asked.length - 1] as HTMLElement | undefined;
    if (messages.current && latest)
      messages.current.scrollTop =
        latest.offsetTop - messages.current.offsetTop - 12;
  }, [conversationId, count, pendingQuestion]);
  function newConversation() {
    setConversationId("");
    setQuestion("");
    send.reset();
    input.current?.focus();
  }
  function ask(text: string) {
    const trimmed = text.trim();
    if (!trimmed || send.isPending) return;
    setPendingQuestion(trimmed);
    send.mutate(trimmed);
  }
  return (
    <>
      <PageHeader
        title="Ask your documents"
        description="Every answer shows the page it came from."
      />
      {!workspaceId ? (
        <section className="panel">
          <Empty
            title="Create a workspace first"
            text="Then add documents and ask about them."
          />
        </section>
      ) : (
        <div className="chat-layout">
          <aside className="conversation-panel" aria-label="Conversations">
            <button
              className="button secondary w-full"
              disabled={send.isPending}
              onClick={newConversation}
            >
              <Plus size={16} /> New conversation
            </button>
            <p className="nav-label mt-6">CONVERSATIONS</p>
            <ErrorState error={conversations.error} />
            {conversations.isPending ? (
              <p className="loading">Loading...</p>
            ) : !conversations.data?.length ? (
              <p className="conversation-empty">
                Your conversations will appear here.
              </p>
            ) : (
              conversations.data.map((c) => (
                <div
                  className={`conversation-item ${c.id === conversationId ? "selected" : ""}`}
                  key={c.id}
                >
                  <button
                    disabled={send.isPending}
                    onClick={() => {
                      setConversationId(c.id);
                      send.reset();
                      setQuestion("");
                    }}
                  >
                    <MessagesSquare size={15} />
                    <span>{c.title}</span>
                  </button>
                  <button
                    className="conversation-delete"
                    aria-label={`Delete conversation ${c.title}`}
                    disabled={send.isPending || remove.isPending}
                    onClick={() => {
                      remove.reset();
                      setDeleting(c);
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            )}
          </aside>
          <section className="chat-panel">
            <div className="chat-toolbar">
              <span>
                <span className="status-dot" /> Workspace
              </span>
              <select
                aria-label="Search in"
                value={documentId}
                disabled={send.isPending}
                onChange={(e) => setDocumentId(e.target.value)}
              >
                <option value="">All documents</option>
                {documents.data
                  ?.filter((d) => d.status === "ready")
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.filename}
                    </option>
                  ))}
              </select>
            </div>
            <ErrorState error={documents.error} />
            <div className="messages" aria-live="polite" ref={messages}>
              <ErrorState error={history.error} />
              {conversationId && history.isPending ? (
                <p className="loading">Loading conversation...</p>
              ) : !history.data?.messages.length && !pendingQuestion ? (
                <div className="chat-welcome">
                  <span className="chat-emblem">
                    <Sparkles size={26} />
                  </span>
                  <h2>What do you want to know?</h2>
                  <p>Pick an example or type your own.</p>
                  <div className="question-suggestions">
                    {(DEMO
                      ? SAMPLE_QUESTIONS
                      : [
                          "What are the key requirements?",
                          "Who is responsible for implementation?",
                          "What deadlines are mentioned?",
                        ]
                    ).map((text) => (
                      <button
                        key={text}
                        disabled={send.isPending}
                        onClick={() => ask(text)}
                      >
                        <span dir="auto">{text}</span>
                        <ArrowUp size={14} />
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                history.data?.messages.map((message) => (
                  <article
                    key={message.id}
                    className={`message ${message.role}`}
                  >
                    <div className="message-author">
                      {message.role === "user" ? "YOU" : "DOCINTEL AI"}
                    </div>
                    {message.sentences?.length ? (
                      <SentenceAnswer
                        sentences={message.sentences}
                        citations={message.citations}
                      />
                    ) : (
                      <p dir="auto">{message.content}</p>
                    )}
                    <Citations
                      citations={message.citations}
                      workspaceId={workspaceId}
                    />
                    {message.role === "assistant" && (
                      <CopyAnswer
                        content={message.content}
                        citations={message.citations}
                      />
                    )}
                  </article>
                ))
              )}
              {pendingQuestion && (
                <>
                  <article className="message user">
                    <div className="message-author">YOU</div>
                    <p dir="auto">{pendingQuestion}</p>
                  </article>
                  {provisional ? (
                    <article
                      className="message assistant provisional"
                      aria-busy="true"
                    >
                      <div className="message-author">
                        DOCINTEL AI · CHECKING SOURCES
                      </div>
                      <p dir="auto">{provisional}</p>
                    </article>
                  ) : (
                    <div className="answer-loading" role="status">
                      <span className="pulse-dot" />{" "}
                      {STAGE_LABELS[stage] ?? "Searching your documents..."}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="composer-area">
              <ErrorState error={send.error} />
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  ask(question);
                }}
              >
                <textarea
                  ref={input}
                  aria-label="Ask a question"
                  enterKeyHint="send"
                  dir="auto"
                  placeholder="Ask about your documents..."
                  value={question}
                  maxLength={config.data?.max_question_chars || 2000}
                  rows={2}
                  readOnly={send.isPending}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    // Shift+Enter starts a new line. While a word is being composed (Arabic,
                    // Chinese and other input methods), Enter belongs to the keyboard.
                    if (
                      e.key !== "Enter" ||
                      e.shiftKey ||
                      e.nativeEvent.isComposing
                    )
                      return;
                    e.preventDefault();
                    ask(question);
                  }}
                />
                <button
                  className="send-button"
                  aria-label="Send question"
                  disabled={!question.trim() || send.isPending}
                >
                  <ArrowUp size={20} />
                </button>
              </form>
              <p>
                {config.data?.uses_history
                  ? "You can ask follow-up questions."
                  : "Each question is answered on its own."}
              </p>
            </div>
          </section>
        </div>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete this conversation?"
          action="Delete conversation"
          busyAction="Deleting..."
          busy={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate(deleting.id)}
          onCancel={() => setDeleting(null)}
        >
          <strong>{deleting.title}</strong> and its answers will be removed.
          Your documents stay.
        </ConfirmDialog>
      )}
    </>
  );
}
