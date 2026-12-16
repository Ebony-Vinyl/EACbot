import type { HerdrCommandReceipt, HerdrConversation, HerdrSession } from "../../../packages/contracts/herdr";
import { apiClient, newCommandId } from "../../../packages/client-runtime/api";

export const herdrApi = {
  list: () => apiClient().request<{ sessions: HerdrSession[]; totalCount?: number; truncated?: boolean }>("/herdr/sessions"),
  conversation: (sessionId: string) => apiClient().request<HerdrConversation>(`/herdr/sessions/${encodeURIComponent(sessionId)}/conversation`),
  create: (input: { project: string; tool: string; title: string }) => apiClient().request<{ session: HerdrSession }>("/herdr/sessions", { method: "POST", body: input }),
  send: (sessionId: string, text: string, commandId = newCommandId("herdr-send")) => apiClient().request<{ accepted: true; receipt: HerdrCommandReceipt }>(`/herdr/sessions/${encodeURIComponent(sessionId)}/messages`, { method: "POST", body: { text, commandId } }),
  interrupt: (sessionId: string, expectedExecutionId: number, commandId = newCommandId("herdr-stop")) => apiClient().request<{ accepted: true; receipt: HerdrCommandReceipt }>(`/herdr/sessions/${encodeURIComponent(sessionId)}/interrupt`, { method: "POST", body: { commandId, expectedExecutionId } }),
  end: (sessionId: string, confirm: true, commandId = newCommandId("herdr-end")) => apiClient().request<{ accepted: true; receipt: HerdrCommandReceipt }>(`/herdr/sessions/${encodeURIComponent(sessionId)}/end`, { method: "POST", body: { commandId, confirm } }),
};
