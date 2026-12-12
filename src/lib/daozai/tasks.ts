import { readTaskBoards, type TaskView } from "@/features/tasks/api";
import { boundedList, daozaiRoutineItemSchema, daozaiTaskItemSchema, truncateText, type DaozaiSnapshot } from "../../../shared/daozai";
import type { Routine, RoutineRun } from "../../../shared/routines";

export type DaozaiTaskItem = DaozaiSnapshot["tasks"]["items"][number];
export type DaozaiRoutineItem = DaozaiSnapshot["routines"]["items"][number];
export const ROUTINE_REVISION_GAP = "Routine records have no authoritative revision; updatedAt is an observation version and permits open only.";

function errorStatus(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && typeof (error as { status?: unknown }).status === "number"
    ? (error as { status: number }).status
    : undefined;
}

export function taskProjectionStatus(task: TaskView): DaozaiTaskItem["status"] {
  if (task.run?.status === "running" || task.run?.status === "waiting") return "in-progress";
  if (task.run?.status === "cancelled") return "cancelled";
  if (task.column === "done") return "completed";
  return task.column === "doing" ? "in-progress" : "open";
}

export function projectTasks(tasks: readonly TaskView[]): DaozaiSnapshot["tasks"] {
  const unique = new Map<string, DaozaiTaskItem>();
  for (const task of tasks) {
    if (task.archivedAt) continue;
    const parsed = daozaiTaskItemSchema.safeParse({
      target: { kind: "task", boardId: task.boardId, taskId: task.taskId }, source: "task",
      title: truncateText(task.title, 160), summary: "", status: taskProjectionStatus(task),
      revision: task.revision, updatedAt: task.updatedAt, capabilities: ["open"],
    });
    if (parsed.success) {
      const key = JSON.stringify(parsed.data.target);
      const existing = unique.get(key);
      if (!existing || parsed.data.revision > existing.revision) unique.set(key, parsed.data);
    }
  }
  if (!unique.size && tasks.some((task) => !task.archivedAt)) return { state: "error", items: [], error: { code: "invalid_schema", message: "Task summaries are unavailable." } };
  return unique.size ? { state: "ready", ...boundedList([...unique.values()]) } : { state: "empty", items: [] };
}

export function projectTaskState(tasks: readonly TaskView[]) {
  return { domain: projectTasks(tasks), sources: tasks.filter((task) => !task.archivedAt).map((task) => ({
    boardId: task.boardId, taskId: task.taskId, revision: task.revision, column: task.column,
    status: task.run?.status, updatedAt: task.updatedAt,
  })) };
}

export async function loadTaskProjection(signal?: AbortSignal): Promise<DaozaiSnapshot["tasks"]> {
  try {
    return projectTasks(await readTaskBoards(signal));
  } catch (error) {
    if (signal?.aborted) throw error;
    return taskProjectionFailure(error);
  }
}

export function taskProjectionFailure(error: unknown): DaozaiSnapshot["tasks"] {
  if ([401, 403].includes(errorStatus(error) ?? 0)) return { state: "forbidden", items: [], message: "Task summaries are not permitted." };
  if (errorStatus(error) === 404) return { state: "unsupported", items: [] };
  return { state: "error", items: [], error: { code: "desktop_unavailable", message: "Task summaries could not be loaded." } };
}

export function projectRoutines(routines: readonly Routine[], runs: readonly RoutineRun[]): DaozaiSnapshot["routines"] {
  const items: DaozaiRoutineItem[] = [];
  for (const routine of routines) {
    if (!Number.isSafeInteger(routine.updatedAt) || routine.updatedAt < 0 || routine.updatedAt > 8.64e15) continue;
    if (routine.nextRunAt !== null && (!Number.isFinite(routine.nextRunAt) || Math.abs(routine.nextRunAt) > 8.64e15)) continue;
    const run = runs.filter((candidate) => candidate.routineId === routine.id)
      .sort((left, right) => right.createdAt - left.createdAt)[0];
    const parsed = daozaiRoutineItemSchema.safeParse({
      target: { kind: "routine", routineId: routine.id, ...(run ? { runId: run.id } : {}) }, source: "routine",
      title: truncateText(routine.name, 160), summary: "", enabled: routine.enabled, revision: routine.updatedAt,
      ...(routine.nextRunAt === null ? {} : { nextRunAt: new Date(routine.nextRunAt).toISOString() }),
      updatedAt: new Date(routine.updatedAt).toISOString(), execution: run ? { runId: run.id } : {}, capabilities: ["open"],
    });
    if (parsed.success) items.push(parsed.data);
  }
  if (!items.length && routines.length) return { state: "error", items: [], error: { code: "invalid_schema", message: "Routine summaries are unavailable." } };
  return items.length ? { state: "ready", ...boundedList(items) } : { state: "empty", items: [] };
}
