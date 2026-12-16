import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFixture, environment } from "../core/missions/fixture.ts";
import { Workspaces } from "../core/workspaces/service.ts";

async function backend(dir, restart) {
  const f = createFixture(join(dir, "missions.db"));
  const runtime = f.runtime;
  const adapter = f.adapters.adapter("codex");
  for (const method of ["start", "resume"]) {
    const original = adapter[method].bind(adapter);
    adapter[method] = async (request, sink) => {
      if (method === "resume") {
        assert.equal(request.readOnlyResume,true);
        assert.notEqual(request.prompt,"isolated");
        assert.match(request.prompt,/不要重复/);
        assert.equal(request.resumeFromSessionId,restart.cursor);
      }
      appendFileSync(join(dir, "calls"), method + "\n");
      assert.equal(request.policy.cwd, join(dir, "plain"));
      return original(request, sink);
    };
  }
  const service = new Workspaces(runtime.contextValue.db, join(dir, "managed"));
  const folder = await service.register(join(dir, "plain"), "env-1", true);
  const command = {type:"mission.create",commandId:"fixture-start",agent:"codex",environment:environment({kind:"local"}),
    workspaceId:folder.workspaceId,title:"restart",prompt:"isolated"};
  if (!restart) {
    const {missionId} = await runtime.execute(command);
    const run = runtime.store.latestRun(missionId);
    assert.equal(run.status,"running");
    assert.ok(run.nativeSessionId);
    for (let i=1;i<=4;i++) adapter.emitRaw(run.id,run.lastAdapterSeq+i,"run.output",{text:"progress",stream:"assistant"});
    process.send({missionId,runId:run.id,cursor:run.nativeSessionId});
    setInterval(() => {}, 60000);
    return;
  }
  const [mission] = runtime.recover().openMissions;
  assert.equal(mission.status,"interrupted");
  assert.equal(readFileSync(join(dir,"calls"),"utf8"),"start\n");
  const run = runtime.store.latestRun(mission.id);
  assert.equal(run.id,restart.runId);
  assert.equal(run.nativeSessionId,restart.cursor);
  assert.equal(mission.id,restart.missionId);
  assert.equal((await runtime.execute(command)).replayed,true);
  const resume = {type:"run.reconcile",commandId:"fixture-resume",missionId:mission.id,runId:run.id,expectedRevision:mission.revision,action:"resume"};
  await runtime.execute(resume);
  assert.equal((await runtime.execute(resume)).replayed,true);
  adapter.finish(run.id);
  assert.equal(runtime.store.requireRun(run.id).status,"completed");
  assert.equal(runtime.store.requireMission(mission.id).runIds.length,1);
  assert.equal(runtime.log.events(mission.id).filter(e=>e.type==="run.output").length,4);
  f.close();
}

if (process.send) {
  const [dir, restart] = process.argv.slice(2);
  await backend(dir, restart && JSON.parse(restart));
} else {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),"eac-stage2-")));
  mkdirSync(join(dir,"plain"));
  const start = args => fork(new URL(import.meta.url), [dir,...args], {cwd:dir,timeout:20000});
  try {
    const first = start([]);
    const exit = once(first,"exit");
    const [state] = await Promise.race([once(first,"message"),exit.then(() => { throw Error("backend exited before readiness"); })]);
    assert.ok(first.kill("SIGKILL"));
    assert.equal((await exit)[1],"SIGKILL");
    const second = start([JSON.stringify(state)]);
    assert.equal((await once(second,"exit"))[0],0);
    assert.equal(readFileSync(join(dir,"calls"),"utf8"),"start\nresume\n");
    console.log({first:first.pid,second:second.pid,signal:"SIGKILL",folder:"non-git",starts:1,resumes:1,runs:1,state:"completed"});
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}
