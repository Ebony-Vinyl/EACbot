import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { cleanupReviews } from "./cleanup.ts";

it("only removes expired review scratch directories with the expected contents",async () => {
  const temp = await mkdtemp(join(tmpdir(),"eac-sweep-test-"));
  const now = Date.now();
  const old = new Date(now - 7200000);
  async function make(name:string,file = "before",fresh = false) {
    const path = join(temp,name);
    await mkdir(path);
    await writeFile(join(path,file),"fixture");
    if (!fresh) await utimes(join(path,file),old,old);
    await utimes(path,old,old);
    return path;
  }
  try {
    const stale = await make("eac-review-abc123");
    const other = await make("eac-review-keep");
    const unknown = await make("eac-review-ABC789","personal");
    const active = await make("eac-review-aBC456","after",true);
    const recent = await make("eac-review-QWE123");
    await utimes(recent,new Date(now-1000),new Date(now-1000));
    const link = join(temp,"eac-review-LNK456");
    await symlink(other,link,"junction");
    await cleanupReviews(temp,now);
    expect(existsSync(stale)).toBe(false);
    for (const path of [other,unknown,active,recent,link]) expect(existsSync(path)).toBe(true);
    expect(existsSync(join(other,"before"))).toBe(true);
    await cleanupReviews(temp,now);
  } finally { await rm(temp,{recursive:true,force:true}); }
});
