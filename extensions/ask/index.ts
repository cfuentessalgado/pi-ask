import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

type AskOption = {
  label: string;
  description?: string;
};

type AskQuestion = {
  header?: string;
  question: string;
  options: AskOption[];
  multiple: boolean;
  custom: boolean;
};

type AskAnswer = {
  question: string;
  selected: string[];
};

type AskParams = {
  questions?: Array<{
    header?: string;
    question: string;
    options: AskOption[];
    multiple?: boolean;
    custom?: boolean;
  }>;
};

type CustomComponent = {
  render(width: number): string[];
  handleInput?(data: string): void;
  invalidate(): void;
};

type QuestionSelectResult =
  | { type: "submit"; selected: string[] }
  | { type: "custom"; selected: string[] }
  | { type: "cancel" };

type UiContext = {
  mode: "tui" | "rpc" | "json" | "print";
  ui: {
    input(header: string, question: string, options: { signal: AbortSignal }): Promise<unknown>;
    select(question: string, choices: string[], options: { signal: AbortSignal }): Promise<string | undefined>;
    custom?<T>(factory: (tui: { requestRender(): void }, theme: unknown, keybindings: unknown, done: (result: T) => void) => CustomComponent): Promise<T>;
    setWorkingIndicator?(options?: { frames: string[]; intervalMs?: number }): void;
    notify(title: string, level: "info" | "success" | "warning" | "error"): void;
  };
};

type ToolUpdate = {
  content: Array<{ type: "text"; text: string }>;
};

const CUSTOM_CHOICE = "Custom answer…";
const DONE_CHOICE = "Done";
const CANCEL_CHOICE = "Cancel question";

class AskCancelled extends Error {
  constructor(message = "question was cancelled") {
    super(message);
    this.name = "AskCancelled";
  }
}

function abortIfNeeded(signal: AbortSignal) {
  if (signal.aborted) throw new AskCancelled();
}

function normalizeAskInput(params: AskParams): AskQuestion[] {
  return (params.questions ?? []).map((question) => ({
    ...question,
    multiple: question.multiple ?? false,
    custom: question.custom ?? true,
  }));
}

class ChoiceSet {
  private readonly selected = new Set<string>();
  private readonly options: AskOption[];

  constructor(options: AskOption[]) {
    this.options = options;
  }

  singleChoices(includeCustom: boolean): string[] {
    return [...this.optionChoices(), ...(includeCustom ? [CUSTOM_CHOICE] : []), CANCEL_CHOICE];
  }

  multipleChoices(includeCustom: boolean): string[] {
    return [
      ...this.options.map((option) => `${this.selected.has(option.label) ? "✓" : " "} ${this.optionText(option)}`),
      ...(includeCustom ? [CUSTOM_CHOICE] : []),
      DONE_CHOICE,
      CANCEL_CHOICE,
    ];
  }

  selectedLabels(): string[] {
    return Array.from(this.selected);
  }

  selectedSummary(): string {
    const selected = this.selectedLabels();
    return selected.length > 0 ? `\n\nSelected: ${selected.join("; ")}` : "";
  }

  labelForChoice(choice: string): string {
    const normalized = choice.replace(/^[✓ ]\s/, "");
    const match = this.options.find((option) => this.optionText(option) === normalized || option.label === normalized);
    return match?.label ?? normalized;
  }

  toggle(label: string) {
    if (this.selected.has(label)) this.selected.delete(label);
    else this.selected.add(label);
  }

  private optionChoices(): string[] {
    return this.options.map((option) => this.optionText(option));
  }

  private optionText(option: AskOption): string {
    return option.description ? `${option.label} — ${option.description}` : option.label;
  }
}

function questionTitle(question: AskQuestion, index: number, total: number): string {
  const prefix = total > 1 ? `Question ${index + 1}/${total}` : "Question";
  return question.header ? `${prefix}: ${question.header}` : prefix;
}

function formatAnswers(answers: AskAnswer[]): string {
  if (answers.length === 0) return "User did not answer any questions.";
  return [
    "User answered:",
    ...answers.map((answer, index) => {
      const selected = answer.selected.length > 0 ? answer.selected.join("; ") : "No answer";
      return `${index + 1}. ${answer.question}: ${selected}`;
    }),
  ].join("\n");
}

async function askCustom(ctx: UiContext, question: AskQuestion, signal: AbortSignal): Promise<string | undefined> {
  abortIfNeeded(signal);
  const value = await ctx.ui.input(question.header ?? "Custom answer", question.question, { signal });
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || undefined;
}

async function askSingle(ctx: UiContext, question: AskQuestion, signal: AbortSignal): Promise<string[]> {
  if (ctx.mode === "tui" && ctx.ui.custom) return askSingleWithQuestionSelect(ctx, question, signal);

  const choices = new ChoiceSet(question.options);

  while (true) {
    const choice = await ctx.ui.select(question.question, choices.singleChoices(question.custom), { signal });
    abortIfNeeded(signal);

    if (!choice || choice === CANCEL_CHOICE) throw new AskCancelled("user cancelled the question request");
    if (choice === CUSTOM_CHOICE) {
      const custom = await askCustom(ctx, question, signal);
      if (custom) return [custom];
      continue;
    }

    return [choices.labelForChoice(choice)];
  }
}

async function askSingleWithQuestionSelect(ctx: UiContext, question: AskQuestion, signal: AbortSignal): Promise<string[]> {
  while (true) {
    abortIfNeeded(signal);
    const result = await renderQuestionSelect(ctx, question, new Set(), false);
    abortIfNeeded(signal);

    if (result.type === "cancel") throw new AskCancelled("user cancelled the question request");
    if (result.type === "submit") return result.selected;

    const custom = await askCustom(ctx, question, signal);
    if (custom) return [custom];
  }
}

async function askMultiple(ctx: UiContext, question: AskQuestion, signal: AbortSignal): Promise<string[]> {
  if (ctx.mode === "tui" && ctx.ui.custom) return askMultipleWithCheckboxes(ctx, question, signal);

  const choices = new ChoiceSet(question.options);

  while (true) {
    abortIfNeeded(signal);
    const choice = await ctx.ui.select(`${question.question}${choices.selectedSummary()}`, choices.multipleChoices(question.custom), { signal });
    abortIfNeeded(signal);

    if (!choice || choice === CANCEL_CHOICE) throw new AskCancelled("user cancelled the question request");
    if (choice === DONE_CHOICE) return choices.selectedLabels();
    if (choice === CUSTOM_CHOICE) {
      const custom = await askCustom(ctx, question, signal);
      if (custom) choices.toggle(custom);
      continue;
    }

    choices.toggle(choices.labelForChoice(choice));
  }
}

function renderQuestionSelect(ctx: UiContext, question: AskQuestion, selected: Set<string>, multiple: boolean): Promise<QuestionSelectResult> {
  return ctx.ui.custom!<QuestionSelectResult>((tui, _theme, _keybindings, done) => {
    let index = 0;
    let cachedWidth: number | undefined;
    let cachedLines: string[] | undefined;
    const optionCount = question.options.length;
    const customSelections = Array.from(selected).filter((label) => !question.options.some((option) => option.label === label));
    const customSelectionStart = optionCount;
    const hasCustom = question.custom;
    const customIndex = optionCount + customSelections.length;
    const cancelIndex = customIndex + (hasCustom ? 1 : 0);
    const rowCount = cancelIndex + 1;

    function refresh() {
      cachedWidth = undefined;
      cachedLines = undefined;
      tui.requestRender();
    }

    function move(delta: number) {
      index = (index + delta + rowCount) % rowCount;
      refresh();
    }

    function selectedLabels() {
      return Array.from(selected);
    }

    function labelAtIndex() {
      if (index < optionCount) return question.options[index]?.label;
      if (index >= customSelectionStart && index < customIndex) return customSelections[index - customSelectionStart];
      return undefined;
    }

    function toggle() {
      const label = labelAtIndex();
      if (!label) return;
      if (selected.has(label)) selected.delete(label);
      else selected.add(label);
      refresh();
    }

    function submitCurrent() {
      const label = labelAtIndex();
      if (multiple) done({ type: "submit", selected: selectedLabels() });
      else if (label) done({ type: "submit", selected: [label] });
    }

    return {
      render(width: number) {
        if (cachedLines && cachedWidth === width) return cachedLines;

        // A custom component must never return a line wider than `width`.  Do
        // not use String#slice here: it loses text, splits Unicode glyphs, and
        // can corrupt ANSI styling. Wrap all variable-length content instead.
        if (width <= 0) return [];

        const renderWidth = Math.max(1, width);
        const accent = (text: string) => {
          const themeLike = _theme as { fg?: (color: string, value: string) => string } | undefined;
          return themeLike?.fg ? themeLike.fg("accent", text) : `\u001b[36m${text}\u001b[39m`;
        };
        const dim = (text: string) => {
          const themeLike = _theme as { fg?: (color: string, value: string) => string } | undefined;
          return themeLike?.fg ? themeLike.fg("dim", text) : `\u001b[2m${text}\u001b[22m`;
        };
        const lines: string[] = [];

        function addWrapped(text: string) {
          lines.push(...wrapTextWithAnsi(text, renderWidth));
        }

        function addWrappedWithPrefix(prefix: string, text: string) {
          const prefixWidth = visibleWidth(prefix);
          if (prefixWidth >= renderWidth) {
            addWrapped(prefix + text);
            return;
          }

          const wrapped = wrapTextWithAnsi(text, renderWidth - prefixWidth);
          const continuationPrefix = " ".repeat(prefixWidth);
          for (let lineIndex = 0; lineIndex < wrapped.length; lineIndex++) {
            lines.push(`${lineIndex === 0 ? prefix : continuationPrefix}${wrapped[lineIndex]}`);
          }
        }

        const border = accent("─".repeat(renderWidth));
        lines.push(border, "");
        addWrapped(question.question);
        lines.push("");

        for (let optionIndex = 0; optionIndex < question.options.length; optionIndex++) {
          const option = question.options[optionIndex]!;
          const cursor = optionIndex === index ? "→" : " ";
          const marker = multiple ? `${selected.has(option.label) ? "☑" : "☐"} ` : "";
          addWrappedWithPrefix(`${cursor} ${marker}`, option.label);
          if (option.description) addWrappedWithPrefix("    ", dim(option.description));
        }

        if (multiple) {
          for (let customSelectionIndex = 0; customSelectionIndex < customSelections.length; customSelectionIndex++) {
            const label = customSelections[customSelectionIndex]!;
            const rowIndex = customSelectionStart + customSelectionIndex;
            addWrappedWithPrefix(`${rowIndex === index ? "→" : " "} ☑ `, label);
          }
        }

        if (hasCustom) addWrappedWithPrefix(`${index === customIndex ? "→" : " "} `, CUSTOM_CHOICE);
        addWrappedWithPrefix(`${index === cancelIndex ? "→" : " "} `, CANCEL_CHOICE);

        const hint = multiple
          ? "↑↓ navigate   space toggle   enter confirm   escape/ctrl+c cancel"
          : "↑↓ navigate   enter select   escape/ctrl+c cancel";
        lines.push("", border, "");
        addWrapped(accent(hint));
        cachedWidth = width;
        cachedLines = lines;
        return lines;
      },
      handleInput(data: string) {
        if (data === "\u001b[A") move(-1);
        else if (data === "\u001b[B") move(1);
        else if (data === " " && multiple) toggle();
        else if (data === "\r" || data === "\n") {
          if (index === customIndex) done({ type: "custom", selected: selectedLabels() });
          else if (index === cancelIndex) done({ type: "cancel" });
          else submitCurrent();
        } else if (data === "\u001b" || data === "\u0003") done({ type: "cancel" });
      },
      invalidate() {
        cachedWidth = undefined;
        cachedLines = undefined;
      },
    };
  });
}

async function askMultipleWithCheckboxes(ctx: UiContext, question: AskQuestion, signal: AbortSignal): Promise<string[]> {
  const selected = new Set<string>();

  while (true) {
    abortIfNeeded(signal);
    const result = await renderQuestionSelect(ctx, question, selected, true);
    abortIfNeeded(signal);

    if (result.type === "cancel") throw new AskCancelled("user cancelled the question request");
    if (result.type === "submit") return result.selected;

    const custom = await askCustom(ctx, question, signal);
    if (custom) selected.add(custom);
  }
}

async function askQuestion(ctx: UiContext, question: AskQuestion, signal: AbortSignal): Promise<string[]> {
  return question.multiple ? askMultiple(ctx, question, signal) : askSingle(ctx, question, signal);
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "question",
    label: "Question",
    description: `Use this tool when you need to ask the user questions during execution. This allows you to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take.

Usage notes:
- Ask questions with concise, pre-filled answer choices when that reduces ambiguity
- When \`custom\` is enabled (default), a "Type your own answer" option is added automatically; don't include "Other" or catch-all options
- Answers are returned as arrays of labels; set \`multiple: true\` to allow selecting more than one
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label`,
    promptSnippet: "Ask the user structured questions with pre-filled answer choices and return their answers.",
    promptGuidelines: [
      "Use question when you need to ask the user a clarification, preference, requirement, or design-decision question during execution.",
      "Prefer question over plain assistant text when the user explicitly asks you to ask questions, interview them, or walk through decisions one at a time.",
      "Do not use question for tool permissions, trivial confirmations, or questions answerable from repository context.",
    ],
    parameters: Type.Object({
      questions: Type.Array(Type.Object({
        header: Type.Optional(Type.String({ description: "Short UI label for this question." })),
        question: Type.String({ description: "Full question text to show the user." }),
        options: Type.Array(Type.Object({
          label: Type.String({ description: "Short answer label returned to the model when selected." }),
          description: Type.Optional(Type.String({ description: "Optional extra context shown alongside the label." })),
        }), { minItems: 1 }),
        multiple: Type.Optional(Type.Boolean({ description: "Allow selecting multiple answers. Defaults to false." })),
        custom: Type.Optional(Type.Boolean({ description: "Allow a custom typed answer. Defaults to true." })),
      }), { minItems: 1 }),
    }),
    async execute(_toolCallId: string, params: AskParams, signal: AbortSignal, onUpdate: ((update: ToolUpdate) => void) | undefined, ctx: UiContext) {
      const questions = normalizeAskInput(params);
      const answers: AskAnswer[] = [];

      onUpdate?.({ content: [{ type: "text", text: `Asking user ${questions.length} question${questions.length === 1 ? "" : "s"}…` }] });

      // The active tool normally keeps Pi's working spinner animating. On
      // terminals that redraw the whole screen for each update (notably some
      // mobile SSH clients), that looks like continuous dialog flicker.
      ctx.ui.setWorkingIndicator?.({ frames: [] });
      try {
        for (let index = 0; index < questions.length; index++) {
          const question = questions[index];
          abortIfNeeded(signal);
          ctx.ui.notify(questionTitle(question, index, questions.length), "info");
          answers.push({ question: question.question, selected: await askQuestion(ctx, question, signal) });
        }
      } catch (error) {
        if (!(error instanceof AskCancelled)) throw error;
        return {
          content: [{ type: "text", text: "User cancelled the question request." }],
          details: { cancelled: true, answers },
        };
      } finally {
        ctx.ui.setWorkingIndicator?.();
      }

      return {
        content: [{ type: "text", text: formatAnswers(answers) }],
        details: { answers },
      };
    },
  });
}
