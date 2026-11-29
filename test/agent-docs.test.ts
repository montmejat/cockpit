// What agents read in a project and what its CI enforces, found in the repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentDocs, firstSentence, frontmatter, globRe } from "../src/agent-docs.ts";

function project(t: { after: (f: () => void) => void }, files: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), "cockpit-docs-")), root = join(home, "p");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); }
  const d = agentDocs(root, Object.keys(files), home);
  return { ...d, of: (p: string) => d.docs.find((x) => x.path === p) };
}

test("Cursor's rules reach Cursor only, by their frontmatter", (t) => {
  const p = project(t, {
    ".cursor/rules/rt.mdc": "---\ndescription: Hot path\nglobs: hal/**,law/*.{c,h}pp\nalwaysApply: false\n---\n# x\n",
    ".cursor/rules/all.mdc": "---\nalwaysApply: true\nglobs: gone/**\n---\n",
    ".cursor/rules/pick.mdc": "---\ndescription: When profiling\n---\n",
    ".cursor/rules/gone.mdc": "---\nglobs: old/**\n---\n",
    ".cursor/rules/plain.md": "not a rule",
    "hal/a/b.cpp": "", "law/x.hpp": "", "law/x.py": "",
  });
  const rt = p.of(".cursor/rules/rt.mdc")!;
  assert.deepEqual([rt.claude, rt.cursor, rt.hits, rt.says], ["look", "file", 2, "Hot path"]);
  assert.equal(p.of(".cursor/rules/all.mdc")!.cursor, "always");
  assert.equal(p.of(".cursor/rules/pick.mdc")!.cursor, "relevant");
  assert.equal(p.of(".cursor/rules/gone.mdc")!.hits, 0);
  assert.equal(p.of(".cursor/rules/plain.md")!.cursor, "look");
});

test("Claude reads CLAUDE.md with its imports; AGENTS.md only without one", (t) => {
  const both = project(t, { "CLAUDE.md": "See @docs/a.md, not `@docs/b.md`", "docs/a.md": "A.", "docs/b.md": "B.", "AGENTS.md": "x", "sub/CLAUDE.md": "y",
    ".claude/rules/r.md": "---\npaths:\n  - \"sub/**\"\n---\n" });
  assert.equal(both.of("docs/a.md")!.claude, "always");
  assert.equal(both.of("docs/b.md"), undefined);
  assert.equal(both.of("AGENTS.md")!.claude, "look");
  assert.equal(both.of("AGENTS.md")!.cursor, "always");
  assert.equal(both.of("sub/CLAUDE.md")!.claude, "file");
  assert.equal(both.of(".claude/rules/r.md")!.hits, 1);
  assert.deepEqual(both.folders.map((f) => [f.dir, f.docs.length]), [["docs", 1]]);
  assert.equal(project(t, { "AGENTS.md": "x" }).of("AGENTS.md")!.claude, "always");
});

test("GitLab's checking jobs, through its includes, with what makes them optional", (t) => {
  const { ci } = project(t, {
    ".gitlab-ci.yml": "include:\n  - local: '/ci/t.yml'\nstages:\n  - test\nrelease:\n  script:\n    - x\nbuild:\n  stage: build\n  script: [x]\n",
    "ci/t.yml": [
      ".base:", "  stage: test", "format:cpp:", "  stage: static-checks", "  script: [x]",
      "test:integration:", "  extends: .base", "  rules:", "    - if: $CI_COMMIT_BRANCH", "  script: [x]",
      "test:tsan:", "  extends: .base", "  rules:", "    - if: $CI_PIPELINE_SOURCE == \"schedule\"", "    - if: $X", "      when: manual", "  script: [x]",
      "hil:arm:", "  stage: hil", "  script: [x]", "  rules:", "    - if: '$HIL != \"true\"'", "      when: never", "    - if: '$CI_COMMIT_BRANCH'",
      "hil-warning:", "  stage: hil", "  script: [x]", "  rules:", "    - if: '$HIL != \"true\"'", ""].join("\n"),
    "ci/unused.yml": "lint:\n  script: [x]\n",
  });
  assert.deepEqual(ci.map((j) => [j.name, j.layer, j.note]), [
    ["format:cpp", "static", ""], ["test:integration", "verification", ""], ["test:tsan", "verification", "scheduled or by hand"], ["hil:arm", "verification", "off unless HIL"]]);
  assert.equal(ci[0].line, 3);
});

test("GitHub's jobs", (t) => {
  const { ci } = project(t, { ".github/workflows/ci.yml": "on:\n  push:\njobs:\n  lint:\n    steps: []\n  publish:\n    steps: []\n" });
  assert.deepEqual(ci.map((j) => [j.name, j.line]), [["lint", 4]]);
});

test("what a document says it is", () => {
  assert.equal(firstSentence("# T\n\n![b](x)\n\n- a\n\nThe **glossary** of [it](y). More."), "The glossary of it.");
  assert.equal(firstSentence("# Only a title\n"), "Only a title");
  assert.equal(frontmatter("---\npaths: [\"a/**\", b]\n---\nx").meta.paths, "a/**,b");
  assert.ok(globRe("**/*").test("a") && globRe("**/*.cpp").test("x/y.cpp") && !globRe("a/*").test("a/b/c"));
});
