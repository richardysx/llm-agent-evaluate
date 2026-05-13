package orderbook

import (
	"errors"
	"sort"
	"strconv"
	"sync"
	"time"
)

type Side string

const (
	SideBuy  Side = "buy"
	SideSell Side = "sell"
)

type Status string

const (
	StatusOpen      Status = "open"
	StatusPartial   Status = "partial"
	StatusFilled    Status = "filled"
	StatusCancelled Status = "cancelled"
)

type Order struct {
	ID                string    `json:"id"`
	Side              Side      `json:"side"`
	Price             float64   `json:"price"`
	Quantity          float64   `json:"quantity"`
	RemainingQuantity float64   `json:"remaining_quantity"`
	CreatedAt         time.Time `json:"created_at"`
	Status            Status    `json:"status"`
}

type Trade struct {
	ID          string    `json:"id"`
	BuyOrderID  string    `json:"buy_order_id"`
	SellOrderID string    `json:"sell_order_id"`
	Price       float64   `json:"price"`
	Quantity    float64   `json:"quantity"`
	CreatedAt   time.Time `json:"created_at"`
}

type Level struct {
	Price  float64  `json:"price"`
	Orders []*Order `json:"orders"`
}

type Snapshot struct {
	Asks   []Level `json:"asks"`
	Bids   []Level `json:"bids"`
	Trades []Trade `json:"trades"`
}

type Event struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Payload   any    `json:"payload"`
}

type Book struct {
	mu          sync.Mutex
	orders      map[string]*Order
	bidLevels   map[float64][]*Order
	askLevels   map[float64][]*Order
	bidPrices   []float64
	askPrices   []float64
	trades      []Trade
	nextOrderID int64
	nextTradeID int64
}

func New() *Book {
	return &Book{
		orders:    map[string]*Order{},
		bidLevels: map[float64][]*Order{},
		askLevels: map[float64][]*Order{},
	}
}

func (b *Book) newID(prefix string, counter *int64) string {
	*counter = *counter + 1
	return prefix + "-" + time.Now().UTC().Format("20060102150405.000000") + "-" + strconv.FormatInt(*counter, 10)
}

func (b *Book) AddLimitOrder(side Side, price, quantity float64) (*Order, []Trade, []Event, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if quantity <= 0 || price <= 0 {
		return nil, nil, nil, errors.New("price and quantity must be positive")
	}
	if side != SideBuy && side != SideSell {
		return nil, nil, nil, errors.New("invalid side")
	}

	order := &Order{
		ID:                b.newID("ord", &b.nextOrderID),
		Side:              side,
		Price:             price,
		Quantity:          quantity,
		RemainingQuantity: quantity,
		CreatedAt:         time.Now().UTC(),
		Status:            StatusOpen,
	}

	trades, events := b.processLocked(order)
	return order, trades, events, nil
}

func (b *Book) CancelOrder(id string) (*Order, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	order, ok := b.orders[id]
	if !ok {
		return nil, errors.New("order not found")
	}
	if order.Status == StatusFilled || order.Status == StatusCancelled {
		return order, nil
	}

	levelChanged := b.removeOrderLocked(order)
	order.Status = StatusCancelled
	delete(b.orders, id)
	if levelChanged {
		b.rebuildPricesLocked()
	}
	return order, nil
}

func (b *Book) processLocked(order *Order) ([]Trade, []Event) {
	var trades []Trade
	var events []Event
	matched := false

	switch order.Side {
	case SideBuy:
		trades, events = b.matchBuyLocked(order)
	case SideSell:
		trades, events = b.matchSellLocked(order)
	}
	if len(trades) > 0 {
		matched = true
	}

	if order.RemainingQuantity > 0 {
		b.enqueueLocked(order)
		if matched {
			order.Status = StatusPartial
			events = append(events, b.event("order_partially_filled", order))
		} else {
			order.Status = StatusOpen
			events = append(events, b.event("order_created", order))
		}
	} else {
		order.Status = StatusFilled
		events = append(events, b.event("order_filled", order))
	}

	return trades, events
}

func (b *Book) matchBuyLocked(order *Order) ([]Trade, []Event) {
	var trades []Trade
	var events []Event
	for order.RemainingQuantity > 0 && len(b.askPrices) > 0 {
		bestAsk := b.askPrices[0]
		if bestAsk > order.Price {
			break
		}
		level := b.askLevels[bestAsk]
		for order.RemainingQuantity > 0 && len(level) > 0 {
			resting := level[0]
			fill := min(order.RemainingQuantity, resting.RemainingQuantity)
			trade := Trade{
				ID:          b.newID("trd", &b.nextTradeID),
				BuyOrderID:  order.ID,
				SellOrderID: resting.ID,
				Price:       resting.Price,
				Quantity:    fill,
				CreatedAt:   time.Now().UTC(),
			}
			order.RemainingQuantity -= fill
			resting.RemainingQuantity -= fill
			b.trades = append(b.trades, trade)
			trades = append(trades, trade)
			events = append(events, b.event("order_matched", order))
			events = append(events, b.event("trade_created", trade))

			if resting.RemainingQuantity == 0 {
				resting.Status = StatusFilled
				level = level[1:]
				delete(b.orders, resting.ID)
				events = append(events, b.event("order_filled", resting))
			} else {
				resting.Status = StatusPartial
				events = append(events, b.event("order_partially_filled", resting))
			}
		}
		if len(level) == 0 {
			delete(b.askLevels, bestAsk)
			b.askPrices = b.askPrices[1:]
		} else {
			b.askLevels[bestAsk] = level
		}
	}
	return trades, events
}

func (b *Book) matchSellLocked(order *Order) ([]Trade, []Event) {
	var trades []Trade
	var events []Event
	for order.RemainingQuantity > 0 && len(b.bidPrices) > 0 {
		bestBid := b.bidPrices[0]
		if bestBid < order.Price {
			break
		}
		level := b.bidLevels[bestBid]
		for order.RemainingQuantity > 0 && len(level) > 0 {
			resting := level[0]
			fill := min(order.RemainingQuantity, resting.RemainingQuantity)
			trade := Trade{
				ID:          b.newID("trd", &b.nextTradeID),
				BuyOrderID:  resting.ID,
				SellOrderID: order.ID,
				Price:       resting.Price,
				Quantity:    fill,
				CreatedAt:   time.Now().UTC(),
			}
			order.RemainingQuantity -= fill
			resting.RemainingQuantity -= fill
			b.trades = append(b.trades, trade)
			trades = append(trades, trade)
			events = append(events, b.event("order_matched", order))
			events = append(events, b.event("trade_created", trade))

			if resting.RemainingQuantity == 0 {
				resting.Status = StatusFilled
				level = level[1:]
				delete(b.orders, resting.ID)
				events = append(events, b.event("order_filled", resting))
			} else {
				resting.Status = StatusPartial
				events = append(events, b.event("order_partially_filled", resting))
			}
		}
		if len(level) == 0 {
			delete(b.bidLevels, bestBid)
			b.bidPrices = b.bidPrices[1:]
		} else {
			b.bidLevels[bestBid] = level
		}
	}
	return trades, events
}

func (b *Book) enqueueLocked(order *Order) {
	b.orders[order.ID] = order
	switch order.Side {
	case SideBuy:
		b.bidLevels[order.Price] = append(b.bidLevels[order.Price], order)
		b.insertBidPrice(order.Price)
	case SideSell:
		b.askLevels[order.Price] = append(b.askLevels[order.Price], order)
		b.insertAskPrice(order.Price)
	}
}

func (b *Book) removeOrderLocked(order *Order) bool {
	switch order.Side {
	case SideBuy:
		level := b.bidLevels[order.Price]
		next := removeFromLevel(level, order.ID)
		b.bidLevels[order.Price] = next
		if len(next) == 0 {
			delete(b.bidLevels, order.Price)
			return true
		}
	case SideSell:
		level := b.askLevels[order.Price]
		next := removeFromLevel(level, order.ID)
		b.askLevels[order.Price] = next
		if len(next) == 0 {
			delete(b.askLevels, order.Price)
			return true
		}
	}
	return false
}

func removeFromLevel(level []*Order, id string) []*Order {
	out := make([]*Order, 0, len(level))
	for _, o := range level {
		if o.ID != id {
			out = append(out, o)
		}
	}
	return out
}

func (b *Book) rebuildPricesLocked() {
	b.bidPrices = b.bidPrices[:0]
	for price := range b.bidLevels {
		b.bidPrices = append(b.bidPrices, price)
	}
	sort.Slice(b.bidPrices, func(i, j int) bool { return b.bidPrices[i] > b.bidPrices[j] })

	b.askPrices = b.askPrices[:0]
	for price := range b.askLevels {
		b.askPrices = append(b.askPrices, price)
	}
	sort.Slice(b.askPrices, func(i, j int) bool { return b.askPrices[i] < b.askPrices[j] })
}

func (b *Book) insertBidPrice(price float64) {
	for _, p := range b.bidPrices {
		if p == price {
			return
		}
	}
	b.bidPrices = append(b.bidPrices, price)
	sort.Slice(b.bidPrices, func(i, j int) bool { return b.bidPrices[i] > b.bidPrices[j] })
}

func (b *Book) insertAskPrice(price float64) {
	for _, p := range b.askPrices {
		if p == price {
			return
		}
	}
	b.askPrices = append(b.askPrices, price)
	sort.Slice(b.askPrices, func(i, j int) bool { return b.askPrices[i] < b.askPrices[j] })
}

func (b *Book) event(eventType string, payload any) Event {
	return Event{Type: eventType, Timestamp: time.Now().UTC().Format(time.RFC3339Nano), Payload: payload}
}

func min(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}

func (b *Book) Snapshot() Snapshot {
	b.mu.Lock()
	defer b.mu.Unlock()

	trades := make([]Trade, len(b.trades))
	copy(trades, b.trades)

	return Snapshot{
		Asks:   b.levelsLocked(b.askPrices, b.askLevels),
		Bids:   b.levelsLocked(b.bidPrices, b.bidLevels),
		Trades: trades,
	}
}

func (b *Book) levelsLocked(prices []float64, levels map[float64][]*Order) []Level {
	out := make([]Level, 0, len(prices))
	for _, price := range prices {
		levelOrders := levels[price]
		level := Level{Price: price}
		for _, order := range levelOrders {
			copied := *order
			level.Orders = append(level.Orders, &copied)
		}
		out = append(out, level)
	}
	return out
}
