import { parentPort, workerData } from "node:worker_threads";
import { scanCopy } from "./legacy-source.ts";
const { source, target, service } = workerData;
let selected: unknown;
const scan = scanCopy(source, target, workerData.scratch, (config) => {
  if (service)
    selected =
      service.kind === "mcp"
        ? (config.mcpServers as Record<string, unknown> | undefined)?.[
            service.name
          ]
        : config.composio;
});
parentPort!.postMessage(service ? { selected } : { scan });
