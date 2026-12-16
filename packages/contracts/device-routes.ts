const deviceRoutes = new Set([
  "DELETE api/v1/sessions/:sessionId",
  "GET api/v1/events",
  "POST api/v1/events/ticket",
  "GET api/v1/missions",
  "GET api/v1/missions/pending-approvals",
  "GET api/v1/missions/:missionId",
  "GET api/v1/missions/:missionId/tree",
  "GET api/v1/missions/:missionId/history",
  "GET api/v1/missions/:missionId/diff/:run",
  "POST api/v1/missions/:missionId/approvals/:approvalId/resolve",
]);

export function deviceRoute(method: string, pattern: readonly string[]) {
  return deviceRoutes.has(method + " " + pattern.join("/"));
}

export function devicePath(method: string, path: string) {
  const parts = path.slice(1).split("/");
  return Array.from(deviceRoutes).some(route => {
    const [verb, pattern] = route.split(" ");
    const segments = pattern.split("/");
    return verb === method && segments.length === parts.length && segments.every((segment, index) =>
      segment.startsWith(":") ? /^[a-zA-Z0-9_-]{1,200}$/.test(parts[index]) : segment === parts[index]);
  });
}
