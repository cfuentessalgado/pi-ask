import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import askExtension from "../extensions/ask/index.ts";

type RegisteredTool = {
  name?: string;
  description?: string;
  promptGuidelines?: string[];
  execute: (
    toolCallId: string,
    params: unknown,
    signal: AbortSignal,
    onUpdate: ((update: unknown) => void) | undefined,
    ctx: unknown,
  ) => Promise<any>;
};

function registeredTool(): RegisteredTool {
  let tool: RegisteredTool | undefined;
  askExtension({ registerTool: (registered: RegisteredTool) => { tool = registered; } } as any);
  assert.ok(tool);
  return tool;
}

function fakeCtx(selects: Array<string | undefined>, inputs: unknown[] = []) {
  const selectCalls: Array<{ question: string; choices: string[] }> = [];
  const inputCalls: Array<{ header: string; question: string }> = [];
  const notifications: Array<{ title: string; level: string }> = [];

  return {
    ctx: {
      ui: {
        async select(question: string, choices: string[]) {
          selectCalls.push({ question, choices });
          return selects.shift();
        },
        async input(header: string, question: string) {
          inputCalls.push({ header, question });
          return inputs.shift();
        },
        notify(title: string, level: string) {
          notifications.push({ title, level });
        },
      },
    },
    selectCalls,
    inputCalls,
    notifications,
  };
}

test("registers a model-facing question tool with strong ask guidance", () => {
  const tool = registeredTool();

  assert.equal(tool.name, "question");
  assert.match(tool.description ?? "", /Use this tool when you need to ask the user questions during execution/);
  assert.ok(tool.promptGuidelines?.some((guideline) => guideline.includes("Prefer question over plain assistant text")));
});

test("single-choice questions return the selected label and summarize it as text", async () => {
  const tool = registeredTool();
  const fake = fakeCtx(["SQLite — simple local database"]);

  const result = await tool.execute("1", {
    questions: [{
      header: "Database",
      question: "Database strategy?",
      options: [{ label: "SQLite", description: "simple local database" }],
    }],
  }, new AbortController().signal, undefined, fake.ctx);

  assert.equal(result.content[0].text, "User answered:\n1. Database strategy?: SQLite");
  assert.deepEqual(result.details.answers, [{ question: "Database strategy?", selected: ["SQLite"] }]);
  assert.deepEqual(fake.notifications, [{ title: "Question: Database", level: "info" }]);
});

test("custom answers are trimmed and returned", async () => {
  const tool = registeredTool();
  const fake = fakeCtx(["Custom answer…"], ["  use DuckDB  "]);

  const result = await tool.execute("1", {
    questions: [{ question: "Database strategy?", options: [{ label: "SQLite" }] }],
  }, new AbortController().signal, undefined, fake.ctx);

  assert.deepEqual(result.details.answers, [{ question: "Database strategy?", selected: ["use DuckDB"] }]);
});

test("multiple-choice questions toggle options until Done", async () => {
  const tool = registeredTool();
  const fake = fakeCtx(["  Minimal", "  Vim keys", "Done"]);

  const result = await tool.execute("1", {
    questions: [{
      question: "UI style?",
      multiple: true,
      options: [{ label: "Minimal" }, { label: "Vim keys" }],
    }],
  }, new AbortController().signal, undefined, fake.ctx);

  assert.deepEqual(result.details.answers, [{ question: "UI style?", selected: ["Minimal", "Vim keys"] }]);
  assert.equal(fake.selectCalls[2].question, "UI style?\n\nSelected: Minimal; Vim keys");
});

test("custom question UI wraps prompts, options, and descriptions to the terminal width", async () => {
  const tool = registeredTool();
  let renderedLines: string[] = [];
  const workingIndicatorCalls: Array<{ frames: string[] } | undefined> = [];

  const result = await tool.execute("1", {
    questions: [{
      question: "Which persistence strategy best fits the offline-first synchronization requirements?",
      options: [{
        label: "Embedded SQLite database with migration support",
        description: "Keeps local data durable while users are disconnected.",
      }],
    }],
  }, new AbortController().signal, undefined, {
    ui: {
      custom(factory: any) {
        let selection: any;
        const component = factory({ requestRender() {} }, undefined, undefined, (value: any) => { selection = value; });
        renderedLines = component.render(24);
        assert.equal(component.render(24), renderedLines, "unchanged frames should reuse cached lines");
        component.handleInput("\u001b[B");
        assert.notEqual(component.render(24), renderedLines, "navigation should invalidate cached lines");
        component.handleInput("\u001b[A");
        component.handleInput("\r");
        return Promise.resolve(selection);
      },
      async input() { return undefined; },
      async select() { return undefined; },
      setWorkingIndicator(options?: { frames: string[] }) { workingIndicatorCalls.push(options); },
      notify() {},
    },
  });

  assert.deepEqual(workingIndicatorCalls, [{ frames: [] }, undefined]);
  assert.ok(renderedLines.length > 8);
  assert.ok(renderedLines.every((line) => visibleWidth(line) <= 24));
  assert.match(renderedLines.join("\n"), /offline-first\s+synchronization/);
  assert.match(renderedLines.join("\n"), /migration\s+support/);
  assert.match(renderedLines.join("\n"), /disconnected/);
  assert.deepEqual(result.details.answers[0].selected, ["Embedded SQLite database with migration support"]);
});

test("cancellation returns partial answers without throwing", async () => {
  const tool = registeredTool();
  const fake = fakeCtx(["A", "Cancel question"]);

  const result = await tool.execute("1", {
    questions: [
      { question: "First?", options: [{ label: "A" }] },
      { question: "Second?", options: [{ label: "B" }] },
    ],
  }, new AbortController().signal, undefined, fake.ctx);

  assert.equal(result.content[0].text, "User cancelled the question request.");
  assert.deepEqual(result.details, { cancelled: true, answers: [{ question: "First?", selected: ["A"] }] });
});
