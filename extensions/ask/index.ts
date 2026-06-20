import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type AskOption = {
  label: string;
  description?: string;
};

type AskQuestion = {
  header?: string;
  question: string;
  options: AskOption[];
  multiple?: boolean;
  custom?: boolean;
};

type AskAnswer = {
  question: string;
  selected: string[];
};

const CUSTOM_CHOICE = "Custom answer…";
const DONE_CHOICE = "Done";
const CANCEL_CHOICE = "Cancel ask";

function optionText(option: AskOption): string {
  return option.description ? `${option.label} — ${option.description}` : option.label;
}

function optionLabel(choice: string, options: AskOption[]): string {
  const match = options.find((option) => optionText(option) === choice || option.label === choice);
  return match?.label ?? choice;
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

function abortIfNeeded(signal: AbortSignal) {
  if (signal.aborted) throw new Error("ask was cancelled");
}

async function askCustom(ctx: any, question: AskQuestion, signal: AbortSignal): Promise<string | undefined> {
  abortIfNeeded(signal);
  const value = await ctx.ui.input(question.header ?? "Custom answer", question.question, { signal });
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || undefined;
}

async function askSingle(ctx: any, question: AskQuestion, signal: AbortSignal): Promise<string[] | undefined> {
  const choices = question.options.map(optionText);
  if (question.custom !== false) choices.push(CUSTOM_CHOICE);
  choices.push(CANCEL_CHOICE);

  const choice = await ctx.ui.select(question.question, choices, { signal });
  abortIfNeeded(signal);
  if (!choice || choice === CANCEL_CHOICE) return undefined;
  if (choice === CUSTOM_CHOICE) {
    const custom = await askCustom(ctx, question, signal);
    return custom ? [custom] : undefined;
  }
  return [optionLabel(choice, question.options)];
}

async function askMultiple(ctx: any, question: AskQuestion, signal: AbortSignal): Promise<string[] | undefined> {
  const selected = new Set<string>();

  while (true) {
    abortIfNeeded(signal);
    const choices = question.options.map((option) => {
      const prefix = selected.has(option.label) ? "✓" : " ";
      return `${prefix} ${optionText(option)}`;
    });
    if (question.custom !== false) choices.push(CUSTOM_CHOICE);
    choices.push(DONE_CHOICE, CANCEL_CHOICE);

    const suffix = selected.size > 0 ? `\n\nSelected: ${Array.from(selected).join("; ")}` : "";
    const choice = await ctx.ui.select(`${question.question}${suffix}`, choices, { signal });
    abortIfNeeded(signal);

    if (!choice || choice === CANCEL_CHOICE) return undefined;
    if (choice === DONE_CHOICE) return Array.from(selected);
    if (choice === CUSTOM_CHOICE) {
      const custom = await askCustom(ctx, question, signal);
      if (custom) {
        if (selected.has(custom)) selected.delete(custom);
        else selected.add(custom);
      }
      continue;
    }

    const normalized = choice.replace(/^[✓ ]\s/, "");
    const label = optionLabel(normalized, question.options);
    if (selected.has(label)) selected.delete(label);
    else selected.add(label);
  }
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "ask",
    label: "Ask User",
    description: "Ask the user structured questions with pre-filled answer choices and return their answers.",
    promptSnippet: "Ask the user structured questions with pre-filled answer choices.",
    promptGuidelines: [
      "Use ask when blocked by an important product, design, or implementation decision and pre-filled options would reduce ambiguity.",
      "Do not use ask for tool permissions, trivial confirmations, or questions answerable from repository context.",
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
    async execute(_toolCallId: string, params: { questions?: AskQuestion[] }, signal: AbortSignal, onUpdate: ((update: { content: Array<{ type: "text"; text: string }> }) => void) | undefined, ctx: any) {
      const questions = (params.questions ?? []) as AskQuestion[];
      const answers: AskAnswer[] = [];

      onUpdate?.({ content: [{ type: "text", text: `Asking user ${questions.length} question${questions.length === 1 ? "" : "s"}…` }] });

      for (let index = 0; index < questions.length; index++) {
        const question = questions[index];
        abortIfNeeded(signal);
        ctx.ui.notify(questionTitle(question, index, questions.length), "info");

        const selected = question.multiple
          ? await askMultiple(ctx, question, signal)
          : await askSingle(ctx, question, signal);

        if (!selected) {
          return {
            content: [{ type: "text", text: "User cancelled the ask request." }],
            details: { cancelled: true, answers },
          };
        }

        answers.push({ question: question.question, selected });
      }

      return {
        content: [{ type: "text", text: formatAnswers(answers) }],
        details: { answers },
      };
    },
  });
}
