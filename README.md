# LLM Agent Evaluate

Comparing AI models' coding ability by giving them identical specs and measuring the output.

Each evaluation is one spec given to multiple (model × agent) combinations. The generated code, any agent-produced artifacts, and a human-written comparison report all live together under the same project folder.

---

## Repository Structure

```
projects/
└── {project-slug}/
    ├── spec.md                          # The spec given to all models (unchanged)
    ├── report.md                        # Comparison analysis
    └── implementations/
        └── {model}_{agent}/             # e.g. gpt-5.5_codex-cli
            └── [generated project code]
```

### Naming Convention

Implementation folders use `{model}_{agent-tool}`:

| Folder name | Model | Agent / CLI |
|---|---|---|
| `gpt-5.5_codex-cli` | GPT-5.5 | OpenAI Codex CLI |
| `deepseek-4pro_claude-code-cli` | DeepSeek-4 Pro | Anthropic Claude Code CLI |

Add new entries by following the same pattern.

---

## Projects

| Project | Spec | Models Compared | Report |
|---|---|---|---|
| [trading-system-lob](projects/trading-system-lob/) | Limit Order Book visualizer (Go + React) | GPT-5.5 vs DeepSeek-4 Pro | [report](projects/trading-system-lob/report.md) |

---

## How to Add a New Evaluation

1. Create `projects/{project-slug}/spec.md` with the shared spec.
2. For each model run, place the generated code in `projects/{project-slug}/implementations/{model}_{agent}/`.
3. Write the comparison analysis in `projects/{project-slug}/report.md`.
4. Add a row to the table above.
