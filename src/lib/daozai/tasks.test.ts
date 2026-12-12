import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskView } from "@/features/tasks/api";
import { ApiError } from "@/state/api";
import { daozaiRoutineItemSchema, daozaiTaskItemSchema } from "../../../shared/daozai";
import type { Routine, RoutineRun } from "../../../shared/routines";
import { loadTaskProjection, projectRoutines, projectTasks, projectTaskState, ROUTINE_REVISION_GAP, taskProjectionFailure } from "./tasks";

const fixture = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/features/tasks/api", () => ({ readTaskBoards: fixture.read }));
const at = "2026-12-11T00:00:00Z";
const task = (patch: Partial<TaskView> = {}): TaskView => ({ boardId: "board-1", taskId: "task-1", title: "Same title", column: "todo", revision: 8, createdAt: at, updatedAt: at, ...patch });
beforeEach(() => fixture.read.mockReset());

describe("desktop board and routine projections", () => {
  it("keeps board identity, revision and column metadata without exposing move actions", () => {
    const result = projectTaskState([task()]);
    expect(result.domain.items[0]).toMatchObject({ target: { boardId: "board-1", taskId: "task-1" }, revision: 8, capabilities: ["open"] });
    expect(result.sources[0]).toMatchObject({ revision: 8, column: "todo" });
    expect(daozaiTaskItemSchema.safeParse(result.domain.items[0]).success).toBe(true);
  });

  it("keeps a running or waiting execution in progress even if a column claims done", () => {
    const result = projectTasks([task({ column: "done", run: { runId: "run-1", status: "waiting" } })]);
    expect(result.items[0]?.status).toBe("in-progress");
    expect(result.items[0]?.capabilities).toEqual(["open"]);
  });

  it("chooses the newest revision by board and task, never by matching titles", () => {
    const result = projectTasks([task(), task({ revision: 9 }), task({ boardId: "board-2" }), task({ taskId: "archived", archivedAt: at })]);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.revision).toBe(9);
  });

  it("reads on demand with the caller's abort signal", async () => {
    const controller = new AbortController();
    fixture.read.mockResolvedValue([task()]);
    expect((await loadTaskProjection(controller.signal)).state).toBe("ready");
    expect(fixture.read).toHaveBeenCalledWith(controller.signal);
  });

  it("reports permission refusal without pretending the board is empty", () => {
    expect(taskProjectionFailure(new ApiError("not permitted", 403))).toMatchObject({ state: "forbidden", items: [] });
    expect(taskProjectionFailure(new ApiError("missing", 404))).toMatchObject({ state: "unsupported", items: [] });
  });

  it("does not invent a schedule or merge a routine with a board task of the same name", () => {
    const routine = { id: "routine-1", name: "Same title", enabled: true, createdAt: 1000, updatedAt: 2000, nextRunAt: 5000 } as Routine;
    const run = { id: "routine-run", routineId: "routine-1", createdAt: 2500, status: "running" } as RoutineRun;
    const result = projectRoutines([routine], [run]);
    expect(result.items[0]).toMatchObject({ target: { kind: "routine", routineId: "routine-1", runId: "routine-run" }, nextRunAt: new Date(5000).toISOString(), capabilities: ["open"], revision: 2000 });
    expect(daozaiRoutineItemSchema.safeParse(result.items[0]).success).toBe(true);
    expect(ROUTINE_REVISION_GAP).toContain("no authoritative revision");
    expect(projectTasks([task()]).items[0]?.target.kind).toBe("task");
  });

  it("returns explicit invalid data and empty states", () => {
    expect(projectTasks([]).state).toBe("empty");
    expect(projectTasks([task({ revision: Number.NaN })]).state).toBe("error");
    expect(projectRoutines([{ id: "invalid", updatedAt: Infinity } as Routine], []).state).toBe("error");
  });
});
