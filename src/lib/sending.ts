// Which chats have a message on its way. Kept outside the prompt box, which is closed and reopened
// (or shows another chat) while a send is still running.
import { create } from "zustand";

export const useSending = create<{ chats: Record<string, boolean> }>(() => ({ chats: {} }));

export function markSending(id: string, on: boolean) {
  useSending.setState((s) => ({ chats: { ...s.chats, [id]: on } }));
}
