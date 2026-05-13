package orderbook

import (
	"testing"
)

func TestPriceTimePriority(t *testing.T) {
	book := New()

	// Place a sell order at 100, then another sell at 99
	book.AddLimitOrder(Sell, 100, 10)
	book.AddLimitOrder(Sell, 99, 5)

	// A buy order at 100 should match the lowest ask (99) first
	_, trades, _ := book.AddLimitOrder(Buy, 100, 5)

	if len(trades) != 1 {
		t.Fatalf("expected 1 trade, got %d", len(trades))
	}
	if trades[0].Price != 99 {
		t.Errorf("expected match at 99, got %.2f", trades[0].Price)
	}

	snap := book.Snapshot()
	if len(snap.Asks) != 1 {
		t.Fatalf("expected 1 ask level remaining, got %d", len(snap.Asks))
	}
	if snap.Asks[0].Price != 100 {
		t.Errorf("expected remaining ask at 100, got %.2f", snap.Asks[0].Price)
	}
}

func TestFIFOAtSamePrice(t *testing.T) {
	book := New()

	// Place two sell orders at same price
	book.AddLimitOrder(Sell, 100, 5)
	book.AddLimitOrder(Sell, 100, 10)

	// A buy order should match the older sell first
	_, trades, _ := book.AddLimitOrder(Buy, 100, 8)

	if len(trades) != 2 {
		t.Fatalf("expected 2 trades, got %d", len(trades))
	}
	// First trade: 5 from first sell (fully filled)
	if trades[0].Quantity != 5 {
		t.Errorf("expected first trade qty 5, got %.2f", trades[0].Quantity)
	}
	// Second trade: 3 from second sell (partial fill)
	if trades[1].Quantity != 3 {
		t.Errorf("expected second trade qty 3, got %.2f", trades[1].Quantity)
	}

	// Second sell should have 7 remaining
	snap := book.Snapshot()
	if len(snap.Asks) != 1 {
		t.Fatalf("expected 1 ask level, got %d", len(snap.Asks))
	}
	if snap.Asks[0].Orders[0].RemainingQuantity != 7 {
		t.Errorf("expected remaining qty 7, got %.2f", snap.Asks[0].Orders[0].RemainingQuantity)
	}
}

func TestCancelOrder(t *testing.T) {
	book := New()

	order, _, _ := book.AddLimitOrder(Buy, 100, 10)
	_, events := book.CancelOrder(order.ID)

	if len(events) != 1 {
		t.Fatalf("expected 1 cancel event, got %d", len(events))
	}
	if events[0].Type != EventOrderCancelled {
		t.Errorf("expected order_cancelled event, got %s", events[0].Type)
	}

	snap := book.Snapshot()
	if len(snap.Bids) != 0 {
		t.Errorf("expected empty bids after cancel, got %d levels", len(snap.Bids))
	}
}

func TestCancelNonexistentOrder(t *testing.T) {
	book := New()
	order, _ := book.CancelOrder("nonexistent")
	if order != nil {
		t.Error("expected nil order for nonexistent id")
	}
}

func TestPartialFill(t *testing.T) {
	book := New()

	// Place sell for 10
	book.AddLimitOrder(Sell, 100, 10)

	// Buy only 6
	order, trades, events := book.AddLimitOrder(Buy, 100, 6)

	if len(trades) != 1 {
		t.Fatalf("expected 1 trade, got %d", len(trades))
	}
	if trades[0].Quantity != 6 {
		t.Errorf("expected trade qty 6, got %.2f", trades[0].Quantity)
	}
	if order.Status != StatusFilled {
		t.Errorf("expected incoming order filled, got %s", order.Status)
	}

	// Verify we got the right events
	hasPartial := false
	for _, e := range events {
		if e.Type == EventOrderPartiallyFilled {
			hasPartial = true
			break
		}
	}
	if !hasPartial {
		t.Error("expected order_partially_filled event for resting order")
	}

	// Remaining sell should be 4
	snap := book.Snapshot()
	if snap.Asks[0].Orders[0].RemainingQuantity != 4 {
		t.Errorf("expected remaining qty 4, got %.2f", snap.Asks[0].Orders[0].RemainingQuantity)
	}
}

func TestNoCrossNoTrade(t *testing.T) {
	book := New()

	book.AddLimitOrder(Sell, 105, 10)
	_, trades, _ := book.AddLimitOrder(Buy, 100, 5)

	if len(trades) != 0 {
		t.Errorf("expected no trades when prices don't cross, got %d", len(trades))
	}

	snap := book.Snapshot()
	if len(snap.Asks) != 1 {
		t.Error("expected sell to remain in book")
	}
	if len(snap.Bids) != 1 {
		t.Error("expected buy to rest in book")
	}
}

func TestEventsCoverLifecycle(t *testing.T) {
	book := New()

	// Place a sell order
	sell, _, _ := book.AddLimitOrder(Sell, 100, 10)

	// Buy 5 — partial fill of sell
	_, _, events := book.AddLimitOrder(Buy, 100, 5)

	eventTypes := make(map[string]bool)
	for _, e := range events {
		eventTypes[e.Type] = true
	}

	if !eventTypes[EventOrderCreated] {
		t.Error("expected order_created event")
	}
	if !eventTypes[EventOrderMatched] {
		t.Error("expected order_matched event")
	}
	if !eventTypes[EventTradeCreated] {
		t.Error("expected trade_created event")
	}
	if !eventTypes[EventOrderPartiallyFilled] {
		t.Error("expected order_partially_filled for resting sell")
	}
	if !eventTypes[EventOrderFilled] {
		t.Error("expected order_filled for incoming buy")
	}

	// Cancel remaining sell
	_, events = book.CancelOrder(sell.ID)
	if len(events) != 1 || events[0].Type != EventOrderCancelled {
		t.Error("expected order_cancelled event")
	}
}

func TestEmptySnapshot(t *testing.T) {
	book := New()
	snap := book.Snapshot()

	if snap.Asks == nil {
		t.Error("expected non-nil asks")
	}
	if snap.Bids == nil {
		t.Error("expected non-nil bids")
	}
	if snap.Trades == nil {
		t.Error("expected non-nil trades")
	}
}
