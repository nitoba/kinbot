// The calls the gateway holds for a person (server/call-approvals.mts): read at the start, again when the gateway says they
// changed (`call-approvals` on /api/events), and answered here.
import { create } from "zustand";
import type { BlockedCall, CallApprovalView, CallApprovalsAnswer } from "../../../../shared/call-approvals.mts";
import { apiRequest } from "../api";

type Store = { requests: CallApprovalView[]; blocked: BlockedCall[]; loaded: boolean; dismissed: string[] };
export const useCallApprovals = create<Store>(() => ({ requests: [], blocked: [], loaded: false, dismissed: [] }));

let loading: Promise<void> | null = null;
let again = false;

export function loadCallApprovals(): Promise<void> {
  if (loading) {
    // Asked while one is on its way: what it brings may be from before the change.
    again = true;
    return loading;
  }
  loading = apiRequest<CallApprovalsAnswer>("/api/call-approvals", { cache: "no-store" })
    .then(({ requests, blocked }) =>
      useCallApprovals.setState({
        requests: Array.isArray(requests) ? requests : [],
        blocked: Array.isArray(blocked) ? blocked : [],
        loaded: true,
      }),
    )
    // A gateway without the route holds nothing.
    .catch(() => useCallApprovals.setState({ loaded: true }))
    .finally(() => {
      loading = null;
      if (again) {
        again = false;
        void loadCallApprovals();
      }
    });
  return loading;
}

export const receiveCallApprovals = () => void loadCallApprovals();

const replace = (request: CallApprovalView) =>
  useCallApprovals.setState((state) => ({
    requests: state.requests.map((one) => (one.id === request.id ? request : one)),
  }));

/** The person's answer. One that another device gave first comes back as it is, and is shown. */
export async function answerCall(id: string, decision: "approve" | "deny", always = false): Promise<void> {
  try {
    const { request } = await apiRequest<{ request: CallApprovalView }>(
      `/api/call-approvals/${encodeURIComponent(id)}`,
      { method: "POST", body: JSON.stringify({ decision, ...(always ? { always: true } : {}) }) },
    );
    replace(request);
  } catch (cause) {
    await loadCallApprovals();
    const now = useCallApprovals.getState().requests.find((one) => one.id === id);
    if (now && now.state !== "pending") return;
    throw cause;
  }
}

export const dismissBlocked = (call: BlockedCall) =>
  useCallApprovals.setState((state) => ({ dismissed: [...state.dismissed, blockedKey(call)] }));
export const blockedKey = (call: BlockedCall) => `${call.bot.slug}\n${call.appId}\n${call.tool}\n${call.at}`;

export const usePendingCallCount = () =>
  useCallApprovals((state) => state.requests.filter((request) => request.state === "pending").length);
