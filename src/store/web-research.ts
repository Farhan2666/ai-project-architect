"use client";
import { create } from "zustand";

/** Web search is off by default; enabling it may consume a separate search API quota. */
interface WebResearchState {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}
export const useWebResearchStore = create<WebResearchState>((set) => ({
  enabled: false,
  setEnabled: (enabled) => set({ enabled }),
}));
