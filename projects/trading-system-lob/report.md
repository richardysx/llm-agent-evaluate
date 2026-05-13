# AI Model Coding Comparison Report
## Trading System — LOB Visualizer

**Date:** 2026-05-12  
**Spec:** `trading_system/trading_system_spec.md`  
**Model A:** GPT-5.5 via **Codex CLI** (output: `/Users/xxx/Code/al-model-eva/trading_system`)  
**Model B:** DeepSeek-4 pro via **GPT-5.5 Code CLI** (output: `/Users/xxx/Code/trading-system-deepseek`)


---

## 1. Executive Summary

Both models successfully implemented the full trading system spec: a Go matching engine, REST + WebSocket API, React + TypeScript frontend, and Docker Compose deployment. The core functionality — price-time priority matching, partial fills, cancellation, event broadcasting, K-line chart — is correct in both. The differences lie in engineering rigor, test breadth, hub architecture, and documentation discipline.

| Dimension | GPT-5.5 | DeepSeek |
|---|---|---|
| Architecture correctness | ✅ | ✅ |
| Matching engine correctness | ✅ | ✅ |
| Backend test count | ~8 functions | ~19 functions |
| WebSocket Hub tests | ❌ None | ✅ 3 tests |
| API validation tests | Basic | Thorough (table-driven) |
| WebSocket Hub pattern | Simple (raw conn map) | Production-grade (Client struct + send channel) |
| Error propagation from Book | Returns `error` | Returns `nil` (validated at API layer) |
| Documentation | Minimal | Comprehensive `ARCHITECTURE.md` |
| Frontend candle intervals | 6 (1m–1D) | 3 (5s–1m) |
| Frontend 24h statistics | ✅ | ❌ |
| Frontend performance | `useMemo` on candles | No memoization |
| ID generation | `ord-<timestamp>-<seq>` | `ord-<seq>` |

---

## 2. Common Ground

Both implementations share the following — indicating both models correctly read and interpreted the spec:

### 2.1 Overall Architecture
- **Three-tier:** Go backend + React/TypeScript frontend + Docker Compose
- **No database:** pure in-memory order book (`map[float64][]*Order` + sorted `[]float64`)
- **Same API surface:** `/health`, `/api/orderbook`, `/api/trades`, `POST /api/orders`, `DELETE /api/orders/{id}`, `/ws`
- **Same WebSocket events:** `orderbook_snapshot`, `order_created`, `order_matched`, `order_partially_filled`, `order_filled`, `order_cancelled`, `trade_created`
- **CORS:** allow-all origin with OPTIONS preflight returning 204

### 2.2 Data Model
Both define identical structs with the same JSON field names:

```
Order  { id, side, price, quantity, remaining_quantity, created_at, status }
Trade  { id, buy_order_id, sell_order_id, price, quantity, created_at }
Level  { price, orders[] }
Snapshot { asks[], bids[], trades[] }
Event  { type, timestamp, payload }
```

### 2.3 Matching Engine
Both implement price-time priority (FIFO) correctly:
- Buy orders match lowest ask first, sell orders match highest bid first
- Partial fills update `remaining_quantity`; order status transitions `open → partial → filled`
- Cancelled orders removed from price levels; empty levels cleaned up
- Snapshot returns asks ascending, bids descending

### 2.4 Frontend Stack
Both use: React 18, TypeScript, Vite, Tailwind CSS, Lucide React icons, native `WebSocket`, auto-reconnect (1.2s), `buildCandles()` for OHLCV aggregation, market seeding button.

---

## 3. Backend Differences

### 3.1 `AddLimitOrder` Signature

**GPT-5.5** returns four values including an explicit `error`:
```go
func (b *Book) AddLimitOrder(side Side, price, quantity float64) (*Order, []Trade, []Event, error)
```
Validation errors (`price <= 0`, invalid side) are surfaced as typed errors. The API server propagates them as 400 responses.

**DeepSeek** returns three values and uses early-return `nil` on invalid input:
```go
func (b *Book) AddLimitOrder(side Side, price, quantity float64) (*Order, []Trade, []Event)
```
Validation is duplicated at the API handler layer with explicit field-by-field checks and descriptive error messages.

**Assessment:** GPT-5.5's approach is more idiomatic Go (errors as values). DeepSeek's approach yields richer HTTP error messages (e.g., `"side must be 'buy' or 'sell'"` vs generic `"invalid side"`).

---

### 3.2 `CancelOrder` Signature

**GPT-5.5:**
```go
func (b *Book) CancelOrder(id string) (*Order, error)
```
Returns error if not found. Cancel events are generated in the API handler, not the Book.

**DeepSeek:**
```go
func (b *Book) CancelOrder(orderID string) (*Order, []Event)
```
Events generated inside the Book method, consistent with `AddLimitOrder`. API handler receives events and broadcasts them.

**Assessment:** DeepSeek is more internally consistent — event generation always happens in the Book. GPT-5.5 has a minor inconsistency: `AddLimitOrder` generates cancel-adjacent events inside the Book but `CancelOrder` does not.

---

### 3.3 Price Level Sorted Insertion

**GPT-5.5** uses `sort.Slice` after every insert:
```go
func (b *Book) insertBidPrice(price float64) {
    ...
    sort.Slice(b.bidPrices, func(i, j int) bool { return b.bidPrices[i] > b.bidPrices[j] })
}
```

**DeepSeek** uses a custom `insertSorted` with a linear scan to find the insertion point:
```go
func insertSorted(prices []float64, price float64, ascending bool) []float64 {
    idx := len(prices)
    for i, p := range prices {
        if ascending && price < p { idx = i; break }
        ...
    }
    ...
}
```

**Assessment:** Both are O(n) for small books. DeepSeek's approach avoids a full sort on each insert (only one pass) and shares one function for both sides via an `ascending` parameter, which is cleaner.

---

### 3.4 WebSocket Hub Architecture

This is the most significant architectural difference.

**GPT-5.5** stores raw `*websocket.Conn` pointers directly in the hub map:
```go
type Hub struct {
    clients    map[*websocket.Conn]bool
    broadcast  chan []byte
    register   chan *websocket.Conn
    ...
}
```
Broadcasting takes a write lock and calls `conn.WriteMessage` directly inside the select loop. There is no per-client send buffer. Slow clients block the broadcast goroutine.

**DeepSeek** wraps each connection in a `Client` struct with a dedicated `send` channel:
```go
type Client struct {
    hub  *Hub
    conn *websocket.Conn
    send chan []byte   // buffered, 256
}
```
Each client has its own `writePump` goroutine draining its `send` channel. Broadcasting is non-blocking: if a client's buffer is full, it is immediately disconnected. Uses `sync.RWMutex` — read lock for broadcast, write lock for register/unregister.

**Assessment:** DeepSeek's pattern matches the official Gorilla WebSocket chat example and is production-grade. Slow clients cannot stall message delivery to other clients. GPT-5.5's simpler approach works for demos but has a subtle head-of-line blocking risk under load.

---

### 3.5 Initial WebSocket Snapshot

**GPT-5.5** pushes the current orderbook snapshot immediately on WebSocket connect:
```go
s.mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
    conn, err := s.hub.ServeWS(w, r)
    ...
    _ = conn.WriteJSON(orderbook.Event{Type: "orderbook_snapshot", ...})
    ...
})
```

**DeepSeek** does not push an initial snapshot on connect. Clients must fetch initial state via `GET /api/orderbook` (which the frontend does on load).

**Assessment:** GPT-5.5's approach is more robust — the initial state is guaranteed to arrive on the same connection, eliminating a race condition where the WS connects and an order arrives before the REST response returns.

---

### 3.6 Order ID Format

| | GPT-5.5 | DeepSeek |
|---|---|---|
| Order | `ord-20250512084530.123456-42` | `ord-42` |
| Trade | `trd-20250512084530.123456-42` | `trd-42` |

GPT-5.5's timestamp-based IDs survive server restart without collision (if state were persisted). DeepSeek's sequential IDs are simpler and more readable. For a stateless in-memory system, both are functionally equivalent.

---

### 3.7 `CreatedAt` Type

**GPT-5.5:** `time.Time` — typed, serializes to RFC3339 via Go's `encoding/json`.  
**DeepSeek:** `string` — pre-formatted to `time.RFC3339Nano` on creation.

**Assessment:** GPT-5.5's `time.Time` is more correct (allows re-formatting, timezone handling). DeepSeek's string avoids the extra formatting call but loses type safety.

---

### 3.8 Delete Response Shape

**GPT-5.5:** `DELETE /api/orders/{id}` returns `{"order": {...}}` — no snapshot.  
**DeepSeek:** Returns `{"order": {...}, "snapshot": {...}}` — includes updated snapshot.

**Assessment:** DeepSeek's response is more useful for clients that don't rely on WebSocket.

---

### 3.9 Event Constants

**GPT-5.5:** Uses inline string literals (`"order_created"`, etc.).  
**DeepSeek:** Defines named constants:
```go
const (
    EventOrderSnapshot        = "orderbook_snapshot"
    EventOrderCreated         = "order_created"
    ...
)
```

**Assessment:** DeepSeek's constants make refactoring safer and prevent typos.

---

## 4. Testing Differences

### 4.1 Orderbook Unit Tests

| Test | GPT-5.5 | DeepSeek |
|---|---|---|
| Price-time priority | ✅ | ✅ |
| FIFO at same price | ✅ | ✅ |
| Cancel order | ✅ | ✅ |
| Empty snapshot non-nil | ✅ | ✅ |
| Event lifecycle | ✅ | ✅ |
| Cancel nonexistent order | ❌ | ✅ |
| Partial fill | ❌ | ✅ |
| No-cross no-trade | ❌ | ✅ |

DeepSeek's orderbook tests are more comprehensive, covering edge cases that GPT-5.5's do not.

---

### 4.2 API Tests

| Test | GPT-5.5 | DeepSeek |
|---|---|---|
| Health endpoint | ❌ | ✅ |
| Order lifecycle (POST + GET) | ✅ | ✅ |
| Cancel order (POST + DELETE + GET) | ✅ | ✅ |
| Cancel nonexistent → 404 | ❌ | ✅ |
| Input validation (table-driven) | ❌ | ✅ (6 sub-cases) |
| Method not allowed → 405 | ❌ | ✅ |
| OPTIONS preflight → 204 | ✅ | ✅ |
| Trades endpoint | ❌ | ✅ |

DeepSeek's API tests are significantly broader. Notably, the table-driven validation test covers 6 invalid input cases in a structured way.

---

### 4.3 WebSocket Hub Tests

**GPT-5.5:** No hub tests.

**DeepSeek** has three dedicated hub integration tests:
- `TestHubBroadcast` — single client receives broadcast
- `TestHubMultipleClients` — two clients both receive broadcast
- `TestHubClientDisconnect` — hub does not panic after client disconnects

These are meaningful integration tests using `httptest.NewServer` and real WebSocket connections.

---

### 4.4 Test Count Summary

| Layer | GPT-5.5 | DeepSeek |
|---|---|---|
| Orderbook | 5 tests | 7 tests |
| API | 3 tests | 7 tests (+ 6 sub-tests) |
| WebSocket Hub | 0 tests | 3 tests |
| **Total** | **~8** | **~19** |

---

## 5. Frontend Differences

### 5.1 Candle Intervals

**GPT-5.5:** 6 intervals — `1m, 5m, 15m, 1H, 4H, 1D`  
**DeepSeek:** 3 intervals — `5s, 15s, 1m`

GPT-5.5's intervals are exchange-standard. DeepSeek's are demo-friendly (easier to generate data within a short session).

---

### 5.2 Candle Gap Filling

**GPT-5.5's `buildCandles`** fills empty time buckets with flat candles (open = close = previous close, volume = 0), producing a continuous chart even with no trades in a period.

**DeepSeek's `buildCandles`** uses a `Map<number, Candle>` and skips empty periods. Simpler and more performant; gaps appear naturally in the chart.

---

### 5.3 24-Hour Statistics

**GPT-5.5** computes 24h high, low, volume, and price change % by filtering trades by timestamp:
```typescript
const trades24h = snapshot.trades.filter(t => new Date(t.created_at).getTime() > Date.now() - 86400000);
const high24h = trades24h.length > 0 ? Math.max(...trades24h.map(t => t.price)) : 0;
```

**DeepSeek** shows only the current session's aggregate volume without 24h filtering.

---

### 5.4 Performance

**GPT-5.5** uses `useMemo` to avoid recomputing candles on every render:
```typescript
const candles = useMemo(() => buildCandles(snapshot.trades, intervalMs), [snapshot.trades, intervalMs]);
```

**DeepSeek** computes candles inline on every render with no memoization.

---

### 5.5 InfoTip Tooltips

**GPT-5.5** implements a reusable `InfoTip` component with hover-to-reveal tooltips explaining financial terms (spread, mid-price, volume). Useful for non-expert users.

**DeepSeek** uses native `title` attributes for some labels; no dedicated tooltip component.

---

### 5.6 WebSocket Lifecycle

**GPT-5.5** uses `useCallback` for the `connect` function to avoid stale closure issues, and checks `ws.readyState` before reconnecting:
```typescript
const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return;
    ...
}, []);
```

**DeepSeek** uses an `active` flag inside `useEffect` to guard against state updates after unmount:
```typescript
let active = true;
...
ws.onopen = () => { if (!active) return; setStatus('connected'); };
```

Both patterns are correct. DeepSeek's `active` flag is more explicit about cleanup; GPT-5.5's `useCallback` + `readyState` check prevents duplicate connections.

---

### 5.7 Ticker Bar

| Metric | GPT-5.5 | DeepSeek |
|---|---|---|
| Trading pair | BTC/USD | LOB/USD |
| Last price | ✅ | ✅ |
| 24h change (abs + %) | ✅ | ❌ |
| 24h high / low | ✅ | ❌ |
| 24h volume | ✅ | ✅ (all-time) |
| Best bid / ask | ✅ | ✅ |
| Spread | ✅ | ✅ |
| Mid price | ✅ | ❌ |
| WS connection status | ✅ | ✅ |

---

## 6. Documentation

**GPT-5.5:** No standalone architecture document. The evaluation framework has a `PROJECT_DOCUMENTATION.md` covering the meta-evaluation system. The trading system itself has no architectural documentation.

**DeepSeek:** Includes `docs/ARCHITECTURE.md` (in Chinese) — a thorough document covering:
- Tech stack (both frontend and backend) with version table
- Data models with TypeScript-annotated schemas
- Full REST API reference with request/response examples
- WebSocket event table
- Hub architecture notes (buffering, slow client handling)
- Matching engine rules with explicit invariants
- Frontend component tree
- Environment variable reference
- How to run (local dev + Docker)
- Feature boundary (what is and isn't implemented)

This document would allow a new developer to understand and extend the system without reading the code.

---

## 7. Configuration & Deployment

Both use Docker Compose with the same port mapping (backend: 8080, frontend: 5173). The key structural difference:

**GPT-5.5's** `docker-compose.yml` sets `context: ..` (parent directory) because the trading system is nested inside the evaluation framework monorepo:
```yaml
build:
  context: ..
  dockerfile: trading_system/backend/Dockerfile
```

**DeepSeek's** is a standalone project with self-contained build context:
```yaml
build:
  context: ./backend
```

DeepSeek's is simpler and more portable.

---

## 8. Code Style & Idiomatic Go

| Aspect | GPT-5.5 | DeepSeek |
|---|---|---|
| Comments on exported types | Sparse | Structured Go doc comments |
| Imports | `sort`, `strconv`, `time`, `errors` | `fmt`, `math`, `sync`, `time` |
| `any` type alias | ✅ (Go 1.18+) | ❌ (`interface{}`) |
| Event constants | Inline strings | Named constants |
| `min` function | Custom local function | `math.Min` |
| Server method | `ServeHTTP` + `Run(addr)` helper | `ServeHTTP` only |
| Level.Orders element type | `*Order` (pointer) | `Order` (value copy) |

GPT-5.5 uses modern Go idioms (`any`, custom `min`). DeepSeek writes more explicit, traditional Go with better doc coverage.

---

## 9. Bug / Edge Case Analysis

### GPT-5.5
- `removeOrderLocked` uses `removeFromLevel` which allocates a new slice on every call — minor memory pressure. Also calls `rebuildPricesLocked` (re-sorts all prices) on cancel, O(n log n) vs O(n) for a targeted remove.
- `CancelOrder` deletes the order from `b.orders` but the same order pointer is still in `b.bidLevels`/`b.askLevels` momentarily (fine since mutex is held throughout).
- No test for cancelling a nonexistent order ID.

### DeepSeek
- `matchBuy` updates `b.askLevels[bestAsk]` only after the inner loop, but the local `restingOrders` variable is used instead — a potential stale reference if the inner loop runs without emptying the level. *(Minor: the level is reassigned at `b.askLevels[bestAsk] = restingOrders` at end of outer loop iteration.)*
- `removeFromPriceLevel` searches for the order by ID with a linear scan — correct but O(n) at that price level.
- Hub broadcast loop takes `h.mu.RLock()` but calls `delete(h.clients, client)` inside — this is a data race (delete modifies the map under a read lock). This is a concurrency bug: concurrent deletes in a broadcast loop with `RLock` are unsafe.

---

## 10. Agent vs. Model Attribution

A key question for this comparison: which differences were caused by the **coding agent** (GPT-5.5 Code CLI vs Codex CLI) rather than the **underlying AI model** (DeepSeek vs GPT-5.5)?

Two pieces of context matter here:
1. The spec (`trading_system_spec.md`) is written in Chinese and explicitly states the project should "run to completion under Codex CLI without human intervention" — it was designed for Codex CLI. DeepSeek ran under GPT-5.5 Code CLI instead, giving GPT-5.5 a home-field advantage.
2. Codex CLI and GPT-5.5 Code CLI have very different agent loop behaviors: GPT-5.5 Code runs shell commands iteratively in the user's environment; Codex CLI runs in an isolated sandbox per task.

---

### 10.1 Differences Caused by the Agent, Not the Model

**`package-lock.json` inside `backend/`**
DeepSeek's project has `/backend/package-lock.json` — a Node artifact in a Go directory. GPT-5.5 Code CLI must have run `npm install` in the wrong directory during setup. This is a pure agent execution mistake; no model would generate this intentionally.

**`frontend/dist/` committed to the repo**
DeepSeek's project has a committed `frontend/dist/` build output. GPT-5.5 Code CLI ran `npm run build` to verify the frontend compiled, then committed everything including the artifact. GPT-5.5/Codex left no such artifact. This reflects the agent's verification workflow, not a model decision.

**Docker Compose build context**
GPT-5.5's `docker-compose.yml` uses `context: ..` (parent directory), because Codex CLI was invoked from inside the evaluation framework's directory tree where the trading system is a subdirectory. DeepSeek's is `context: ./backend` — a standalone project. This structural difference is entirely caused by where each CLI was invoked, not by model preference.

**ARCHITECTURE.md existence (partially)**
The spec only requires a README. DeepSeek produced a far more detailed `docs/ARCHITECTURE.md`. GPT-5.5 Code CLI has a strong built-in tendency to produce documentation as part of its agent loop (it runs `/init` and writes GPT-5.5.md-style docs). The *existence* of the document beyond the README is largely agent behavior. However, the *content* being in Chinese (matching the spec's language) is model behavior — DeepSeek defaulted to Chinese because the input spec was Chinese.

**Broader test coverage (partially)**
GPT-5.5 Code CLI runs `go test ./...` iteratively during development and adds tests when it discovers edge cases or failures. The 19 vs 8 test count gap is partly explained by the agent loop: GPT-5.5 Code has more opportunities to notice missing coverage and fill it. Codex CLI in its sandbox may have run tests once to verify pass/fail without iterating. However, the *quality* of test design (table-driven structure, hub integration tests using real HTTP servers) reflects model knowledge, not just agent iteration count.

---

### 10.2 Differences Caused by the Model, Not the Agent

**WebSocket Hub architecture (Client struct + send channel)**
This is a design choice made before writing a single line of code. DeepSeek chose the buffered-channel-per-client pattern from the gorilla/websocket example. GPT-5.5 chose a simpler raw-conn map. No agent loop behavior causes this — it reflects each model's knowledge of Go concurrency idioms and WebSocket best practices.

**Error signature design (`error` return vs. `nil` sentinel)**
GPT-5.5 returns `(*Order, []Trade, []Event, error)` from `AddLimitOrder`; DeepSeek returns `(*Order, []Trade, []Event)`. This is an API design decision made in the initial code generation, before any tests run or iteration happens.

**Frontend 24h statistics and `useMemo`**
The 24h high/low/volume/change%, mid-price display, and `useMemo` optimization in GPT-5.5's frontend represent model-driven product and performance decisions. No agent feedback loop produces these — GPT-5.5 chose to go beyond the spec's minimum UI requirements.

**InfoTip tooltip component**
GPT-5.5 designed and implemented a reusable `InfoTip` component with hover-to-reveal explanations for financial terms. This is a UX design decision the model made, not something any agent prompts for.

**Named event constants vs. inline strings**
`EventOrderCreated = "order_created"` etc. in DeepSeek is a code hygiene preference. No test or agent loop enforces this; it's the model's default style.

**Sequential IDs (`ord-42`) vs. timestamp IDs (`ord-20250512-42`)**
Pure model design preference. Both work.

**Initial WebSocket snapshot push on connect**
GPT-5.5 pushes `orderbook_snapshot` immediately when a client connects via WebSocket. DeepSeek does not. This is an architectural decision visible only if you think through the race condition between REST and WS initialization — a model-level reasoning task, not agent-loop behavior.

**The concurrency bug in DeepSeek's hub**
DeepSeek's hub calls `delete(h.clients, client)` inside a `RLock`, which is a data race. This is a model error. Neither agent would catch it unless `go test -race` was run explicitly — and neither project shows evidence of running the race detector. Blame goes to the model, not the agent.

---

### 10.3 Summary Table

| Finding from Report | Caused by Agent | Caused by Model |
|---|---|---|
| `package-lock.json` in backend/ | ✅ GPT-5.5 Code ran npm wrong dir | |
| `dist/` committed to repo | ✅ GPT-5.5 Code ran build to verify | |
| Docker-compose `context: ..` | ✅ Codex invoked inside eval framework | |
| ARCHITECTURE.md exists | ✅ GPT-5.5 Code documentation tendency | |
| ARCHITECTURE.md in Chinese | | ✅ DeepSeek's language preference |
| Broader test count (19 vs 8) | ✅ Partial — GPT-5.5 Code iterates tests | ✅ Partial — model test design quality |
| Table-driven validation tests | | ✅ Go idiom knowledge |
| WebSocket hub tests | ✅ Partial — agent ran go test iteratively | ✅ Partial — model knew to test hub |
| Hub Client struct architecture | | ✅ DeepSeek design choice |
| Error returns from Book | | ✅ GPT-5.5 design choice |
| Sequential vs timestamp IDs | | ✅ Model preference |
| Named event constants | | ✅ DeepSeek code style |
| Frontend 24h stats | | ✅ GPT-5.5 product decision |
| `useMemo` on candles | | ✅ GPT-5.5 React knowledge |
| InfoTip component | | ✅ GPT-5.5 UX decision |
| Initial WS snapshot on connect | | ✅ GPT-5.5 architecture reasoning |
| Concurrency bug (RLock + delete) | | ✅ DeepSeek model error |
| CORS double-header (GPT-5.5) | | ✅ GPT-5.5 model error |

**Key takeaway:** The most meaningful differences — hub architecture, error design, frontend richness, initial WS snapshot, and the concurrency bug — are all model-caused. The agent accounts mainly for documentation verbosity, stray build artifacts, and partial test iteration depth. Stripping out agent noise, GPT-5.5 shows stronger frontend product thinking and architecture reasoning; DeepSeek shows stronger Go testing discipline and code consistency.

---

## 11. Overall Verdict

| Category | Winner | Notes |
|---|---|---|
| Core correctness | Tie | Both implement the spec correctly |
| Test coverage & breadth | **DeepSeek** | 19 vs 8 tests; partially agent-assisted iteration |
| WebSocket Hub robustness | **DeepSeek** | Client struct + send channel; model design choice |
| Error handling idioms | **GPT-5.5** | Returns `error` from Book methods; more idiomatic Go |
| API validation quality | **DeepSeek** | Field-by-field messages; table-driven edge case tests |
| Documentation | **DeepSeek** | Comprehensive ARCHITECTURE.md; partly GPT-5.5 Code CLI behavior |
| Frontend feature richness | **GPT-5.5** | 24h stats, InfoTip, useMemo, 6 intervals, gap-fill candles |
| Initial WS snapshot | **GPT-5.5** | Server-push on connect; no REST/WS race |
| Code event consistency | **DeepSeek** | Named constants; events from Book consistently |
| Deployment simplicity | **DeepSeek** | Self-contained docker-compose (agent environment artifact) |

**DeepSeek + GPT-5.5 Code CLI** produced more disciplined backend engineering: broader tests, a production-grade hub, thorough documentation. Some of the test breadth advantage is agent-driven (GPT-5.5 Code iterates on `go test`), but the hub architecture and code consistency are genuine model contributions.

**GPT-5.5 + Codex CLI** produced a richer frontend and more careful API architecture (error propagation, initial WS snapshot, 24h stats). These are model-level decisions that no agent loop explains. The home-field disadvantage (spec written for Codex) did not appear to hurt it.

For model capability in isolation: GPT-5.5's frontend is more polished; DeepSeek's backend tests are more thorough. The agent choice (GPT-5.5 Code vs Codex) explains documentation volume and stray artifacts, but does not explain the core architectural decisions either model made.
