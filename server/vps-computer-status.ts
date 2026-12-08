import { BASE_IMAGE, CUA_DRIVER_VERSION, CUA_SOCKET, IMAGE as CUA_IMAGE, cuaExecArgs, dockerSecurityIsHardened, imageLabelsMatch, type DockerHardeningConfig } from "./container-computer.ts";
import { raisePidsLimit } from "./container-limits.ts";
import { vpsSshAlias, type AppConfig } from "./config.ts";
import { assertWorkspaceVolume, isWorkspaceVolumeMount, workspaceVolumeName } from "./remote-workspaces/volume.ts";
import type { VpsCommandRunner, VpsComputerStatus } from "./vps-computer.ts";

export const VPS_IMAGE = CUA_IMAGE;
export const VPS_MANAGED_LABEL = "com.eacbot.vps";
export const VPS_CONTAINER_LABEL = "com.eacbot.container";
export const VPS_ENVIRONMENT_LABEL = "com.eacbot.environment";
export const VPS_VIEWER_LABEL = "com.eacbot.vps-viewer";
export const CONTAINER_ID = /^[a-f0-9]{12,64}$/i;
export const IMAGE_ID = /^sha256:[a-f0-9]{64}$/i;
export const VIEWER_VERSION = "1";

/** Docker and Podman report "No such object/image/container"; any other inspect failure is transport, not absence. */
function isMissingObjectMessage(message: string): boolean {
  return /no such (object|image|container)/i.test(message);
}

function transportFailure(message: string): string {
  if (/timed out/i.test(message)) {
    return "Docker over SSH failed while checking the VPS: the connection timed out. Check that the VPS is online, SSH is reachable from this computer, and Docker is running on the VPS, then retry. No computer was reset.";
  }
  return `Docker over SSH failed while checking the VPS: ${message.trim().slice(0, 200) || "unknown transport error"}`;
}

export function privateDockerIpv4(value: string | undefined): boolean {
  if (!value) return false;
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function viewerPassword(env: string[] | undefined): string | null {
  const value = env?.find((entry) => entry.startsWith("VNC_PW="))?.slice("VNC_PW=".length);
  return value && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : null;
}

function hasNoHostMounts(detail: {
  Mounts?: unknown;
  HostConfig?: { Binds?: string[] | null; VolumesFrom?: string[] | null };
}): boolean {
  return (
    Array.isArray(detail.Mounts) &&
    detail.Mounts.length === 0 &&
    (!detail.HostConfig?.Binds || detail.HostConfig.Binds.length === 0) &&
    (!detail.HostConfig?.VolumesFrom || detail.HostConfig.VolumesFrom.length === 0)
  );
}

function hasNoPublishedPorts(config: {
  NetworkMode?: string;
  PortBindings?: Record<string, unknown> | null;
  PublishAllPorts?: boolean;
} | undefined, networks?: Record<string, unknown> | null): boolean {
  if (!config) return false;
  const networkMode = (config.NetworkMode ?? "").toLowerCase();
  if (!["default", "bridge"].includes(networkMode)) return false;
  const attached = Object.keys(networks ?? {}).map((name) => name.toLowerCase());
  if (attached.length !== 1 || !["default", "bridge"].includes(attached[0]!)) return false;
  return (
    config.PublishAllPorts !== true &&
    !Object.values(config.PortBindings ?? {}).some((value) => Array.isArray(value) && value.length > 0)
  );
}

function statusProblem(status: VpsComputerStatus): string | null {
  if (!status.configured) return "Configure a VPS SSH alias in Settings → API keys";
  if (!status.daemonUp) return "Docker over SSH could not reach the VPS; check the SSH alias and Docker on the VPS";
  if (!status.image) return `Prepare the pinned EACbot Cua image on the VPS (Driver ${CUA_DRIVER_VERSION})`;
  if (status.container === "missing") return "No EACbot container exists for this bot on the VPS";
  if (!status.imageMatches) return "The VPS container uses an incompatible or untrusted EACbot image";
  if (!status.managed) return "The VPS container name is occupied by a container EACbot did not create";
  if (status.network === "unsafe") return "The VPS container uses an unapproved network or publishes ports; refusing to use it";
  if (status.mounts === "unsafe") return "The VPS container has host mounts; refusing to use it";
  if (status.security === "unsafe") return "The VPS container has unsupported privilege, isolation, or automatic-removal settings";
  if (status.container === "stopped") return "The EACbot VPS container is stopped";
  if (status.desktop_error) return `The VPS Cua desktop failed to start: ${status.desktop_error}`;
  if (!status.desktopReady) return "The VPS container started, but Cua Driver is not ready yet";
  return null;
}

export function createVpsStatusProbe({ vpsContainerName, vpsDockerArgs, vpsEnvironmentId, viewerConnections }: {
  vpsContainerName(botId: string): string;
  vpsDockerArgs(alias: string, args: string[]): string[];
  vpsEnvironmentId(): string;
  viewerConnections: Map<string, { privateIp: string; password: string }>;
}) {
  function emptyStatus(botId: string, alias: string | null): VpsComputerStatus {
    return {
      configured: Boolean(alias),
      sshAlias: alias,
      daemonUp: false,
      image: false,
      imageMatches: false,
      managed: false,
      container: "missing",
      network: "unknown",
      mounts: "unknown",
      security: "unknown",
      desktopReady: false,
      desktop_error: null,
      ready: false,
      problem: alias ? "Docker over SSH is not reachable" : "Configure a VPS SSH alias in Settings → API keys",
      image_ref: VPS_IMAGE,
      base_image_ref: BASE_IMAGE,
      driver_version: CUA_DRIVER_VERSION,
      container_name: vpsContainerName(botId),
      container_id: null,
      image_id: null,
    };
  }

  async function computeVpsComputerStatus(
    cfg: AppConfig,
    botId: string,
    runner: VpsCommandRunner,
  ): Promise<VpsComputerStatus> {
    const alias = vpsSshAlias(cfg);
    const status = emptyStatus(botId, alias);
    if (!alias) return status;
    viewerConnections.delete(`${alias}:${status.container_name}`);
    const run = (args: string[], timeoutMs = 10_000, input?: string) =>
      runner(vpsDockerArgs(alias, args), { timeoutMs, input });
    // Retry only read-only inspections, never an exec or mutation whose outcome a lost connection hides.
    const inspect = async (args: string[]) => {
      try { return await run(args); }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/timed out|connection reset by peer|broken pipe/i.test(message)) throw error;
        return run(args);
      }
    };

    let inspectedImageId: string | null = null;
    try {
      const inspected = JSON.parse((await inspect(["image", "inspect", VPS_IMAGE])).stdout) as Array<{
        Id?: string;
        id?: string;
        Config?: { Labels?: Record<string, string> };
        config?: { Labels?: Record<string, string>; labels?: Record<string, string> };
      }>;
      status.daemonUp = true;
      const image = inspected[0];
      const labels = image?.Config?.Labels ?? image?.config?.Labels ?? image?.config?.labels;
      const imageId = image?.Id ?? image?.id;
      inspectedImageId = imageId && IMAGE_ID.test(imageId) ? imageId : null;
      status.image_id = inspectedImageId;
      status.image = Boolean(inspectedImageId) && imageLabelsMatch(labels);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isMissingObjectMessage(message)) {
        status.problem = transportFailure(message);
        return status;
      }
      status.daemonUp = true;
      status.image = false;
    }

    try {
      const inspected = JSON.parse((await inspect(["inspect", status.container_name])).stdout) as Array<{
        Config?: { Image?: string; Labels?: Record<string, string>; Env?: string[] };
        HostConfig?: DockerHardeningConfig & {
          Binds?: string[] | null;
          VolumesFrom?: string[] | null;
          NetworkMode?: string;
          PortBindings?: Record<string, unknown> | null;
          PublishAllPorts?: boolean;
        };
        Id?: string;
        id?: string;
        Image?: string;
        NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> | null };
        Mounts?: unknown;
        State?: { Running?: boolean };
      }>;
      const detail = inspected[0];
      const labels = detail?.Config?.Labels;
      const containerId = detail?.Id ?? detail?.id;
      status.container_id = containerId && CONTAINER_ID.test(containerId) ? containerId : null;
      status.container = detail?.State?.Running ? "running" : "stopped";
      status.imageMatches =
        status.image &&
        Boolean(status.container_id) &&
        (detail?.Config?.Image === VPS_IMAGE || detail?.Config?.Image === inspectedImageId) &&
        Boolean(inspectedImageId) &&
        detail?.Image === inspectedImageId &&
        imageLabelsMatch(labels) &&
        labels?.[VPS_VIEWER_LABEL] === VIEWER_VERSION;
      const environmentLabel = labels?.[VPS_ENVIRONMENT_LABEL];
      status.managed =
        labels?.[VPS_MANAGED_LABEL] === "1" &&
        labels?.[VPS_CONTAINER_LABEL] === status.container_name &&
        (environmentLabel === undefined || environmentLabel === vpsEnvironmentId());
      if (status.managed && status.container_id) raisePidsLimit(status.container_id, detail?.HostConfig?.PidsLimit, run);
      status.network = hasNoPublishedPorts(detail?.HostConfig, detail?.NetworkSettings?.Networks) ? "private" : "unsafe";
      status.mounts = hasNoHostMounts(detail ?? {}) ? "none" : "unsafe";
      if (/^ws-[a-f0-9-]{36}$/.test(botId) && status.managed &&
        !detail?.HostConfig?.Binds?.length && !detail?.HostConfig?.VolumesFrom?.length) {
        const volumeName = workspaceVolumeName(vpsEnvironmentId(), botId);
        if (isWorkspaceVolumeMount(detail?.Mounts, volumeName)) {
          const volumes = JSON.parse((await inspect(["volume", "inspect", volumeName])).stdout);
          if (!Array.isArray(volumes) || volumes.length !== 1) throw new Error("Unexpected workspace volume inspection");
          assertWorkspaceVolume(volumes[0], vpsEnvironmentId(), botId);
          status.mounts = "workspace";
        }
      }
      status.security = dockerSecurityIsHardened(detail?.HostConfig, { restartPolicy: "any" })
        ? "hardened"
        : "unsafe";

      const connectionKey = `${alias}:${status.container_name}`;
      const privateIp = Object.values(detail?.NetworkSettings?.Networks ?? {})[0]?.IPAddress;
      const password = viewerPassword(detail?.Config?.Env);
      if (status.managed && privateIp && privateDockerIpv4(privateIp) && password) {
        viewerConnections.set(connectionKey, { privateIp, password });
      } else {
        viewerConnections.delete(connectionKey);
      }

      const containerRef = status.container_id;
      const canProbe =
        status.container === "running" &&
        status.image &&
        status.imageMatches &&
        status.managed &&
        status.network === "private" &&
        (status.mounts === "none" || status.mounts === "workspace") &&
        status.security === "hardened";
      if (canProbe && containerRef) {
        try {
          const version = await run(cuaExecArgs(["--version"], { container: containerRef }));
          if (version.stdout.trim() !== `cua-driver ${CUA_DRIVER_VERSION}`) throw new Error("unexpected Cua Driver version");
          await run(cuaExecArgs(["status", "--socket", CUA_SOCKET], { container: containerRef }));
          const health = await run(
            cuaExecArgs(["call", "health_report", "{}", "--socket", CUA_SOCKET], { container: containerRef }),
            15_000,
          );
          const report = JSON.parse(health.stdout) as {
            schema_version?: string;
            overall?: string;
            checks?: unknown[];
          };
          if (
            report.schema_version !== "1" ||
            !Array.isArray(report.checks) ||
            (report.overall !== "ok" && report.overall !== "degraded")
          ) {
            throw new Error(`Cua health report is ${report.overall ?? "invalid"}`);
          }
          await run(
            cuaExecArgs(["call", "get_desktop_state", "{}", "--socket", CUA_SOCKET], { container: containerRef }),
            20_000,
          );
          status.desktopReady = true;
        } catch (error) {
          status.desktopReady = false;
          status.desktop_error = error instanceof Error ? error.message.slice(0, 320) : null;
          try {
            const errorLog = await run(
              ["exec", containerRef, "tail", "-n", "4", "/var/log/supervisor/cua-driver.error.log"],
              10_000,
            );
            status.desktop_error =
              errorLog.stdout.replace(/\s+/g, " ").trim().slice(0, 320) || status.desktop_error;
          } catch {
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isMissingObjectMessage(message)) {
        status.container = "missing";
      } else {
        status.daemonUp = false;
        status.problem = transportFailure(message);
        return status;
      }
    }

    status.problem = statusProblem(status);
    status.ready = status.problem === null;
    return status;
  }

  return computeVpsComputerStatus;
}
