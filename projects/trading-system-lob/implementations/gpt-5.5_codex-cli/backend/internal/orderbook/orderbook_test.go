package orderbook

import "testing"

func TestPriceTimePriority(t *testing.T) {
	book := New()

	_, _, _, err := book.AddLimitOrder(SideSell, 101, 3)
	if err != nil {
		t.Fatalf("seed sell: %v", err)
	}
	_, _, _, err = book.AddLimitOrder(SideSell, 100, 2)
	if err != nil {
		t.Fatalf("seed sell: %v", err)
	}

	order, trades, _, err := book.AddLimitOrder(SideBuy, 101, 7)
	if err != nil {
		t.Fatalf("buy: %v", err)
	}

	if order.Status != StatusPartial {
		t.Fatalf("expected partial status, got %s", order.Status)
	}
	if len(trades) != 2 {
		t.Fatalf("expected 2 trades, got %d", len(trades))
	}
	if trades[0].Price != 100 || trades[1].Price != 101 {
		t.Fatalf("expected best ask first, got prices %v and %v", trades[0].Price, trades[1].Price)
	}

	snapshot := book.Snapshot()
	if len(snapshot.Asks) != 0 {
		t.Fatalf("expected empty asks, got %#v", snapshot.Asks)
	}
	if len(snapshot.Bids) != 1 || snapshot.Bids[0].Price != 101 {
		t.Fatalf("expected resting bid at 101, got %#v", snapshot.Bids)
	}
	if snapshot.Bids[0].Orders[0].RemainingQuantity != 2 {
		t.Fatalf("expected 2 remaining on resting bid, got %v", snapshot.Bids[0].Orders[0].RemainingQuantity)
	}
}

func TestFIFOAtSamePrice(t *testing.T) {
	book := New()

	first, _, _, err := book.AddLimitOrder(SideSell, 100, 2)
	if err != nil {
		t.Fatalf("first sell: %v", err)
	}
	second, _, _, err := book.AddLimitOrder(SideSell, 100, 2)
	if err != nil {
		t.Fatalf("second sell: %v", err)
	}

	order, trades, _, err := book.AddLimitOrder(SideBuy, 100, 3)
	if err != nil {
		t.Fatalf("buy: %v", err)
	}

	if order.Status != StatusFilled {
		t.Fatalf("expected filled status, got %s", order.Status)
	}
	if len(trades) != 2 {
		t.Fatalf("expected 2 trades, got %d", len(trades))
	}
	if trades[0].SellOrderID != first.ID || trades[1].SellOrderID != second.ID {
		t.Fatalf("expected FIFO ordering, got %s then %s", trades[0].SellOrderID, trades[1].SellOrderID)
	}
}

func TestCancelOrder(t *testing.T) {
	book := New()
	order, _, _, err := book.AddLimitOrder(SideBuy, 99, 4)
	if err != nil {
		t.Fatalf("buy: %v", err)
	}

	cancelled, err := book.CancelOrder(order.ID)
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if cancelled.Status != StatusCancelled {
		t.Fatalf("expected cancelled, got %s", cancelled.Status)
	}
	snapshot := book.Snapshot()
	if len(snapshot.Bids) != 0 {
		t.Fatalf("expected empty bids, got %#v", snapshot.Bids)
	}
}

func TestEmptySnapshotUsesEmptyTradeArray(t *testing.T) {
	book := New()
	snapshot := book.Snapshot()
	if snapshot.Trades == nil {
		t.Fatal("expected empty trades slice, got nil")
	}
}

func TestMatchingEventsCoverOrderAndTradeLifecycle(t *testing.T) {
	book := New()
	resting, _, _, err := book.AddLimitOrder(SideSell, 100, 5)
	if err != nil {
		t.Fatalf("seed sell: %v", err)
	}

	incoming, trades, events, err := book.AddLimitOrder(SideBuy, 100, 2)
	if err != nil {
		t.Fatalf("buy: %v", err)
	}

	if incoming.Status != StatusFilled {
		t.Fatalf("expected incoming filled, got %s", incoming.Status)
	}
	if len(trades) != 1 {
		t.Fatalf("expected one trade, got %d", len(trades))
	}
	assertEventType(t, events, "order_matched")
	assertEventType(t, events, "trade_created")
	assertEventType(t, events, "order_partially_filled")
	assertEventType(t, events, "order_filled")

	snapshot := book.Snapshot()
	if got := snapshot.Asks[0].Orders[0]; got.ID != resting.ID || got.RemainingQuantity != 3 {
		t.Fatalf("expected partially filled resting order with 3 remaining, got %#v", got)
	}
}

func assertEventType(t *testing.T, events []Event, eventType string) {
	t.Helper()
	for _, event := range events {
		if event.Type == eventType {
			return
		}
	}
	t.Fatalf("expected event %q in %#v", eventType, events)
}
