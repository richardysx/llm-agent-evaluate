import { useEffect, useRef, useState } from 'react'
import { Activity, ArrowDownCircle, ArrowUpCircle, BarChart3, RefreshCw, WifiOff } from 'lucide-react'

type Order = {
  id: string
  side: 'buy' | 'sell'
  price: number
  quantity: number
  remaining_quantity: number
  created_at: string
  status: string
}

type Trade = {
  id: string
  buy_order_id: string
  sell_order_id: string
  price: number
  quantity: number
  created_at: string
}

type Level = {
  price: number
  orders: Order[]
}

type Snapshot = {
  asks: Level[]
  bids: Level[]
  trades: Trade[]
}

type FormState = {
  side: 'buy' | 'sell'
  price: string
  quantity: string
}

type Candle = {
  bucketStart: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

type CandleInterval = {
  label: string
  value: number
}

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8080'
const WS_URL = import.meta.env.VITE_WS_URL ?? 'ws://localhost:8080/ws'
const CANDLE_INTERVALS: CandleInterval[] = [
  { label: '5s', value: 5_000 },
  { label: '15s', value: 15_000 },
  { label: '1m', value: 60_000 },
]

function formatNum(value: number) {
  return Number.isInteger(value) ? value.toString() : value.toFixed(2)
}

function totalQuantity(level: Level) {
  return level.orders.reduce((sum, order) => sum + order.remaining_quantity, 0)
}

function normalizeSnapshot(snapshot: Snapshot): Snapshot {
  return {
    asks: snapshot.asks ?? [],
    bids: snapshot.bids ?? [],
    trades: snapshot.trades ?? [],
  }
}

function buildCandles(trades: Trade[], intervalMs: number): Candle[] {
  const buckets = new Map<number, Candle>()

  for (const trade of trades) {
    const time = new Date(trade.created_at).getTime()
    if (!Number.isFinite(time)) continue

    const bucketStart = Math.floor(time / intervalMs) * intervalMs
    const candle = buckets.get(bucketStart)

    if (!candle) {
      buckets.set(bucketStart, {
        bucketStart,
        open: trade.price,
        high: trade.price,
        low: trade.price,
        close: trade.price,
        volume: trade.quantity,
      })
      continue
    }

    candle.high = Math.max(candle.high, trade.price)
    candle.low = Math.min(candle.low, trade.price)
    candle.close = trade.price
    candle.volume += trade.quantity
  }

  return Array.from(buckets.values()).sort((a, b) => a.bucketStart - b.bucketStart)
}

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>({ asks: [], bids: [], trades: [] })
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting')
  const [form, setForm] = useState<FormState>({ side: 'buy', price: '100.00', quantity: '1' })
  const [candleInterval, setCandleInterval] = useState(CANDLE_INTERVALS[0].value)
  const [error, setError] = useState<string | null>(null)
  const [seeding, setSeeding] = useState(false)
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef<number | null>(null)

  const bestBid = snapshot.bids[0]?.price ?? 0
  const bestAsk = snapshot.asks[0]?.price ?? 0
  const spread = bestAsk && bestBid ? bestAsk - bestBid : 0
  const lastTrade = snapshot.trades.at(-1)
  const lastPrice = lastTrade?.price ?? (bestAsk || bestBid || 0)
  const candles = buildCandles(snapshot.trades, candleInterval).slice(-48)
  const dayVolume = snapshot.trades.reduce((sum, trade) => sum + trade.quantity, 0)

  useEffect(() => {
    let active = true

    const connect = () => {
      const ws = new WebSocket(WS_URL)
      wsRef.current = ws
      setStatus('connecting')

      ws.onopen = () => {
        if (!active) return
        setStatus('connected')
      }
      ws.onclose = () => {
        if (!active) return
        setStatus('disconnected')
        reconnectTimerRef.current = window.setTimeout(connect, 1200)
      }
      ws.onerror = () => {
        if (!active) return
        setStatus('disconnected')
      }
      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data)
          if (message.type === 'orderbook_snapshot') {
            setSnapshot(normalizeSnapshot(message.payload))
          }
        } catch {
          // ignore malformed frames
        }
      }
    }

    connect()

    return () => {
      active = false
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current)
      }
      wsRef.current?.close()
    }
  }, [])

  useEffect(() => {
    fetch(`${API_BASE}/api/orderbook`)
      .then((r) => r.json())
      .then((data) => setSnapshot(normalizeSnapshot(data)))
      .catch(() => setError('Failed to load order book'))
  }, [])

  async function submitOrder() {
    setError(null)
    const payload = {
      side: form.side,
      price: Number(form.price),
      quantity: Number(form.quantity),
    }

    try {
      const res = await fetch(`${API_BASE}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Order submission failed')
      setSnapshot(normalizeSnapshot(data.snapshot))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Submission failed')
    }
  }

  async function cancelOrder(id: string) {
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/api/orders/${id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Cancel failed')
      const snapshotRes = await fetch(`${API_BASE}/api/orderbook`)
      setSnapshot(normalizeSnapshot(await snapshotRes.json()))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Cancel failed')
    }
  }

  async function createOrder(side: 'buy' | 'sell', price: number, quantity: number) {
    const res = await fetch(`${API_BASE}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ side, price, quantity }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data?.error || 'Seed order failed')
    return data
  }

  async function seedMarketData() {
    if (seeding) return

    setError(null)
    setSeeding(true)
    try {
      const mid = lastPrice || 100
      const bookDepth = [1, 2, 3, 4, 5, 6]

      for (const level of bookDepth) {
        await createOrder('buy', Number((mid - level * 0.4).toFixed(2)), Number((1 + level * 0.35).toFixed(2)))
        await createOrder('sell', Number((mid + level * 0.4).toFixed(2)), Number((1.1 + level * 0.3).toFixed(2)))
      }

      for (let i = 0; i < 24; i += 1) {
        const drift = Math.sin(i / 3) * 1.2
        const price = Number((mid + drift).toFixed(2))
        const quantity = Number((0.4 + ((i % 5) + 1) * 0.18).toFixed(2))
        const side = i % 2 === 0 ? 'buy' : 'sell'
        await createOrder(side, price, quantity)
      }

      const snapshotRes = await fetch(`${API_BASE}/api/orderbook`)
      setSnapshot(normalizeSnapshot(await snapshotRes.json()))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to generate market data')
    } finally {
      setSeeding(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#070b11] text-slate-100">
      <header className="sticky top-0 z-20 border-b border-white/8 bg-[#080d14]/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-[1760px] flex-wrap items-center gap-4">
          <div className="flex min-w-[220px] items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-300 text-black">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold tracking-wide text-white">LOB / USD</div>
              <div className="text-xs text-slate-500">Limit order book simulator</div>
            </div>
          </div>

          <Ticker label="Last" value={lastPrice ? formatNum(lastPrice) : '-'} tone={lastTrade ? 'accent' : 'muted'} />
          <Ticker label="Best Bid" value={bestBid ? formatNum(bestBid) : '-'} tone="accent" />
          <Ticker label="Best Ask" value={bestAsk ? formatNum(bestAsk) : '-'} tone="danger" />
          <Ticker label="Spread" value={spread ? formatNum(spread) : '-'} tone="muted" />
          <Ticker label="Volume" value={formatNum(dayVolume)} tone="muted" />

          <div className="ml-auto flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-300">
            {status === 'connected' ? <Activity className="h-4 w-4 text-emerald-300" /> : <WifiOff className="h-4 w-4 text-rose-300" />}
            <span>{status}</span>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-[1760px] gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_340px_340px]">
        <section className="min-w-0 space-y-3">
          <PanelShell>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 px-4 py-3">
              <div>
                <h1 className="text-base font-semibold text-white">Price Chart</h1>
                <p className="text-xs text-slate-500">OHLC candles aggregated from matched trades</p>
              </div>
              <div className="flex rounded-lg border border-white/10 bg-black/20 p-1">
                {CANDLE_INTERVALS.map((interval) => (
                  <button
                    key={interval.value}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${candleInterval === interval.value ? 'bg-cyan-300 text-black' : 'text-slate-400 hover:text-white'}`}
                    onClick={() => setCandleInterval(interval.value)}
                  >
                    {interval.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="p-3">
              <CandlestickChart candles={candles} />
            </div>
          </PanelShell>

          <PanelShell>
            <div className="grid gap-px bg-white/8 md:grid-cols-4">
              <Metric label="Open Orders" value={snapshot.asks.length + snapshot.bids.length} />
              <Metric label="Trades" value={snapshot.trades.length} />
              <Metric label="Bid Depth" value={formatNum(snapshot.bids.reduce((sum, level) => sum + totalQuantity(level), 0))} />
              <Metric label="Ask Depth" value={formatNum(snapshot.asks.reduce((sum, level) => sum + totalQuantity(level), 0))} />
            </div>
          </PanelShell>
        </section>

        <section className="grid gap-3 lg:grid-cols-2 xl:block xl:space-y-3">
          <OrderBookPanel asks={snapshot.asks} bids={snapshot.bids} spread={spread} onCancel={cancelOrder} />
          <TradeTape trades={snapshot.trades} />
        </section>

        <aside className="space-y-3">
          <OrderTicket form={form} error={error} seeding={seeding} setForm={setForm} submitOrder={submitOrder} seedMarketData={seedMarketData} />
          <PanelShell>
            <div className="border-b border-white/8 px-4 py-3">
              <h2 className="text-sm font-semibold text-white">Connection</h2>
            </div>
            <div className="space-y-2 p-4 text-xs text-slate-400">
              <div className="flex justify-between gap-3">
                <span>API</span>
                <span className="truncate text-slate-300">{API_BASE}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span>WS</span>
                <span className="truncate text-slate-300">{WS_URL}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span>Status</span>
                <span className={status === 'connected' ? 'text-emerald-300' : 'text-rose-300'}>{status}</span>
              </div>
            </div>
          </PanelShell>
        </aside>
      </main>
    </div>
  )
}

function Ticker({ label, value, tone }: { label: string; value: string; tone: 'accent' | 'danger' | 'muted' }) {
  const color = tone === 'accent' ? 'text-emerald-300' : tone === 'danger' ? 'text-rose-300' : 'text-slate-200'
  return (
    <div className="min-w-[92px] border-l border-white/8 pl-4">
      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">{label}</div>
      <div className={`font-mono text-sm font-semibold ${color}`}>{value}</div>
    </div>
  )
}

function PanelShell({ children }: { children: React.ReactNode }) {
  return <div className="overflow-hidden rounded-xl border border-white/8 bg-[#0d141f] shadow-[0_24px_80px_rgba(0,0,0,.28)]">{children}</div>
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-[#0d141f] px-4 py-3">
      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">{label}</div>
      <div className="mt-1 font-mono text-lg font-semibold text-slate-100">{value}</div>
    </div>
  )
}

function CandlestickChart({ candles }: { candles: Candle[] }) {
  const width = 980
  const height = 460
  const chartTop = 20
  const chartHeight = 318
  const volumeTop = 370
  const volumeHeight = 58
  const paddingX = 46
  const prices = candles.flatMap((candle) => [candle.high, candle.low])
  const minPrice = prices.length ? Math.min(...prices) : 0
  const maxPrice = prices.length ? Math.max(...prices) : 0
  const priceRange = maxPrice - minPrice || 1
  const maxVolume = Math.max(...candles.map((candle) => candle.volume), 1)
  const step = candles.length > 1 ? (width - paddingX * 2) / (candles.length - 1) : 28
  const bodyWidth = Math.max(5, Math.min(16, step * 0.5))

  const yForPrice = (price: number) => chartTop + ((maxPrice - price) / priceRange) * chartHeight

  if (candles.length === 0) {
    return (
      <div className="flex h-[460px] items-center justify-center rounded-lg border border-dashed border-white/10 bg-[#080d14] text-sm text-slate-500">
        No candles yet. Submit crossing buy/sell orders to generate trades.
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-lg bg-[#080d14]">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-[360px] w-full md:h-[460px]">
        <defs>
          <pattern id="chart-grid" width="90" height="56" patternUnits="userSpaceOnUse">
            <path d="M 90 0 L 0 0 0 56" fill="none" stroke="rgba(148,163,184,0.07)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect x="0" y="0" width={width} height={height} fill="url(#chart-grid)" />
        {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
          const price = maxPrice - ratio * priceRange
          const y = chartTop + ratio * chartHeight
          return (
            <g key={ratio}>
              <line x1={paddingX} y1={y} x2={width - paddingX} y2={y} stroke="rgba(148,163,184,0.10)" />
              <text x={width - paddingX + 8} y={y + 4} fill="rgba(203,213,225,0.68)" fontSize="11">
                {formatNum(price)}
              </text>
            </g>
          )
        })}
        {candles.map((candle, index) => {
          const x = paddingX + index * step
          const openY = yForPrice(candle.open)
          const closeY = yForPrice(candle.close)
          const highY = yForPrice(candle.high)
          const lowY = yForPrice(candle.low)
          const bullish = candle.close >= candle.open
          const color = bullish ? '#10b981' : '#f43f5e'
          const bodyTop = Math.min(openY, closeY)
          const bodyHeight = Math.max(2, Math.abs(closeY - openY))
          const volumeHeightPx = (candle.volume / maxVolume) * volumeHeight

          return (
            <g key={candle.bucketStart}>
              <line x1={x} y1={highY} x2={x} y2={lowY} stroke={color} strokeWidth="1.5" />
              <rect x={x - bodyWidth / 2} y={bodyTop} width={bodyWidth} height={bodyHeight} rx="1" fill={color} />
              <rect x={x - bodyWidth / 2} y={volumeTop + volumeHeight - volumeHeightPx} width={bodyWidth} height={volumeHeightPx} fill={color} opacity="0.34" />
            </g>
          )
        })}
        <text x={paddingX} y={height - 12} fill="rgba(148,163,184,0.7)" fontSize="11">
          {new Date(candles[0].bucketStart).toLocaleTimeString()}
        </text>
        <text x={width - paddingX - 72} y={height - 12} fill="rgba(148,163,184,0.7)" fontSize="11">
          {new Date(candles[candles.length - 1].bucketStart).toLocaleTimeString()}
        </text>
        <text x={paddingX} y={volumeTop - 10} fill="rgba(148,163,184,0.7)" fontSize="11">
          Volume
        </text>
      </svg>
    </div>
  )
}

function OrderBookPanel({ asks, bids, spread, onCancel }: { asks: Level[]; bids: Level[]; spread: number; onCancel: (id: string) => void }) {
  const maxDepth = Math.max(...asks.concat(bids).map(totalQuantity), 1)
  const visibleAsks = asks.slice(0, 8).reverse()
  const visibleBids = bids.slice(0, 8)

  return (
    <PanelShell>
      <div className="flex items-center justify-between border-b border-white/8 px-4 py-3">
        <h2 className="text-sm font-semibold text-white">Order Book</h2>
        <span className="font-mono text-xs text-slate-400">Spread {spread ? formatNum(spread) : '-'}</span>
      </div>
      <div className="grid grid-cols-[1fr_1fr_1fr] px-4 py-2 text-[10px] uppercase tracking-[0.16em] text-slate-500">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="text-right">Orders</span>
      </div>
      <div className="px-2 pb-2">
        {visibleAsks.map((level) => (
          <DepthRow key={`ask-${level.price}`} level={level} side="ask" maxDepth={maxDepth} onCancel={onCancel} />
        ))}
        {visibleAsks.length === 0 && <EmptyDepth side="ask" />}
        <div className="my-2 rounded-lg border border-white/8 bg-black/30 px-3 py-2 text-center font-mono text-sm text-slate-300">
          {spread ? formatNum(spread) : 'No spread'}
        </div>
        {visibleBids.map((level) => (
          <DepthRow key={`bid-${level.price}`} level={level} side="bid" maxDepth={maxDepth} onCancel={onCancel} />
        ))}
        {visibleBids.length === 0 && <EmptyDepth side="bid" />}
      </div>
    </PanelShell>
  )
}

function DepthRow({ level, side, maxDepth, onCancel }: { level: Level; side: 'ask' | 'bid'; maxDepth: number; onCancel: (id: string) => void }) {
  const quantity = totalQuantity(level)
  const depthWidth = `${Math.max(3, (quantity / maxDepth) * 100)}%`
  const priceColor = side === 'ask' ? 'text-rose-300' : 'text-emerald-300'
  const depthColor = side === 'ask' ? 'bg-rose-500/10' : 'bg-emerald-500/10'

  return (
    <div className="group relative grid grid-cols-[1fr_1fr_1fr] overflow-hidden rounded-md px-2 py-1.5 font-mono text-xs hover:bg-white/[0.04]">
      <div className={`absolute inset-y-0 right-0 ${depthColor}`} style={{ width: depthWidth }} />
      <span className={`relative ${priceColor}`}>{formatNum(level.price)}</span>
      <span className="relative text-right text-slate-200">{formatNum(quantity)}</span>
      <span className="relative text-right text-slate-500">{level.orders.length}</span>
      <div className="absolute inset-x-2 top-full z-10 hidden rounded-lg border border-white/10 bg-[#111927] p-2 shadow-xl group-hover:block">
        {level.orders.map((order) => (
          <button key={order.id} className="mb-1 flex w-full justify-between rounded-md px-2 py-1 text-left text-[11px] text-slate-300 hover:bg-rose-500/10 hover:text-rose-200" onClick={() => onCancel(order.id)}>
            <span>{order.id.slice(-8)}</span>
            <span>Cancel</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function EmptyDepth({ side }: { side: 'ask' | 'bid' }) {
  return <div className={`px-2 py-2 text-xs ${side === 'ask' ? 'text-rose-300/40' : 'text-emerald-300/40'}`}>No {side === 'ask' ? 'asks' : 'bids'}</div>
}

function TradeTape({ trades }: { trades: Trade[] }) {
  return (
    <PanelShell>
      <div className="flex items-center justify-between border-b border-white/8 px-4 py-3">
        <h2 className="text-sm font-semibold text-white">Recent Trades</h2>
        <span className="text-xs text-slate-500">{trades.length} fills</span>
      </div>
      <div className="grid grid-cols-[1fr_1fr_1fr] px-4 py-2 text-[10px] uppercase tracking-[0.16em] text-slate-500">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="text-right">Time</span>
      </div>
      <div className="max-h-[320px] overflow-auto px-2 pb-2">
        {trades.slice(-18).reverse().map((trade, index, list) => {
          const prev = list[index + 1]
          const up = !prev || trade.price >= prev.price
          return (
            <div key={trade.id} className="grid grid-cols-[1fr_1fr_1fr] rounded-md px-2 py-1.5 font-mono text-xs hover:bg-white/[0.04]">
              <span className={up ? 'text-emerald-300' : 'text-rose-300'}>{formatNum(trade.price)}</span>
              <span className="text-right text-slate-200">{formatNum(trade.quantity)}</span>
              <span className="text-right text-slate-500">{new Date(trade.created_at).toLocaleTimeString()}</span>
            </div>
          )
        })}
        {trades.length === 0 && <div className="px-2 py-4 text-xs text-slate-500">No trades yet.</div>}
      </div>
    </PanelShell>
  )
}

function OrderTicket({
  form,
  error,
  seeding,
  setForm,
  submitOrder,
  seedMarketData,
}: {
  form: FormState
  error: string | null
  seeding: boolean
  setForm: React.Dispatch<React.SetStateAction<FormState>>
  submitOrder: () => void
  seedMarketData: () => void
}) {
  const notional = Number(form.price) * Number(form.quantity)

  return (
    <PanelShell>
      <div className="border-b border-white/8 px-4 py-3">
        <h2 className="text-sm font-semibold text-white">Limit Order</h2>
      </div>
      <div className="p-4">
        <div className="grid grid-cols-2 gap-2">
          <button
            className={`flex items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold transition ${form.side === 'buy' ? 'bg-emerald-500 text-black' : 'border border-white/10 bg-white/[0.03] text-slate-300 hover:border-emerald-300/50'}`}
            onClick={() => setForm((f) => ({ ...f, side: 'buy' }))}
          >
            <ArrowUpCircle className="h-4 w-4" /> Buy
          </button>
          <button
            className={`flex items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold transition ${form.side === 'sell' ? 'bg-rose-500 text-black' : 'border border-white/10 bg-white/[0.03] text-slate-300 hover:border-rose-300/50'}`}
            onClick={() => setForm((f) => ({ ...f, side: 'sell' }))}
          >
            <ArrowDownCircle className="h-4 w-4" /> Sell
          </button>
        </div>
        <div className="mt-4 space-y-3">
          <Input label="Limit Price" value={form.price} onChange={(value) => setForm((f) => ({ ...f, price: value }))} />
          <Input label="Quantity" value={form.quantity} onChange={(value) => setForm((f) => ({ ...f, quantity: value }))} />
          <div className="rounded-lg border border-white/8 bg-black/20 p-3 text-xs">
            <div className="flex justify-between text-slate-500">
              <span>Estimated notional</span>
              <span className="font-mono text-slate-200">{Number.isFinite(notional) ? formatNum(notional) : '-'}</span>
            </div>
            <div className="mt-2 text-slate-500">Limit orders rest as maker when they do not cross the book.</div>
          </div>
          <button
            className={`flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 font-semibold text-black transition ${form.side === 'buy' ? 'bg-emerald-400 hover:bg-emerald-300' : 'bg-rose-400 hover:bg-rose-300'}`}
            onClick={submitOrder}
          >
            <RefreshCw className="h-4 w-4" />
            Submit {form.side === 'buy' ? 'Buy' : 'Sell'} Limit
          </button>
          <button
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-cyan-300/30 bg-cyan-300/10 px-4 py-3 text-sm font-semibold text-cyan-100 transition hover:border-cyan-200 hover:bg-cyan-300/15 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={seeding}
            onClick={seedMarketData}
          >
            <BarChart3 className="h-4 w-4" />
            {seeding ? 'Generating market...' : 'Generate sample market'}
          </button>
          {error && <p className="rounded-lg border border-rose-400/20 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{error}</p>}
        </div>
      </div>
    </PanelShell>
  )
}

function Input({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs text-slate-500">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-white/10 bg-[#080d14] px-3 py-3 font-mono text-sm text-white outline-none ring-0 placeholder:text-slate-500 focus:border-cyan-300/70"
      />
    </label>
  )
}
