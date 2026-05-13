package orderbook

import (
	"fmt"
	"math"
	"sync"
	"time"
)

// Side represents buy or sell.
type Side string

const (
	Buy  Side = "buy"
	Sell Side = "sell"
)

// Status represents an order's lifecycle state.
type Status string

const (
	StatusOpen       Status = "open"
	StatusPartial    Status = "partial"
	StatusFilled     Status = "filled"
	StatusCancelled  Status = "cancelled"
)

// Order represents a limit order in the book.
type Order struct {
	ID                string  `json:"id"`
	Side              Side    `json:"side"`
	Price             float64 `json:"price"`
	Quantity          float64 `json:"quantity"`
	RemainingQuantity float64 `json:"remaining_quantity"`
	CreatedAt         string  `json:"created_at"`
	Status            Status  `json:"status"`
}

// Trade represents a completed match between two orders.
type Trade struct {
	ID          string  `json:"id"`
	BuyOrderID  string  `json:"buy_order_id"`
	SellOrderID string  `json:"sell_order_id"`
	Price       float64 `json:"price"`
	Quantity    float64 `json:"quantity"`
	CreatedAt   string  `json:"created_at"`
}

// Level is a price level containing orders at the same price.
type Level struct {
	Price  float64 `json:"price"`
	Orders []Order `json:"orders"`
}

// Snapshot is a point-in-time view of the order book.
type Snapshot struct {
	Asks   []Level `json:"asks"`
	Bids   []Level `json:"bids"`
	Trades []Trade `json:"trades"`
}

// Event types for WebSocket broadcasting.
const (
	EventOrderSnapshot        = "orderbook_snapshot"
	EventOrderCreated         = "order_created"
	EventOrderMatched         = "order_matched"
	EventOrderPartiallyFilled = "order_partially_filled"
	EventOrderFilled          = "order_filled"
	EventOrderCancelled       = "order_cancelled"
	EventTradeCreated         = "trade_created"
)

// Event represents a change in the order book.
type Event struct {
	Type      string      `json:"type"`
	Timestamp string      `json:"timestamp"`
	Payload   interface{} `json:"payload"`
}

// Book is the central limit order book with a price-time priority matching engine.
type Book struct {
	mu sync.Mutex

	orders  map[string]*Order
	bidLevels map[float64][]*Order
	askLevels map[float64][]*Order
	bidPrices []float64
	askPrices []float64

	trades      []Trade
	nextOrderID int64
	nextTradeID int64
}

// New creates an empty order book.
func New() *Book {
	return &Book{
		orders:    make(map[string]*Order),
		bidLevels: make(map[float64][]*Order),
		askLevels: make(map[float64][]*Order),
		trades:    make([]Trade, 0),
	}
}

func (b *Book) nextID(prefix string) string {
	id := fmt.Sprintf("%s-%d", prefix, b.nextOrderID)
	b.nextOrderID++
	return id
}

func now() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

// AddLimitOrder submits a new limit order. It returns the order, any trades
// that occurred during matching, and all events generated.
func (b *Book) AddLimitOrder(side Side, price, quantity float64) (*Order, []Trade, []Event) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if quantity <= 0 || price <= 0 {
		return nil, nil, nil
	}

	order := &Order{
		ID:                b.nextID("ord"),
		Side:              side,
		Price:             price,
		Quantity:          quantity,
		RemainingQuantity: quantity,
		CreatedAt:         now(),
		Status:            StatusOpen,
	}

	b.orders[order.ID] = order

	events := []Event{newEvent(EventOrderCreated, order)}

	var trades []Trade

	if side == Buy {
		trades = b.matchBuy(order, &events)
	} else {
		trades = b.matchSell(order, &events)
	}

	if order.RemainingQuantity > 0 && order.Status != StatusFilled && order.Status != StatusCancelled {
		if order.RemainingQuantity == order.Quantity {
			order.Status = StatusOpen
		} else {
			order.Status = StatusPartial
		}
		b.addToBook(order)
	}

	return order, trades, events
}

func (b *Book) matchBuy(order *Order, events *[]Event) []Trade {
	var trades []Trade

	for len(b.askPrices) > 0 && order.RemainingQuantity > 0 {
		bestAsk := b.askPrices[0]
		if order.Price < bestAsk {
			break
		}

		restingOrders := b.askLevels[bestAsk]
		for len(restingOrders) > 0 && order.RemainingQuantity > 0 {
			resting := restingOrders[0]
			matchQty := math.Min(order.RemainingQuantity, resting.RemainingQuantity)

			trade := Trade{
				ID:          fmt.Sprintf("trd-%d", b.nextTradeID),
				BuyOrderID:  order.ID,
				SellOrderID: resting.ID,
				Price:       resting.Price,
				Quantity:    matchQty,
				CreatedAt:   now(),
			}
			b.nextTradeID++
			trades = append(trades, trade)
			b.trades = append(b.trades, trade)
			*events = append(*events, newEvent(EventTradeCreated, trade))

			order.RemainingQuantity -= matchQty
			resting.RemainingQuantity -= matchQty

			if resting.RemainingQuantity == 0 {
				resting.Status = StatusFilled
				*events = append(*events, newEvent(EventOrderFilled, resting))
				restingOrders = restingOrders[1:]
			} else {
				resting.Status = StatusPartial
				*events = append(*events, newEvent(EventOrderPartiallyFilled, resting))
			}

			*events = append(*events, newEvent(EventOrderMatched, map[string]interface{}{
				"incoming_order_id": order.ID,
				"resting_order_id":  resting.ID,
				"price":             trade.Price,
				"quantity":          matchQty,
			}))
		}

		b.askLevels[bestAsk] = restingOrders
		if len(restingOrders) == 0 {
			delete(b.askLevels, bestAsk)
			b.askPrices = b.askPrices[1:]
		}
	}

	if order.RemainingQuantity == 0 {
		order.Status = StatusFilled
		*events = append(*events, newEvent(EventOrderFilled, order))
	}

	return trades
}

func (b *Book) matchSell(order *Order, events *[]Event) []Trade {
	var trades []Trade

	for len(b.bidPrices) > 0 && order.RemainingQuantity > 0 {
		bestBid := b.bidPrices[0]
		if order.Price > bestBid {
			break
		}

		restingOrders := b.bidLevels[bestBid]
		for len(restingOrders) > 0 && order.RemainingQuantity > 0 {
			resting := restingOrders[0]
			matchQty := math.Min(order.RemainingQuantity, resting.RemainingQuantity)

			trade := Trade{
				ID:          fmt.Sprintf("trd-%d", b.nextTradeID),
				BuyOrderID:  resting.ID,
				SellOrderID: order.ID,
				Price:       resting.Price,
				Quantity:    matchQty,
				CreatedAt:   now(),
			}
			b.nextTradeID++
			trades = append(trades, trade)
			b.trades = append(b.trades, trade)
			*events = append(*events, newEvent(EventTradeCreated, trade))

			order.RemainingQuantity -= matchQty
			resting.RemainingQuantity -= matchQty

			if resting.RemainingQuantity == 0 {
				resting.Status = StatusFilled
				*events = append(*events, newEvent(EventOrderFilled, resting))
				restingOrders = restingOrders[1:]
			} else {
				resting.Status = StatusPartial
				*events = append(*events, newEvent(EventOrderPartiallyFilled, resting))
			}

			*events = append(*events, newEvent(EventOrderMatched, map[string]interface{}{
				"incoming_order_id": order.ID,
				"resting_order_id":  resting.ID,
				"price":             trade.Price,
				"quantity":          matchQty,
			}))
		}

		b.bidLevels[bestBid] = restingOrders
		if len(restingOrders) == 0 {
			delete(b.bidLevels, bestBid)
			b.bidPrices = b.bidPrices[1:]
		}
	}

	if order.RemainingQuantity == 0 {
		order.Status = StatusFilled
		*events = append(*events, newEvent(EventOrderFilled, order))
	}

	return trades
}

func (b *Book) addToBook(order *Order) {
	if order.Side == Buy {
		b.addToPriceLevel(&b.bidLevels, &b.bidPrices, order, false)
	} else {
		b.addToPriceLevel(&b.askLevels, &b.askPrices, order, true)
	}
}

func (b *Book) addToPriceLevel(levels *map[float64][]*Order, prices *[]float64, order *Order, ascending bool) {
	price := order.Price
	if _, ok := (*levels)[price]; !ok {
		(*levels)[price] = make([]*Order, 0)
		*prices = insertSorted(*prices, price, ascending)
	}
	(*levels)[price] = append((*levels)[price], order)
}

func insertSorted(prices []float64, price float64, ascending bool) []float64 {
	idx := len(prices)
	for i, p := range prices {
		if ascending && price < p {
			idx = i
			break
		}
		if !ascending && price > p {
			idx = i
			break
		}
	}
	prices = append(prices, 0)
	copy(prices[idx+1:], prices[idx:])
	prices[idx] = price
	return prices
}

// CancelOrder removes an order from the book. Returns the cancelled order or nil.
func (b *Book) CancelOrder(orderID string) (*Order, []Event) {
	b.mu.Lock()
	defer b.mu.Unlock()

	order, ok := b.orders[orderID]
	if !ok {
		return nil, nil
	}

	if order.Status == StatusFilled || order.Status == StatusCancelled {
		return nil, nil
	}

	order.Status = StatusCancelled
	b.removeFromPriceLevel(order)

	events := []Event{newEvent(EventOrderCancelled, order)}
	return order, events
}

func (b *Book) removeFromPriceLevel(order *Order) {
	var levels map[float64][]*Order
	if order.Side == Buy {
		levels = b.bidLevels
	} else {
		levels = b.askLevels
	}

	price := order.Price
	orders := levels[price]
	for i, o := range orders {
		if o.ID == order.ID {
			levels[price] = append(orders[:i], orders[i+1:]...)
			break
		}
	}

	if len(levels[price]) == 0 {
		delete(levels, price)
		if order.Side == Buy {
			b.bidPrices = removePrice(b.bidPrices, price)
		} else {
			b.askPrices = removePrice(b.askPrices, price)
		}
	}
}

func removePrice(prices []float64, price float64) []float64 {
	for i, p := range prices {
		if p == price {
			return append(prices[:i], prices[i+1:]...)
		}
	}
	return prices
}

// Snapshot returns a deep copy of the current order book state.
func (b *Book) Snapshot() Snapshot {
	b.mu.Lock()
	defer b.mu.Unlock()

	snapshot := Snapshot{
		Asks:   make([]Level, 0, len(b.askPrices)),
		Bids:   make([]Level, 0, len(b.bidPrices)),
		Trades: make([]Trade, len(b.trades)),
	}

	// Asks: ascending price order (lowest first)
	for _, price := range b.askPrices {
		orders := b.askLevels[price]
		level := Level{Price: price, Orders: make([]Order, len(orders))}
		for i, o := range orders {
			level.Orders[i] = *o
		}
		snapshot.Asks = append(snapshot.Asks, level)
	}

	// Bids: descending price order (highest first)
	for i := len(b.bidPrices) - 1; i >= 0; i-- {
		price := b.bidPrices[i]
		orders := b.bidLevels[price]
		level := Level{Price: price, Orders: make([]Order, len(orders))}
		for j, o := range orders {
			level.Orders[j] = *o
		}
		snapshot.Bids = append(snapshot.Bids, level)
	}

	copy(snapshot.Trades, b.trades)
	return snapshot
}

func newEvent(eventType string, payload interface{}) Event {
	return Event{
		Type:      eventType,
		Timestamp: now(),
		Payload:   payload,
	}
}
