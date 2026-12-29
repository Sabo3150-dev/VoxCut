import { create } from "zustand";
import type { Clip } from "@/types";
import type { SpeechPlacement } from "./voicevox";

export interface DialogueEdit extends SpeechPlacement {
  trackId: string;
  original?: Clip;
  text: string;
}

export interface VoicevoxDraft {
  owner: string;
  trackId: string | null;
  startTime: number;
  duration: number;
  label: string;
}

interface DraftStore {
  draft: VoicevoxDraft | null;
  edit: DialogueEdit | null;
  revision: number;
  open: (edit: DialogueEdit) => void;
  close: (edit: DialogueEdit) => void;
  show: (draft: VoicevoxDraft) => void;
  clear: (owner: string) => void;
}

export const useVoicevoxDraftStore = create<DraftStore>((set) => ({
  draft: null,
  edit: null,
  revision: 0,
  open: (edit) => set((state) => ({ edit, revision: state.revision + 1 })),
  close: (edit) => set((state) => state.edit === edit ? { edit: null } : state),
  show: (draft) => set({ draft }),
  clear: (owner) => set((state) => state.draft?.owner === owner ? { draft: null } : state),
}));
