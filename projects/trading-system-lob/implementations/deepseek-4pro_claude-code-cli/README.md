# Trading System — LOB Visualizer

Limit Order Book (LOB) simulator with a Go matching engine backend and a React frontend.

## Quick Start

### Local Development

**Backend:**
```bash
cd backend
go run ./cmd/server
# → http://localhost:8080
```

**Frontend:**
```bash
cd frontend
npm install
npm run dev
# → http://localhost:5173
```

**Docker Compose:**
```bash
docker compose up --build
# Backend → http://localhost:8080
# Frontend → http://localhost:5173
```

## Running Tests

```bash
# Backend unit + API + WebSocket tests
cd backend
go test ./... -v -count=1

# Static analysis
go vet ./...

# Frontend build check
cd frontend
npm run build
```

## API Reference

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Health check |
| GET | `/api/orderbook` | Full order book snapshot |
| GET | `/api/trades` | Recent trade history |
| POST | `/api/orders` | Submit a limit order |
| DELETE | `/api/orders/:id` | Cancel an order |
| GET | `/ws` | WebSocket upgrade |

### POST /api/orders

```json
{
  "side": "buy | sell",
  "price": 105.5,
  "quantity": 10
}
```

Response includes the created order, any trades that occurred, and the updated snapshot.

## WebSocket Events

| Event Type | Description |
|-----------|-------------|
| `orderbook_snapshot` | Full book state update |
| `order_created` | New order placed |
| `order_matched` | Two orders matched |
| `order_partially_filled` | Order partially filled |
| `order_filled` | Order fully filled |
| `order_cancelled` | Order cancelled |
| `trade_created` | Trade executed |

## Architecture

- **Matching Engine**: Price-time priority (best price first, FIFO within same price)
- **State**: In-memory, no persistence
- **Frontend**: React 18 + Vite + Tailwind CSS + Lucide React
- **Backend**: Go standard library + Gorilla WebSocket
- **Real-time**: WebSocket fan-out broadcast hub

## Verification Checklist

- [ ] Backend starts: `go run ./cmd/server`
- [ ] Frontend builds: `npm run build`
- [ ] Tests pass: `go test ./...`
- [ ] Docker Compose starts: `docker compose up --build`
- [ ] Health endpoint responds: `curl localhost:8080/health`
- [ ] Order book displays in browser at `http://localhost:5173`
- [ ] Submit buy/sell orders via UI
- [ ] Cancellations work via hover menu
- [ ] WebSocket status shows Live when connected
- [ ] Disconnected status shows when backend stops

## Execution Report

See `reports/` directory for per-run execution statistics and summaries.
