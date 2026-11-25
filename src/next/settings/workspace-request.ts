export async function workspaceRequest(url: string, init: RequestInit): Promise<Response> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    init.signal?.throwIfAborted();
    const response = await fetch(url, init);
    if (response.status !== 409 || Date.now() >= deadline) return response;
    const body = await response.clone().json().catch(() => null);
    if (typeof body?.error !== "string" || !body.error.includes("cloud computer is being changed")) return response;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
