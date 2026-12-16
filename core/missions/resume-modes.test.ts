import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createFixture, createMission, environment } from "./fixture.ts";
import { Workspaces } from "../workspaces/service.ts";
import { git } from "../workspaces/git.ts";

it("keeps the first recovery read-only, then allows confirmed edits on the same native cursor",async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),"eac-modes-")));
  const root = join(dir,"repo");
  const db = join(dir,"missions.db");
  let f = createFixture(db);
  try {
    await git(dir,"init","-b","main",root);
    const file = join(root,"sample");
    writeFileSync(file,"base");
    const workspace = await new Workspaces(f.runtime.contextValue.db,join(dir,"storage")).register(root,"env-1");
    const missionId = await createMission(f,{agent:"codex",workspaceId:workspace.workspaceId,environment:environment({kind:"local"}),prompt:"original"});
    const cursor = f.runtime.store.latestRun(missionId)!.nativeSessionId;
    expect(cursor).toBeTruthy();
    f.close();
    f = createFixture(db);
    const adapter = f.adapters.adapter("codex");
    const resume = adapter.resume.bind(adapter);
    const sent:string[] = [];
    adapter.resume = async (request,sink) => {
      expect(request.resumeFromSessionId).toBe(cursor);
      expect(request.policy?.cwd).toBe(root);
      sent.push(request.prompt);
      if (!request.readOnlyResume) writeFileSync(file, request.prompt);
      return resume(request,sink);
    };
    const mission = () => f.runtime.withRecovery(f.runtime.store.requireMission(missionId));
    const follow = (commandId:string,normalPermissions:boolean,message:string) => f.runtime.execute({
      type:"mission.resume",commandId,missionId,expectedRevision:mission().revision,normalPermissions,message,
    });
    expect(mission().recovery?.normal).toBe(false);
    await expect(follow("early",true,"edit")).rejects.toThrow();
    const check = await follow("inspect",false,"report progress");
    adapter.finish(check.runId!);
    expect(readFileSync(file,"utf8")).toBe("base");
    expect(mission().status).toBe("succeeded");
    expect(mission().recovery?.normal).toBe(true);
    await expect(follow("wrong",false,"edit")).rejects.toThrow();
    await expect(follow("repeat",true,"original")).rejects.toThrow();
    await expect(follow("empty",true,"  ")).rejects.toThrow();
    const edited = await follow("edit",true,"new content");
    adapter.finish(edited.runId!);
    expect(readFileSync(file,"utf8")).toBe("new content");
    expect(sent).toEqual(["report progress","new content"]);
    expect(mission().status).toBe("succeeded");
    expect(adapter.sessionOf(edited.runId!)).toBe(cursor);
    expect(mission().recovery).toBeUndefined();
  } finally { f.close(); rmSync(dir,{recursive:true,force:true}); }
});

it.each(["failed","cancelled"] as const)("continues a %s run with a new message and normal permissions",async status => {
  const f = createFixture();
  try {
    const missionId = await createMission(f,{prompt:"old"});
    const run = f.runtime.store.latestRun(missionId)!;
    const adapter = f.adapters.adapter("hermes");
    if (status === "failed") adapter.emitRaw(run.id,run.lastAdapterSeq+1,"run.failed",{code:"test",message:"failed"});
    else await f.runtime.execute({type:"mission.cancel",commandId:"stop",missionId,expectedRevision:f.runtime.store.requireMission(missionId).revision});
    const mission = f.runtime.store.requireMission(missionId);
    expect(mission.status).toBe(status);
    expect(f.runtime.withRecovery(mission).recovery?.normal).toBe(true);
    const resume = adapter.resume.bind(adapter);
    const sent:string[] = [];
    adapter.resume = (req,sink) => {
      expect(req.readOnlyResume).toBe(false);
      expect(req.resumeFromSessionId).toBe(run.nativeSessionId);
      sent.push(req.prompt);
      return resume(req,sink);
    };
    await f.runtime.execute({type:"mission.resume",commandId:"next",missionId,expectedRevision:mission.revision,normalPermissions:true,message:"new"});
    expect(sent).toEqual(["new"]);
    expect(f.runtime.store.requireMission(missionId).status).toBe("running");
  } finally { f.close(); }
});
