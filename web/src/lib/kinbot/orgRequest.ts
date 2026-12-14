// (#306) The organization this tab is in, sent with the requests the gateway answers per organization (Executor, MCP servers,
// sign-ins): another tab can be in another one. Only with two organizations or more; with one, requests are as before.
let current: string | null = null;

export function setRequestOrganization(id: string | null) {
  current = id;
}

/** `headers`, with this tab's organization when there is one to say. */
export function withOrganization(headers?: Record<string, string>): Record<string, string> | undefined {
  return current ? { ...headers, "x-kinbot-organization": current } : headers;
}
