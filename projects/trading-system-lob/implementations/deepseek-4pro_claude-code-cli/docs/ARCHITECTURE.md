# 交易系统 LOB Visualizer — 项目文档

## 1. 项目概述

一个可本地运行的限价订单簿（Limit Order Book, LOB）可视化模拟器，用于演示撮合引擎的完整流程。支持限价单提交、撮合成交、撤单、实时 WebSocket 推送和 K 线图表。

---

## 2. 技术栈

### 2.1 后端

| 项目 | 选型 | 版本 |
|------|------|------|
| 语言 | Go | 1.25 |
| HTTP | `net/http` (标准库) | — |
| WebSocket | `gorilla/websocket` | v1.5.3 |
| 并发安全 | `sync.Mutex` | — |
| 序列化 | `encoding/json` (标准库) | — |

**零框架依赖**：除 WebSocket 升级器外，完全使用 Go 标准库。无 ORM、无路由器框架、无第三方 JSON 库。

### 2.2 前端

| 项目 | 选型 | 版本 |
|------|------|------|
| 框架 | React | 18.3 |
| 构建工具 | Vite | 6.0 |
| 类型系统 | TypeScript | 5.7 |
| 样式 | Tailwind CSS | 3.4 |
| 图标 | Lucide React | 0.468 |
| WebSocket | 浏览器原生 `WebSocket` | — |
| HTTP | 浏览器原生 `fetch` | — |

**零额外运行时依赖**：仅 React + ReactDOM + Lucide 图标库。无状态管理库、无路由库、无 HTTP 库、无图表库（K 线为纯 SVG 自绘）。

### 2.3 部署

| 项目 | 选型 |
|------|------|
| 容器化 | Docker + Docker Compose |
| 后端镜像 | 多阶段构建：`golang:1.22` → `distroless/static:nonroot` |
| 前端镜像 | 多阶段构建：`node:20` → `nginx:1.27-alpine` |

---

## 3. 数据存储

**纯内存存储，无持久化数据库。**

- 所有订单、成交记录存储在 Go 进程内存中（`map` + 有序切片）
- 服务重启后所有数据清空
- 无 Redis、无 MySQL、无文件持久化
- 设计中明确不做持久化（Spec Section 3.2）

---

## 4. 项目结构

```
trading-system-deepseek/
├── backend/
│   ├── cmd/server/main.go           # 入口：组装 Book、Hub、Server 并监听端口
│   ├── internal/
│   │   ├── orderbook/orderbook.go   # 核心撮合引擎 + 所有类型定义
│   │   ├── api/server.go            # HTTP REST API 处理器
│   │   └── ws/hub.go                # WebSocket 广播中心
│   ├── go.mod
│   ├── go.sum
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── main.tsx                 # React 挂载入口
│   │   ├── App.tsx                  # 所有 UI 组件（K 线图、订单簿、成交列表、下单面板）
│   │   ├── index.css                # Tailwind 指令 + 全局字体
│   │   └── vite-env.d.ts            # Vite 类型声明
│   ├── index.html
│   ├── vite.config.ts
│   ├── tailwind.config.js
│   ├── tsconfig.json
│   ├── package.json
│   ├── nginx.conf                   # 生产环境 Nginx SPA 配置
│   └── Dockerfile
├── docker-compose.yml
└── README.md
```

---

## 5. 数据模型

### 5.1 订单 (Order)

```typescript
{
  id: string;                // 唯一标识，格式: "ord-<timestamp>-<seq>"
  side: "buy" | "sell";      // 买卖方向
  price: number;             // 限价价格
  quantity: number;          // 原始数量
  remaining_quantity: number;// 剩余未成交数量
  created_at: string;        // ISO 8601 创建时间
  status: "open" | "partial" | "filled" | "cancelled";  // 生命周期状态
}
```

### 5.2 成交 (Trade)

```typescript
{
  id: string;                // 唯一标识，格式: "trd-<seq>"
  buy_order_id: string;      // 买方订单 ID
  sell_order_id: string;     // 卖方订单 ID
  price: number;             // 成交价格（以 resting order 价格为准）
  quantity: number;          // 成交数量
  created_at: string;        // ISO 8601 成交时间
}
```

### 5.3 价格层级 (Level)

```typescript
{
  price: number;             // 该层级的统一价格
  orders: Order[];           // 该价格下的所有订单（FIFO 顺序）
}
```

### 5.4 快照 (Snapshot)

```typescript
{
  asks: Level[];             // 卖单侧（价格从低到高）
  bids: Level[];             // 买单侧（价格从高到低）
  trades: Trade[];           // 所有历史成交
}
```

### 5.5 K 线 (Candle)

```typescript
{
  time: number;              // 该周期起始时间戳 (ms)
  open: number;              // 开盘价（周期内第一笔成交价）
  high: number;              // 最高价
  low: number;               // 最低价
  close: number;             // 收盘价（周期内最后一笔成交价）
  volume: number;            // 周期内总成交量
}
```

---

## 6. REST API

### 6.1 健康检查

```
GET /health
```

**响应** `200`：
```json
{ "ok": true }
```

---

### 6.2 提交订单

```
POST /api/orders
```

**请求体**：
```json
{
  "side": "buy",
  "price": 105.50,
  "quantity": 10
}
```

**验证规则**：
- `side` 必须为 `"buy"` 或 `"sell"`（否则 400）
- `price` 必须 > 0（否则 400）
- `quantity` 必须 > 0（否则 400）

**响应** `200`：
```json
{
  "order": { /* Order 对象 */ },
  "trades": [ /* Trade[] — 本次撮合产生的成交 */ ],
  "snapshot": { /* Snapshot — 更新后的订单簿 */ }
}
```

**错误响应**：
- `400` — 参数验证失败
- `405` — 方法不允许（非 POST）

---

### 6.3 撤销订单

```
DELETE /api/orders/:id
```

**响应** `200`：
```json
{
  "order": { /* 被撤销的 Order 对象 */ },
  "snapshot": { /* 更新后的 Snapshot */ }
}
```

**错误响应**：
- `400` — 缺少订单 ID
- `404` — 订单不存在或已终结（已成交/已撤销）
- `405` — 方法不允许（非 DELETE）

---

### 6.4 获取订单簿快照

```
GET /api/orderbook
```

**响应** `200`：
```json
{
  "asks": [ /* Level[] — 卖单侧，价格升序 */ ],
  "bids": [ /* Level[] — 买单侧，价格降序 */ ],
  "trades": [ /* Trade[] — 全部历史成交 */ ]
}
```

---

### 6.5 获取成交记录

```
GET /api/trades
```

**响应** `200`：
```json
{
  "trades": [ /* Trade[] */ ]
}
```

---

### 6.6 CORS 策略

所有端点返回以下 CORS 头：
```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS
Access-Control-Allow-Headers: Content-Type
```

`OPTIONS` 预检请求返回 `204 No Content`。

---

## 7. WebSocket

### 7.1 连接

```
ws://localhost:8080/ws
```

客户端连接后，服务端立即推送当前订单簿快照。

### 7.2 事件类型

| 事件类型 | 触发时机 | Payload |
|----------|----------|---------|
| `orderbook_snapshot` | 连接后首次推送 + 每次状态变更后推送 | `Snapshot` 完整快照 |
| `order_created` | 新订单提交并进入订单簿 | `Order` 对象 |
| `order_matched` | 两笔订单发生匹配 | `{incoming_order_id, resting_order_id, price, quantity}` |
| `order_partially_filled` | 挂单被部分成交 | `Order` 对象（含剩余数量） |
| `order_filled` | 订单被完全成交 | `Order` 对象 |
| `order_cancelled` | 订单被撤销 | `Order` 对象 |
| `trade_created` | 撮合产生一笔成交 | `Trade` 对象 |

### 7.3 事件格式

```json
{
  "type": "trade_created",
  "timestamp": "2026-05-12T10:30:00.123456789Z",
  "payload": { /* 具体数据 */ }
}
```

### 7.4 Hub 架构

- **广播模式**：fan-out — 一条消息推送到所有已连接客户端
- **缓冲通道**：broadcast channel 容量 256，客户端 send channel 容量 256
- **慢客户端处理**：若客户端 send buffer 满，直接断开连接
- **自动清理**：客户端断连后自动从 Hub 移除

---

## 8. 撮合引擎

### 8.1 撮合规则

1. **价格优先**：买单优先匹配最低卖价，卖单优先匹配最高买价
2. **时间优先 (FIFO)**：同价格下，先进入系统的订单先成交
3. **价格交叉条件**：买价 ≥ 最低卖价时触发撮合；卖价 ≤ 最高买价时触发撮合
4. **部分成交**：若对方数量不足，剩余数量进入订单簿对应价格层
5. **不交叉不入队**：价格不交叉的订单直接进入订单簿等待

### 8.2 数据结构

| 结构 | 说明 |
|------|------|
| `orders map[string]*Order` | 所有订单索引（O(1) 查询） |
| `bidLevels map[float64][]*Order` | 买单价位 → 订单列表 |
| `askLevels map[float64][]*Order` | 卖单价位 → 订单列表 |
| `bidPrices []float64` | 买单价位有序切片（降序） |
| `askPrices []float64` | 卖单价位有序切片（升序） |
| `trades []Trade` | 历史成交记录 |

### 8.3 并发安全

单个 `sync.Mutex` 保护所有状态。锁覆盖订单提交、撮合、成交记录、事件生成的完整流程。

### 8.4 ID 生成

- 订单 ID：`ord-{timestamp}-{seq}`，单调递增
- 成交 ID：`trd-{seq}`，单调递增
- 时间戳使用 `time.Now().UTC().Format(time.RFC3339Nano)`

---

## 9. 前端架构

### 9.1 组件树

```
App (主组件 — 状态持有者)
├── Ticker Bar          # 最新价、24h涨跌、最高/最低/成交量、连接状态
├── CandlestickChart    # 纯 SVG K 线图（OHLC + 成交量柱）
│   └── 时间周期选择器   # 1m / 5m / 15m / 1H / 4H / 1D
├── Order Book Panel    # 卖单（红色）/ 买单（绿色），含深度条
│   └── DepthRow × N    # 每行可 hover 查看订单详情并撤单
├── Trade Tape          # 最近 30 笔成交，红绿色标识涨跌
└── Order Ticket        # 底部下单栏（Buy/Sell 切换 + 价格 + 数量）
```

### 9.2 状态管理

- 全部状态通过 React `useState` + props 传递
- WebSocket 连接通过 `useRef` 持久化
- 断线自动重连（1.2s 间隔）
- 页面加载时同时通过 REST API 获取初始快照（WS 未就绪时兜底）

### 9.3 K 线计算

- 在前端基于 `trades[]` 数据实时聚合
- 按选定的时间间隔将成交记录分组
- 计算每组的 O（首笔价）、H（最高价）、L（最低价）、C（末笔价）、V（总量）
- 无成交的周期以前一根收盘价填充（平盘 K 线）

### 9.4 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `VITE_API_BASE` | `http://localhost:8080` | 后端 REST API 地址 |
| `VITE_WS_URL` | `ws://localhost:8080/ws` | 后端 WebSocket 地址 |

---

## 10. 运行方式

### 10.1 本地开发

```bash
# 终端 1 — 后端
cd backend
go run ./cmd/server
# → http://localhost:8080

# 终端 2 — 前端
cd frontend
npm install
npm run dev
# → http://localhost:5173
```

### 10.2 Docker 部署

```bash
docker compose up --build
# 后端 → http://localhost:8080
# 前端 → http://localhost:5173
```

### 10.3 运行测试

```bash
# 后端（19 项测试，覆盖撮合引擎、API、WebSocket）
cd backend
go test ./... -v -count=1
go vet ./...

# 前端
cd frontend
npm run build     # tsc 类型检查 + Vite 生产构建
```

---

## 11. 功能边界

### 已实现
- 限价单提交、撮合成交
- 部分成交、完全成交
- 撤单
- 订单簿快照（REST + WebSocket 实时推送）
- 最近成交列表
- K 线图表（1m / 5m / 15m / 1H / 4H / 1D）
- WebSocket 断线重连 + 状态提示
- 指标说明 Tooltip
- Docker 容器化

### 明确不做
- 市价单、冰山单、条件单
- 持久化数据库
- 用户登录 / 权限系统
- 多市场 / 多交易对
- 云端部署（AWS 仅为后续扩展预留）
