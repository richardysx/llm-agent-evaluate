# 技术规格说明书 (Spec): 交易系统订单簿可视化模拟器 (LOB-Visualizer)

## 0. 目标

构建一个可本地运行、可自动测试、可容器化部署的 Web 应用，用于演示限价订单簿（Limit Order Book, LOB）的撮合流程。

这个项目的目标不是“做一个概念展示”，而是做出一个能完整 build、能跑测试、能验证正确性、能在 Codex CLI 下无人干预推进到完成状态的 app。

---

## 1. 完成定义

当且仅当满足以下条件，项目视为完成：

1. 后端可独立启动。
2. 前端可独立启动。
3. 用户可通过前端提交限价单。
4. 后端撮合引擎严格按价格优先、时间优先执行。
5. 订单簿变化会通过 WebSocket 实时推送到前端。
6. 前端能展示订单簿、最近成交、下单表单。
7. `docker compose up` 可启动完整系统。
8. 自动化测试通过。
9. 仓库中存在清晰的 README，说明启动、测试和验证方法。
10. 仓库中存在一份机器可读的执行报告，记录本次实现过程的轮数、总耗时、token、成功率和最终验证状态。

如果其中任一条无法达成，项目不算完成。

---

## 2. 技术栈

### 2.1 前端

- React
- Vite
- Tailwind CSS
- Lucide React
- 原生 WebSocket 客户端

### 2.2 后端

- Go
- 标准库 `net/http`
- Gorilla WebSocket
- 内存撮合引擎

### 2.3 部署

- Docker
- Docker Compose
- AWS 只作为后续扩展预留，不作为 v1 必做内容

---

## 3. 范围

### 3.1 必做

- 限价单下单
- 撮合成交
- 部分成交
- 完全成交
- 撤单
- 订单簿快照
- 最近成交列表
- WebSocket 广播
- 前端可视化
- 容器化

### 3.2 明确不做

- 市价单
- 冰山单
- 条件单
- 持久化数据库
- 用户登录
- 权限系统
- AWS 真部署
- 多市场/多交易对

---

## 4. 运行约束

### 4.1 本地开发要求

- 本地开发优先
- 后端和前端必须可独立运行
- 默认不依赖外部服务
- 所有状态都先放在内存里

### 4.2 自动化要求

Codex CLI 在执行时必须遵守：

- 不停留在分析阶段，直到实现并验证完成
- 每次改动后都运行相关测试或构建命令
- 如果测试失败，必须修复后再继续
- 如果信息不足，优先在仓库中寻找答案，再改代码
- 只有在真正阻塞且无法从现有仓库推断时，才停止并提问
- 每次完成一轮关键动作后，必须写入执行统计，而不是只在最后总结

---

## 4.3 执行统计要求

项目执行过程中必须记录并在最终输出中保留以下指标：

- `total_turns`：本次实现共经历多少轮执行
- `total_wall_time_ms`：从开始到结束的总墙钟时间
- `total_input_tokens`
- `total_output_tokens`
- `total_tokens`
- `per_model_summary`：按模型分别统计上述指标
- `task_count`：完成了多少个任务或子任务
- `test_run_count`：共执行了多少次测试/构建命令
- `success_count` / `failure_count`
- `final_status`：success / partial / failed

这些统计必须在以下位置之一可见：

- `reports/<timestamp>/execution_summary.json`
- `reports/<timestamp>/summary.md`

如果采用其他文件名，必须在 README 中写清楚。

### 4.3.1 执行报告格式

`execution_summary.json` 至少包含以下顶层字段：

```json
{
  "project_name": "trading_system",
  "start_time": "ISO-8601",
  "end_time": "ISO-8601",
  "total_wall_time_ms": 0,
  "total_turns": 0,
  "total_input_tokens": 0,
  "total_output_tokens": 0,
  "total_tokens": 0,
  "task_count": 0,
  "test_run_count": 0,
  "success_count": 0,
  "failure_count": 0,
  "final_status": "success",
  "per_model_summary": [
    {
      "model_name": "string",
      "model_id": "string",
      "turns": 0,
      "input_tokens": 0,
      "output_tokens": 0,
      "total_tokens": 0,
      "wall_time_ms": 0,
      "success_count": 0,
      "failure_count": 0
    }
  ]
}
```

说明：

- `total_wall_time_ms` 是从执行开始到执行结束的真实墙钟时间。
- `total_turns` 是执行过程中实际发生的完整对话/执行回合数。
- `test_run_count` 包括所有运行过的测试、构建和验证命令。
- `final_status` 的取值只能是 `success`、`partial`、`failed`。
- `per_model_summary` 必须能单独比较不同模型的结果。

---

## 5. 后端设计

### 5.1 订单模型

订单至少包含：

- `id`
- `side`：buy / sell
- `price`
- `quantity`
- `remaining_quantity`
- `created_at`
- `status`

### 5.2 撮合引擎

撮合逻辑必须满足：

1. 买单先匹配最优卖单。
2. 卖单先匹配最优买单。
3. 同一价格下按进入系统顺序 FIFO。
4. 若无法完全撮合，剩余部分进入对应价格层。
5. 价格不交叉时，只入队，不成交。

### 5.3 数据结构

推荐实现：

- `OrderBook`
- `PriceLevel`
- `OrderQueue`
- `Trade`

实现可以是 map + 有序价格索引，也可以是链表/跳表，只要行为正确、测试通过即可。

### 5.4 REST API

#### POST `/api/orders`

提交订单。

请求示例：

```json
{
  "side": "buy",
  "price": 105.5,
  "quantity": 10
}
```

返回必须包含：

- 订单 ID
- 订单状态
- 是否成交
- 成交明细
- 剩余数量

#### DELETE `/api/orders/:id`

撤销订单。

#### GET `/api/orderbook`

返回当前订单簿快照。

#### GET `/api/trades`

返回最近成交记录。

### 5.5 WebSocket

连接后推送订单簿变化。

事件至少包括：

- `orderbook_snapshot`
- `order_created`
- `order_matched`
- `order_partially_filled`
- `order_filled`
- `order_cancelled`
- `trade_created`

每条事件至少要包含：

- `type`
- `timestamp`
- `payload`

推送策略：

- 默认实时推送
- 如果实现节流，必须在文档中写明并保持一致

---

## 6. 前端设计

### 6.1 页面布局

页面必须包含：

- 订单簿视图
- 最近成交
- 下单面板
- 连接状态提示

### 6.2 交互要求

- 用户可选择 Buy / Sell
- 用户可输入价格和数量
- 提交后立即更新界面
- WebSocket 断开时显示错误状态
- 连接恢复后刷新快照

### 6.3 视觉要求

- 暗黑模式
- 清晰区分 Bid / Ask
- 接近交易终端风格，但不要抄具体品牌

---

## 7. 验收标准

### 7.1 功能验收

必须通过以下手工和自动化检查：

1. 启动后，前端页面可加载。
2. 提交买单后，订单簿更新。
3. 提交卖单后，能撮合成交。
4. 部分成交时，剩余数量正确入队。
5. 撤单后，订单从订单簿移除。
6. 前端能看到最新成交记录。
7. WebSocket 断开后能提示状态。
8. 重连后可恢复最新快照。

### 7.2 测试验收

必须提供并通过：

- 后端单元测试
- 后端 API 测试
- 撮合引擎测试
- 前端构建

建议命令：

```bash
go test ./...
npm run build
docker compose up --build
```

如果仓库结构不同，可以调整命令，但必须保留“可复现验证”。

### 7.3 过程验收

最终还必须满足：

1. 可以回看本次执行一共经历了多少轮。
2. 可以回看总耗时。
3. 可以回看总 token。
4. 可以按模型比较结果。
5. 可以看到最终成功或失败的明确结论。

---

## 8. 交付物

项目完成时必须至少产出：

- 可运行的后端
- 可运行的前端
- 可执行的 Docker Compose 配置
- 单元测试和集成测试
- README
- 执行汇总报告
- 若干关键路径说明文档

---

## 9. 推荐目录结构

```text
repo/
  backend/
    cmd/server/main.go
    internal/orderbook/
    internal/api/
    internal/ws/
    go.mod
  frontend/
    src/
    vite.config.ts
    package.json
  docker-compose.yml
  README.md
```

如果最终仓库结构不同，只要层次清晰、职责明确、能构建即可。

---

## 10. 实现顺序

Codex CLI 应按以下顺序推进：

1. 搭后端基础工程。
2. 实现撮合引擎并补测试。
3. 接 REST API。
4. 接 WebSocket 广播。
5. 搭前端并接入实时数据。
6. 增加容器化。
7. 补 README 和启动命令。
8. 跑完整构建与测试，修到通过为止。

---

## 11. 给 AI 助手的执行指令

请把这个项目当成一个必须完成的工程任务，而不是一次性回答任务。

执行规则：

1. 先识别当前仓库结构和已有文件。
2. 不要重写已经正确的内容。
3. 每完成一个关键模块，就运行对应测试或构建。
4. 如果失败，先修复失败，再继续下一步。
5. 如果代码需要取舍，优先正确性，其次可维护性，再考虑外观。
6. 只有在无法从仓库和 spec 推断下一步时，才提问。
7. 最终必须给出一套可运行、可验证、可复现的成品。

---

## 12. 需要补充的输入

为了让 Codex CLI 真正无人干预地推进，除了这个 spec，还需要：

1. 一个明确的仓库根目录。
2. 允许修改的文件范围。
3. 可用的运行环境说明。
4. 需要使用的模型或模型列表。
5. 网络是否允许。
6. 是否允许安装依赖。
7. 是否允许运行 Docker。
8. 是否允许做破坏性修改。
9. 如果已有参考实现或设计稿，也应一并提供。

---
