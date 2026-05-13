# trading_system

这个子目录是最终要实现的订单簿可视化交易系统。

当前约束：

- 以 `trading_system_spec.md` 作为实现依据
- 目标是可以被 Codex CLI 无人干预推进到完成
- 前后端、测试和容器化都归入这个子项目
- 后端当前采用 Go 标准库 `net/http` + Gorilla WebSocket

## 运行方式

- 后端：`cd trading_system/backend && go test ./... && go run ./cmd/server`
- 前端：`cd trading_system/frontend && npm install && npm run dev`
- 容器：`cd trading_system && docker compose up --build`
