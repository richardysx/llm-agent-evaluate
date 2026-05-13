import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  ArrowUpCircle, ArrowDownCircle, Activity, WifiOff, HelpCircle,
} from 'lucide-react';

// ── InfoTip: hover-to-reveal tooltip ─────────────────────────────────

function InfoTip({ text }: { text: string }) {
  return (
    <span className="relative group inline-flex items-center ml-0.5">
      <HelpCircle size={10} className="text-gray-600 hover:text-gray-400 cursor-help" />
      <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2.5 py-1.5 bg-gray-800 border border-gray-600 rounded text-[10px] text-gray-200 whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50 shadow-lg"
        style={{ maxWidth: 240, whiteSpace: 'normal' }}>
        {text}
      </span>
    </span>
  );
}

// ── Types ──────────────────────────────────────────────────────────

interface Order {
  id: string; side: 'buy' | 'sell'; price: number; quantity: number;
  remaining_quantity: number; created_at: string; status: 'open' | 'partial' | 'filled' | 'cancelled';
}
interface Trade {
  id: string; buy_order_id: string; sell_order_id: string;
  price: number; quantity: number; created_at: string;
}
interface Level { price: number; orders: Order[]; }
interface Snapshot { asks: Level[]; bids: Level[]; trades: Trade[]; }
interface Candle {
  time: number; open: number; high: number; low: number; close: number; volume: number;
}
type ConnStatus = 'connecting' | 'connected' | 'disconnected';
type Interval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8080';
const WS_URL = import.meta.env.VITE_WS_URL ?? 'ws://localhost:8080/ws';

const INTERVALS: { key: Interval; label: string; ms: number }[] = [
  { key: '1m', label: '1m', ms: 60000 },
  { key: '5m', label: '5m', ms: 300000 },
  { key: '15m', label: '15m', ms: 900000 },
  { key: '1h', label: '1H', ms: 3600000 },
  { key: '4h', label: '4H', ms: 14400000 },
  { key: '1d', label: '1D', ms: 86400000 },
];

// ── Helpers ─────────────────────────────────────────────────────────

function fmtPrice(p: number): string { return p.toFixed(2); }
function fmtQty(q: number): string { return q.toFixed(4); }
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour12: false });
}
function shortId(id: string): string { return id.slice(-8); }
function pctChg(a: number, b: number): string {
  if (b === 0) return '0.00%';
  return ((a - b) / b * 100).toFixed(2);
}

function buildCandles(trades: Trade[], intervalMs: number): Candle[] {
  if (trades.length === 0) return [];
  const sorted = [...trades].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  const first = new Date(sorted[0].created_at).getTime();
  const last = new Date(sorted[sorted.length - 1].created_at).getTime();
  const start = Math.floor(first / intervalMs) * intervalMs;
  const end = Math.floor(last / intervalMs) * intervalMs + intervalMs;

  const candles: Candle[] = [];
  let ti = 0;
  for (let t = start; t < end; t += intervalMs) {
    const bucket: Trade[] = [];
    while (ti < sorted.length) {
      const tt = new Date(sorted[ti].created_at).getTime();
      if (tt >= t && tt < t + intervalMs) { bucket.push(sorted[ti]); ti++; }
      else if (tt < t) { ti++; }
      else break;
    }
    if (bucket.length === 0) {
      const prev = candles[candles.length - 1];
      candles.push({ time: t, open: prev?.close ?? 0, high: prev?.close ?? 0, low: prev?.close ?? 0, close: prev?.close ?? 0, volume: 0 });
    } else {
      const prices = bucket.map(tr => tr.price);
      candles.push({
        time: t, open: bucket[0].price, high: Math.max(...prices),
        low: Math.min(...prices), close: bucket[bucket.length - 1].price,
        volume: bucket.reduce((s, tr) => s + tr.quantity, 0),
      });
    }
  }
  return candles;
}

// ── App ─────────────────────────────────────────────────────────────

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>({ asks: [], bids: [], trades: [] });
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [interval, setInterval_] = useState<Interval>('1m');
  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return;
    setStatus('connecting');
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;
    ws.onopen = () => { setStatus('connected'); setError(null); };
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'orderbook_snapshot') {
          const snap = msg.payload as Snapshot;
          setSnapshot(snap);
          if (snap.trades.length > 0) {
            setLastPrice(snap.trades[snap.trades.length - 1].price);
          }
        }
      } catch {}
    };
    ws.onclose = () => { setStatus('disconnected'); wsRef.current = null; reconnectRef.current = setTimeout(connect, 1200); };
    ws.onerror = () => ws.close();
  }, []);

  useEffect(() => {
    connect();
    fetch(`${API_BASE}/api/orderbook`)
      .then(r => r.json()).then((s: Snapshot) => {
        setSnapshot(s);
        if (s.trades.length > 0) setLastPrice(s.trades[s.trades.length - 1].price);
      }).catch(() => {});
    return () => { if (reconnectRef.current) clearTimeout(reconnectRef.current); wsRef.current?.close(); };
  }, [connect]);

  const submitOrder = async (side: 'buy' | 'sell', price: string, quantity: string) => {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/orders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side, price: parseFloat(price), quantity: parseFloat(quantity) }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? 'Order failed'); return; }
      if (data.snapshot) {
        const s = data.snapshot as Snapshot;
        setSnapshot(s);
        if (s.trades.length > 0) setLastPrice(s.trades[s.trades.length - 1].price);
      }
    } catch { setError('Network error'); }
  };

  const cancelOrder = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/orders/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? 'Cancel failed'); return; }
      if (data.snapshot) setSnapshot(data.snapshot);
    } catch { setError('Network error'); }
  };

  const seedMarket = async () => {
    const base = lastPrice ?? 100;
    for (let i = 0; i < 8; i++) {
      await fetch(`${API_BASE}/api/orders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'buy', price: base - i * 0.5 - 0.25, quantity: +(5 + Math.random() * 15).toFixed(4) }),
      });
      await fetch(`${API_BASE}/api/orders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'sell', price: base + i * 0.5 + 0.25, quantity: +(5 + Math.random() * 15).toFixed(4) }),
      });
    }
    // also place some crossing orders to generate trades
    for (let i = 0; i < 4; i++) {
      await fetch(`${API_BASE}/api/orders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'buy', price: base + i * 0.3, quantity: 1 }),
      });
      await fetch(`${API_BASE}/api/orders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'sell', price: base - i * 0.3, quantity: 1 }),
      });
    }
    fetch(`${API_BASE}/api/orderbook`).then(r => r.json()).then((s: Snapshot) => {
      setSnapshot(s);
      if (s.trades.length > 0) setLastPrice(s.trades[s.trades.length - 1].price);
    });
  };

  // Derived data
  const intervalMs = INTERVALS.find(i => i.key === interval)!.ms;
  const candles = useMemo(() => buildCandles(snapshot.trades, intervalMs), [snapshot.trades, intervalMs]);

  const trades24h = snapshot.trades.filter(t => new Date(t.created_at).getTime() > Date.now() - 86400000);
  const high24h = trades24h.length > 0 ? Math.max(...trades24h.map(t => t.price)) : 0;
  const low24h = trades24h.length > 0 ? Math.min(...trades24h.map(t => t.price)) : 0;
  const vol24h = trades24h.reduce((s, t) => s + t.quantity, 0);
  const firstPrice24h = trades24h.length > 0 ? trades24h[0].price : lastPrice;
  const change24h = lastPrice && firstPrice24h ? lastPrice - firstPrice24h : 0;
  const changePct24h = firstPrice24h ? pctChg(lastPrice ?? 0, firstPrice24h) : '0.00%';

  // Order book data
  const maxBidQty = Math.max(...snapshot.bids.flatMap(l => l.orders.map(o => o.remaining_quantity)), 0);
  const maxAskQty = Math.max(...snapshot.asks.flatMap(l => l.orders.map(o => o.remaining_quantity)), 0);
  const maxDepth = Math.max(maxBidQty, maxAskQty, 1);
  const bestAsk = snapshot.asks[0]?.price ?? 0;
  const bestBid = snapshot.bids[0]?.price ?? 0;
  const midPrice = bestAsk && bestBid ? (bestAsk + bestBid) / 2 : lastPrice ?? 0;
  const spread = bestAsk && bestBid ? bestAsk - bestBid : 0;

  const lastTrades = snapshot.trades.slice(-30).reverse();

  return (
    <div className="h-screen flex flex-col bg-[#0a0e14] text-gray-200 font-mono overflow-hidden">
      {/* ── Ticker Bar ── */}
      <header className="flex items-center gap-6 px-4 py-2 bg-[#0d1117] border-b border-gray-800 text-xs shrink-0">
        <div className="flex items-center gap-3">
          <span className="text-gray-500 font-semibold tracking-wider">BTC/USD</span>
          {lastPrice && (
            <>
              <span className={`text-lg font-bold ${change24h >= 0 ? 'text-[#00b061]' : 'text-[#ef5350]'}`} title="Last trade price">
                {fmtPrice(lastPrice)}
              </span>
              <span className={`${change24h >= 0 ? 'text-[#00b061]' : 'text-[#ef5350]'}`} title="24h price change (absolute & percentage)">
                {change24h >= 0 ? '+' : ''}{fmtPrice(change24h)} ({changePct24h})
              </span>
            </>
          )}
        </div>
        <div className="flex gap-4 ml-auto text-gray-400">
          <div><span className="text-gray-600 cursor-help" title="24h highest trade price">H </span><span className="text-gray-300">{fmtPrice(high24h)}</span></div>
          <div><span className="text-gray-600 cursor-help" title="24h lowest trade price">L </span><span className="text-gray-300">{fmtPrice(low24h)}</span></div>
          <div><span className="text-gray-600 cursor-help" title="24h total trading volume">Vol </span><span className="text-gray-300">{vol24h.toFixed(2)}</span></div>
        </div>
        <div className="flex items-center gap-2 ml-4">
          {status === 'connected' ? (
            <span className="flex items-center gap-1 text-[#00b061]"><div className="w-2 h-2 rounded-full bg-[#00b061]" /> Live</span>
          ) : status === 'connecting' ? (
            <span className="flex items-center gap-1 text-[#ffb86b]"><Activity size={12} className="animate-pulse" /> Connecting</span>
          ) : (
            <span className="flex items-center gap-1 text-[#ef5350]"><WifiOff size={12} /> Offline</span>
          )}
        </div>
      </header>

      {/* Error */}
      {error && (
        <div className="px-4 py-1.5 bg-[#ef5350]/10 border-b border-[#ef5350]/30 text-xs text-[#ef5350] flex items-center gap-3">
          {error}
          <button className="underline ml-auto" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      {/* ── Main Content ── */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left: Chart */}
        <div className="flex-1 flex flex-col min-w-0 border-r border-gray-800">
          <CandlestickChart candles={candles} interval={interval} onInterval={setInterval_} />
        </div>

        {/* Right Panel */}
        <div className="w-80 flex flex-col shrink-0 overflow-hidden">
          {/* Order Book */}
          <div className="flex-1 flex flex-col overflow-hidden border-b border-gray-800">
            <div className="px-3 py-1.5 bg-[#0d1117] border-b border-gray-800 text-xs text-gray-500 flex items-center gap-3">
              <span className="font-semibold text-gray-400">Order Book</span>
              <span className="text-gray-600 cursor-help" title="Spread = best ask − best bid. Smaller spread = higher liquidity">
                Spread {fmtPrice(spread)}<InfoTip text="Difference between lowest sell price and highest buy price. Tighter spread means higher market liquidity." />
              </span>
            </div>
            {/* Column headers */}
            <div className="flex px-3 py-1 text-[10px] text-gray-600 border-b border-gray-800/50">
              <span className="w-20" title="The price level of resting orders">Price</span>
              <span className="flex-1 text-right" title="Total remaining quantity at this price level">Size</span>
              <span className="w-12 text-right" title="Total accumulated quantity">Total</span>
            </div>
            {/* Asks */}
            <div className="flex-1 overflow-y-auto">
              {[...snapshot.asks].reverse().slice(0, 10).map(l => (
                <DepthRow key={`ask-${l.price}`} level={l} side="sell" maxQty={maxDepth} onCancel={cancelOrder} />
              ))}
            </div>
            {/* Mid price */}
            <div className="px-3 py-1.5 bg-[#0d1117] border-y border-gray-800 text-center">
              <span className="text-sm font-bold text-gray-300">{fmtPrice(midPrice)}</span>
              <span className="text-[10px] text-gray-600 ml-1 cursor-help" title="Mid price = (best bid + best ask) / 2. Approximates fair market value.">mid<InfoTip text="Mid-market price: the midpoint between the highest bid and lowest ask. Used as a reference for fair value." /></span>
            </div>
            {/* Bids */}
            <div className="flex-1 overflow-y-auto">
              {snapshot.bids.slice(0, 10).map(l => (
                <DepthRow key={`bid-${l.price}`} level={l} side="buy" maxQty={maxDepth} onCancel={cancelOrder} />
              ))}
            </div>
          </div>

          {/* Recent Trades */}
          <div className="h-48 flex flex-col overflow-hidden">
            <div className="px-3 py-1.5 bg-[#0d1117] border-b border-gray-800 text-xs text-gray-500 font-semibold">
              Trades ({snapshot.trades.length})
            </div>
            <div className="flex-1 overflow-y-auto">
              {lastTrades.map((t, i) => {
                const prev = lastTrades[i + 1];
                const up = prev ? t.price >= prev.price : true;
                return (
                  <div key={t.id} className="flex px-3 py-0.5 text-[11px] hover:bg-white/5">
                    <span className={`w-20 ${up ? 'text-[#00b061]' : 'text-[#ef5350]'}`}>{fmtPrice(t.price)}</span>
                    <span className="flex-1 text-right text-gray-400">{fmtQty(t.quantity)}</span>
                    <span className="w-16 text-right text-gray-600">{fmtTime(t.created_at)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* ── Bottom Bar: Order Form ── */}
      <OrderTicket onSubmit={submitOrder} onSeed={seedMarket} lastPrice={lastPrice} />
    </div>
  );
}

// ── CandlestickChart ────────────────────────────────────────────────

function CandlestickChart({ candles, interval, onInterval }: {
  candles: Candle[]; interval: Interval; onInterval: (i: Interval) => void;
}) {
  const [hovered, setHovered] = useState<{ candle: Candle; x: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  if (candles.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-gray-600">
        <p className="text-sm">No trade data yet</p>
        <p className="text-xs mt-1">Submit orders or seed the market to generate candles</p>
        <div className="flex gap-1 mt-3">
          {INTERVALS.map(iv => (
            <button key={iv.key} className={`px-2 py-0.5 text-xs rounded ${interval === iv.key ? 'bg-gray-700 text-gray-200' : 'text-gray-600 hover:text-gray-400'}`}
              onClick={() => onInterval(iv.key)}>{iv.label}</button>
          ))}
        </div>
      </div>
    );
  }

  const W = 800; const H = 420; const volH = 80;
  const pad = { top: 10, right: 12, bottom: 20, left: 50 };
  const chartW = W - pad.left - pad.right;
  const chartH = H - pad.top - pad.bottom - volH - 20;

  const prices = candles.flatMap(c => [c.high, c.low]);
  const minP = Math.min(...prices); const maxP = Math.max(...prices);
  const priceRange = maxP - minP || 1;
  const maxVol = Math.max(...candles.map(c => c.volume), 1);

  const candleW = Math.max(chartW / candles.length * 0.7, 1);
  const gap = chartW / candles.length;

  const scaleY = (p: number) => pad.top + chartH - ((p - minP) / priceRange) * chartH;
  const scaleVol = (v: number) => volH - 8 - (v / maxVol) * (volH - 16);

  // Y-axis grid lines
  const gridLines = 6;
  const yTicks = Array.from({ length: gridLines }, (_, i) => minP + (priceRange / (gridLines - 1)) * i);

  return (
    <div className="flex-1 flex flex-col">
      {/* Interval selector */}
      <div className="flex items-center gap-1 px-3 py-1.5 bg-[#0d1117] border-b border-gray-800">
        <span className="text-[10px] text-gray-600 mr-2">Time</span>
        {INTERVALS.map(iv => (
          <button key={iv.key}
            className={`px-2.5 py-0.5 text-[11px] rounded font-medium transition-colors ${
              interval === iv.key ? 'bg-gray-700 text-gray-200' : 'text-gray-500 hover:text-gray-300 hover:bg-gray-800'
            }`}
            onClick={() => onInterval(iv.key)}>{iv.label}</button>
        ))}
        <span className="text-[10px] text-gray-600 ml-auto flex items-center gap-x-3 gap-y-0.5 flex-wrap justify-end">
          <span title="Opening price of the first candle in view">O:{fmtPrice(candles[0]?.open ?? 0)}</span>
          <span title="Highest price across all visible candles">H:{fmtPrice(maxP)}</span>
          <span title="Lowest price across all visible candles">L:{fmtPrice(minP)}</span>
          <span title="Closing price of the last candle in view">C:{fmtPrice(candles[candles.length - 1]?.close ?? 0)}</span>
          <InfoTip text="K-line (candlestick): Green body = price rose (close > open). Red body = price fell (close < open). Thin lines above/below = high/low wick. Bottom bars = volume." />
        </span>
      </div>

      {/* SVG Chart */}
      <div className="flex-1 overflow-auto">
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full h-full" style={{ minWidth: 600 }}>
          {/* Grid */}
          {yTicks.map((p, i) => (
            <g key={i}>
              <line x1={pad.left} y1={scaleY(p)} x2={W - pad.right} y2={scaleY(p)}
                stroke="#1a2030" strokeWidth={0.5} strokeDasharray={i === 0 ? undefined : '3,3'} />
              <text x={pad.left - 6} y={scaleY(p) + 4} textAnchor="end" fill="#4a5568" fontSize={10}>{fmtPrice(p)}</text>
            </g>
          ))}

          {/* Volume bars */}
          {candles.map((c, i) => {
            const x = pad.left + i * gap + (gap - candleW) / 2;
            const barH = scaleVol(c.volume);
            const y = H - pad.bottom - barH;
            const up = c.close >= c.open;
            const color = up ? '#00b061' : '#ef5350';
            return (
              <rect key={`vol-${i}`} x={x} y={y} width={candleW} height={barH}
                fill={color} opacity={0.3} rx={0.5} />
            );
          })}

          {/* Candles */}
          {candles.map((c, i) => {
            const x = pad.left + i * gap + gap / 2;
            const y1 = scaleY(c.open); const y2 = scaleY(c.close);
            const yHigh = scaleY(c.high); const yLow = scaleY(c.low);
            const up = c.close >= c.open;
            const color = up ? '#00b061' : '#ef5350';
            const bodyH = Math.max(Math.abs(y2 - y1), 1);
            return (
              <g key={`c-${i}`}
                onMouseEnter={() => setHovered({ candle: c, x })} onMouseLeave={() => setHovered(null)}>
                {/* Wick */}
                <line x1={x} y1={yHigh} x2={x} y2={yLow} stroke={color} strokeWidth={1} />
                {/* Body */}
                <rect x={x - candleW / 2} y={Math.min(y1, y2)} width={candleW} height={bodyH}
                  fill={up ? color : color} stroke={color} strokeWidth={0.5} opacity={bodyH < 1 ? 0.6 : 1} />
              </g>
            );
          })}

          {/* Hover tooltip */}
          {hovered && (
            <g>
              <line x1={hovered.x} y1={pad.top} x2={hovered.x} y2={H - pad.bottom}
                stroke="#6b7280" strokeWidth={0.5} strokeDasharray="2,2" />
              <rect x={hovered.x + 8} y={pad.top + 4} width={130} height={70}
                fill="#1f2937" stroke="#374151" rx={4} opacity={0.95} />
              <text x={hovered.x + 16} y={pad.top + 20} fill="#9ca3af" fontSize={10}>
                {new Date(hovered.candle.time).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </text>
              <text x={hovered.x + 16} y={pad.top + 36} fill="#e5e7eb" fontSize={11}>O: {fmtPrice(hovered.candle.open)}</text>
              <text x={hovered.x + 16} y={pad.top + 50} fill="#e5e7eb" fontSize={11}>H: {fmtPrice(hovered.candle.high)}</text>
              <text x={hovered.x + 80} y={pad.top + 36} fill="#e5e7eb" fontSize={11}>C: {fmtPrice(hovered.candle.close)}</text>
              <text x={hovered.x + 80} y={pad.top + 50} fill="#e5e7eb" fontSize={11}>L: {fmtPrice(hovered.candle.low)}</text>
              <text x={hovered.x + 16} y={pad.top + 66} fill="#9ca3af" fontSize={10}>Vol: {hovered.candle.volume.toFixed(4)}</text>
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}

// ── DepthRow ────────────────────────────────────────────────────────

function DepthRow({ level, side, maxQty, onCancel }: {
  level: Level; side: 'buy' | 'sell'; maxQty: number; onCancel: (id: string) => void;
}) {
  const [hover, setHover] = useState(false);
  const totalQty = level.orders.reduce((s, o) => s + o.remaining_quantity, 0);
  const pct = maxQty > 0 ? (totalQty / maxQty) * 100 : 0;
  const barColor = side === 'buy' ? 'bg-[#00b061]/15' : 'bg-[#ef5350]/15';
  const textColor = side === 'buy' ? 'text-[#00b061]' : 'text-[#ef5350]';

  return (
    <div className="relative group" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className={`absolute inset-y-0 ${side === 'buy' ? 'right-0' : 'left-0'} ${barColor}`}
        style={{ width: `${Math.min(pct, 100)}%` }} />
      <div className="relative flex px-3 py-0.5 text-[11px] hover:bg-white/[0.03]">
        <span className={`w-20 ${textColor}`}>{fmtPrice(level.price)}</span>
        <span className="flex-1 text-right text-gray-300">{fmtQty(totalQty)}</span>
        <span className="w-12 text-right text-gray-500">{totalQty.toFixed(0)}</span>
      </div>
      {hover && (
        <div className="absolute z-30 left-1/2 -translate-x-1/2 top-full mt-0.5 bg-[#1a1f2e] border border-gray-700 rounded shadow-xl p-2 min-w-[220px]">
          <p className="text-[10px] text-gray-500 mb-1">Orders @ {fmtPrice(level.price)}</p>
          {level.orders.map(o => (
            <div key={o.id} className="flex items-center justify-between py-0.5 text-[10px]">
              <span className="text-gray-300">{shortId(o.id)}</span>
              <span className="text-gray-500">{fmtQty(o.remaining_quantity)}</span>
              <button className="text-[#ef5350] hover:underline ml-2" onClick={() => onCancel(o.id)}>Cancel</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── OrderTicket ─────────────────────────────────────────────────────

function OrderTicket({ onSubmit, onSeed, lastPrice }: {
  onSubmit: (side: 'buy' | 'sell', price: string, quantity: string) => void;
  onSeed: () => void;
  lastPrice: number | null;
}) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [price, setPrice] = useState(lastPrice?.toFixed(2) ?? '100.00');
  const [quantity, setQuantity] = useState('1.0');
  const [orderType, setOrderType] = useState<'limit'>('limit');

  useEffect(() => { if (lastPrice) setPrice(lastPrice.toFixed(2)); }, [lastPrice]);

  const notional = parseFloat(price) * parseFloat(quantity) || 0;
  const buyActive = side === 'buy';

  return (
    <div className="bg-[#0d1117] border-t border-gray-800 px-4 py-2 shrink-0">
      <div className="flex items-end gap-3">
        {/* Side + Type */}
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-gray-600 cursor-help" title="Buy = you pay the price to acquire; Sell = you offer at the price to sell">Side<InfoTip text="Buy means you bid at this price (adds to demand). Sell means you ask at this price (adds to supply)." /></span>
          <div className="flex rounded overflow-hidden border border-gray-700">
            <button className={`px-3 py-1 text-xs font-semibold ${buyActive ? 'bg-[#00b061] text-white' : 'bg-transparent text-gray-500 hover:text-gray-300'}`}
              onClick={() => setSide('buy')}><ArrowUpCircle size={12} className="inline mr-0.5" />Buy</button>
            <button className={`px-3 py-1 text-xs font-semibold ${!buyActive ? 'bg-[#ef5350] text-white' : 'bg-transparent text-gray-500 hover:text-gray-300'}`}
              onClick={() => setSide('sell')}><ArrowDownCircle size={12} className="inline mr-0.5" />Sell</button>
          </div>
        </div>

        {/* Type */}
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-gray-600 cursor-help" title="Limit order: executes at specified price or better. Rests in the order book if not matched immediately.">Type<InfoTip text="Limit order: you set a maximum buy price or minimum sell price. If no match is found, your order rests in the book until someone takes it." /></span>
          <select value={orderType} onChange={e => setOrderType(e.target.value as 'limit')}
            className="bg-[#1a1f2e] border border-gray-700 rounded px-2 py-1 text-xs text-gray-300 outline-none">
            <option value="limit">Limit</option>
          </select>
        </div>

        {/* Price */}
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-gray-600 cursor-help" title="The price at which you want to trade">Price<InfoTip text="Your limit price. For Buy: maximum you'll pay. For Sell: minimum you'll accept." /></span>
          <input type="number" step="0.01" min="0.01" value={price} onChange={e => setPrice(e.target.value)}
            className="w-24 bg-[#1a1f2e] border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 outline-none focus:border-[#00b061]" />
        </div>

        {/* Quantity */}
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-gray-600 cursor-help" title="The number of units to buy or sell">Qty<InfoTip text="Order quantity in base units. Can be partially filled if there isn't enough resting liquidity at your price." /></span>
          <input type="number" step="0.0001" min="0.0001" value={quantity} onChange={e => setQuantity(e.target.value)}
            className="w-24 bg-[#1a1f2e] border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 outline-none focus:border-[#00b061]" />
        </div>

        {/* Notional */}
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-gray-600 cursor-help" title="Total order value = price × quantity">Notional<InfoTip text="Total value of the order if fully filled: Price × Quantity." /></span>
          <span className="text-xs text-gray-300 py-1">{notional.toFixed(2)}</span>
        </div>

        {/* Submit */}
        <button
          className={`px-6 py-1.5 rounded text-xs font-bold text-white ${buyActive ? 'bg-[#00b061] hover:bg-[#00a050]' : 'bg-[#ef5350] hover:bg-[#e04040]'}`}
          onClick={() => { if (parseFloat(price) > 0 && parseFloat(quantity) > 0) onSubmit(side, price, quantity); }}>
          {buyActive ? 'Buy' : 'Sell'}
        </button>

        {/* Seed */}
        <button className="px-3 py-1.5 rounded border border-gray-700 text-[11px] text-gray-500 hover:text-gray-300 hover:border-gray-600"
          onClick={onSeed}>Seed Market</button>
      </div>
    </div>
  );
}
