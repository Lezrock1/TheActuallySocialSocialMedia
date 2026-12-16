import { createContext, createElement, useContext, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import type { AudioRecording } from "../../lib/useAudioRecorder.js";
import type { StoryReplyContext } from "../../lib/messageContent.js";

export interface ReplyTarget {
  id: string;
  senderUsername: string;
  text: string;
}

export interface SnapReplyDraftContext {
  snapId: string;
  authorUsername: string;
  createdAt: string;
  image: Blob;
}

export interface ChatImageDraft {
  blob: Blob;
  filename: string;
}

interface Content {
  messageText: string;
  imageDraft: ChatImageDraft | null;
  storyReplyContext: StoryReplyContext | null;
  snapReplyContext: SnapReplyDraftContext | null;
  replyTarget: ReplyTarget | null;
}

interface Composer extends Content {
  messageError: string | null;
  imageBusy: boolean;
  voiceBusy: boolean;
  failedVoice: AudioRecording | null;
  otherDrafts: Content[];
}

const emptyContent: Content = {
  messageText: "", imageDraft: null, storyReplyContext: null, snapReplyContext: null, replyTarget: null,
};
const empty: Composer = { ...emptyContent, messageError: null, imageBusy: false, voiceBusy: false, failedVoice: null, otherDrafts: [] };

function hasContent(draft: Content) {
  return !!(draft.messageText || draft.imageDraft || draft.storyReplyContext || draft.snapReplyContext || draft.replyTarget);
}

function contentOf({ messageText, imageDraft, storyReplyContext, snapReplyContext, replyTarget }: Content): Content {
  return { messageText, imageDraft, storyReplyContext, snapReplyContext, replyTarget };
}

type DraftMap = ReadonlyMap<string, Composer>;
const Drafts = createContext<[DraftMap, Dispatch<SetStateAction<DraftMap>>] | null>(null);

// The account key on this provider clears all unsent content on logout or
// account change. No draft or decrypted photo is written to browser storage.
export function ConversationDraftProvider({ children }: { children: ReactNode }) {
  const value = useState<DraftMap>(() => new Map());
  return createElement(Drafts.Provider, { value }, children);
}

function useDraftMap() {
  const store = useContext(Drafts);
  if (!store) throw new Error("Missing conversation draft provider");
  return store;
}

// A Snap reply may land in a conversation with an existing unsent draft.
// Preserve it and keep the photo out of history.state, including on mobile.
export function useSnapReplyDraft() {
  const [, setByChat] = useDraftMap();
  return (conversationId: string, messageText: string, snapReplyContext: SnapReplyDraftContext) => {
    setByChat((previous) => {
      const row = previous.get(conversationId) ?? empty;
      const otherDrafts = hasContent(row) ? [...row.otherDrafts, contentOf(row)] : row.otherDrafts;
      return new Map(previous).set(conversationId, {
        ...row, ...emptyContent, messageText, snapReplyContext, otherDrafts, messageError: null,
      });
    });
  };
}

// A late upload or send callback keeps its original conversation ID even
// when a different chat is now visible.
export function useConversationDrafts(conversationId: string | null) {
  const [byChat, setByChat] = useDraftMap();
  const current = (conversationId && byChat.get(conversationId)) || empty;

  function update(patch: Partial<Composer> | ((previous: Composer) => Partial<Composer>)) {
    if (!conversationId) return;
    setByChat((previous) => {
      const row = previous.get(conversationId) ?? empty;
      const next = { ...row, ...(typeof patch === "function" ? patch(row) : patch) };
      const result = new Map(previous);
      if (!hasContent(next) && !next.otherDrafts.length && !next.messageError && !next.imageBusy && !next.voiceBusy && !next.failedVoice) {
        result.delete(conversationId);
      } else {
        result.set(conversationId, next);
      }
      return result;
    });
  }

  function hasDraft(id: string) {
    const row = byChat.get(id);
    return !!row && (hasContent(row) || !!row.failedVoice || row.otherDrafts.length > 0);
  }

  function recover(content: Content, messageError: string) {
    update((row) => hasContent(row)
      ? { messageError, otherDrafts: [...row.otherDrafts, contentOf(content)] }
      : { ...contentOf(content), messageError });
  }

  function switchDraft() {
    update((row) => {
      const [next, ...otherDrafts] = row.otherDrafts;
      if (!next) return {};
      if (hasContent(row)) otherDrafts.push(contentOf(row));
      return { ...next, otherDrafts, messageError: null };
    });
  }

  return { current, hasDraft, update, recover, switchDraft, clear: () => update(emptyContent) };
}
