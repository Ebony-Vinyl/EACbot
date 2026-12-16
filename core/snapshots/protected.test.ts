import { expect, it } from "vitest";
import { protectedRoot } from "./protected.ts";

it("guards Windows known folders, custom drives, parents and case variants", () => {
  const check = (root:string) => protectedRoot(root,"win32","C:\\Users\\Test",{APPDATA:"D:\\Profiles\\Roaming",LOCALAPPDATA:"E:\\Local"});
  for (const root of ["C:\\","C:\\Users","c:\\users\\test","D:\\Profiles","D:\\profiles\\roaming","E:\\Local"]) expect(check(root)).toBe(true);
  expect(check("C:\\Users\\Test\\repo")).toBe(false);
  expect(check("D:\\Profiles2")).toBe(false);
});
it("guards macOS system roots, user folders and ancestors without excluding repositories inside them", () => {
  const check = (root:string) => protectedRoot(root,"darwin","/People/team/test",{});
  for (const root of ["/","/Users","/Volumes","/People","/People/team","/People/team/test/Library","/People/team/test/Documents"]) expect(check(root)).toBe(true);
  expect(check("/Volumes/projects/repo")).toBe(false);
  expect(check("/People/team/test/Documents/repo")).toBe(false);
});
