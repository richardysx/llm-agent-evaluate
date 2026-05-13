# Trading System — LOB Visualizer

A local-runnable Limit Order Book simulator with a matching engine, REST + WebSocket API, and a real-time React frontend.

**Spec:** [spec.md](spec.md)  
**Report:** [report.md](report.md)

---

## Implementations

| Folder | Model | Agent | Tests | Notes |
|---|---|---|---|---|
| [gpt-5.5_codex-cli](implementations/gpt-5.5_codex-cli/) | GPT-5.5 | Codex CLI | 8 | Richer frontend (24h stats, useMemo, InfoTip) |
| [deepseek-4pro_claude-code-cli](implementations/deepseek-4pro_claude-code-cli/) | DeepSeek-4 Pro | Claude Code CLI | 19 | Better test coverage, production-grade WS hub |

See [report.md](report.md) for the full comparison, including an analysis of which differences are model-caused vs agent-caused.

---

## Running an Implementation

Both implementations are self-contained. From inside either implementation folder:

```bash
# Docker (recommended)
docker compose up --build

# Local dev
cd backend && go run ./cmd/server          # → http://localhost:8080
cd frontend && npm install && npm run dev  # → http://localhost:5173

# Tests
cd backend && go test ./... -v
```
