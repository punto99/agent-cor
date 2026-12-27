"use client";

import { Suspense, useState, useCallback, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useWorkspace } from "../contexts/WorkspaceContext";
import { WorkspaceContentLoader } from "../components/LoadingScreen";
import ChatInterface from "../ChatInterface";

export default function WorkspacePage() {
  const access = useQuery(api.data.userAccess.viewerAccessProfile);
  const router = useRouter();
  // Delivery users only work in QA Visual.
  const delivery = access?.kind === "internal" && access.canUseChat === false;
  const home = delivery ? "/workspace/qa-visual" : null;
  useEffect(() => {
    if (home) router.replace(home);
  }, [home, router]);
  if (access === undefined || home) return <WorkspaceContentLoader />;
  return (
    <Suspense fallback={<WorkspaceContentLoader />}>
      <WorkspaceChat />
    </Suspense>
  );
}

function WorkspaceChat() {
  const requestedThreadId = useSearchParams().get("threadId");
  const handledThreadId = useRef<string | null>(null);
  const requestedThread = useQuery(
    api.messaging.threads.getThread,
    requestedThreadId ? { threadId: requestedThreadId } : "skip",
  );
  const {
    threads,
    threadsStatus,
    currentThreadId,
    setCurrentThreadId,
    setExtraThread,
  } = useWorkspace();

  const createThread = useMutation(api.messaging.threads.createThread);
  const [hasAutoCreated, setHasAutoCreated] = useState(false);

  // Keep extraThread in sync if the requested thread isn't in the first page of threads.
  useEffect(() => {
    if (requestedThread) {
      setExtraThread(requestedThread);
    }
  }, [requestedThread, setExtraThread]);

  // Seleccionar el primer thread si existe y no hay uno seleccionado
  // O auto-crear uno si el usuario no tiene ningún thread
  useEffect(() => {
    if (threadsStatus === "LoadingFirstPage") return;

    // Open the requested conversation only after verifying ownership. Apply it
    // once so subsequent sidebar selections are not overridden by the URL.
    if (requestedThreadId && handledThreadId.current !== requestedThreadId) {
      if (requestedThread === undefined) return;
      handledThreadId.current = requestedThreadId;
      if (requestedThread) {
        setCurrentThreadId(requestedThread.threadId);
        return;
      }
    }

    if (threads.length > 0 && !currentThreadId) {
      setCurrentThreadId(threads[0].threadId);
    } else if (threads.length === 0 && !hasAutoCreated) {
      setHasAutoCreated(true);
      createThread({ title: "Mi primera conversación" }).then((newThreadId) => {
        setCurrentThreadId(newThreadId);
      });
    }
  }, [
    threads,
    threadsStatus,
    currentThreadId,
    hasAutoCreated,
    createThread,
    requestedThreadId,
    requestedThread,
    setCurrentThreadId,
  ]);

  const handleThreadChange = useCallback(
    (threadId: string | null) => {
      if (threadId) {
        setCurrentThreadId(threadId);
      }
    },
    [setCurrentThreadId],
  );

  if (
    !currentThreadId ||
    (threadsStatus === "LoadingFirstPage" && !currentThreadId)
  ) {
    return <WorkspaceContentLoader />;
  }

  return (
    <div className="flex h-full overflow-hidden relative">
      {/* Chat Section */}
      <div className="flex-1 min-w-0 h-full overflow-hidden">
        <ChatInterface
          key={currentThreadId}
          threadId={currentThreadId}
          onThreadChange={handleThreadChange}
          hideHeader={true}
        />
      </div>
    </div>
  );
}
