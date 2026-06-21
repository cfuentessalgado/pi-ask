# pi-ask

Structured question tool extension for the Pi coding agent.

This Pi package adds a `question` tool that lets the model ask the human one or more questions with pre-filled answer choices, then resumes with the selected answers.

## Install

```sh
pi install git:github.com/cfuentessalgado/pi-ask
```

For local development:

```sh
pi -e ./extensions/ask
```

## Tool behavior

The model can call `question` with:

- `questions[].question` — the question text
- `questions[].options[]` — pre-filled choices with `label` and optional `description`
- `questions[].multiple` — allow multiple choices
- `questions[].custom` — allow a custom typed answer, defaults to true

Single-choice questions use Pi's built-in select dialog. Multi-choice questions use a checkbox-style custom UI when available: ↑/↓ move, Space selects, Enter confirms, Esc cancels. In non-TUI contexts it falls back to a repeated select flow: toggle options, then choose `Done`.

## Notes

- This is currently question-only. It does not implement permission asks, HTTP APIs, or event streams from the original opencode-style spec.
- Use `question` for meaningful product/design/implementation decisions, not for trivial confirmations or questions answerable from repository context.
- Prefer `question` over plain assistant text when the user explicitly asks to be interviewed, grilled, or walked through decisions one at a time.
