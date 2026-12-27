import { test, expect } from "bun:test";
import { describeTools } from "./transcript";

test("tool summary counts distinct edits and excludes failed and pending operations", () => {
  const edit = {id:"a",name:"Edit",input:{file_path:"a.ts"},output:"ok"};
  expect(describeTools([edit,edit,{...edit,id:"b",input:{file_path:"b.ts"}},
    {...edit,id:"c",name:"Bash",input:{command:"bun test"}},
    {...edit,id:"d",name:"Read",isError:true},{...edit,id:"e",name:"Read",output:undefined}]))
    .toBe("Edited 2 files, ran tests");
});
