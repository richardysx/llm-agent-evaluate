package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"trading-system-backend/internal/orderbook"
	"trading-system-backend/internal/ws"
)

func TestOrderLifecycleAPI(t *testing.T) {
	book := orderbook.New()
	hub := ws.NewHub()
	go hub.Run()

	engine := NewServer(book, hub)

	req := httptest.NewRequest(http.MethodPost, "/api/orders", strings.NewReader(`{"side":"sell","price":100,"quantity":5}`))
	req.Header.Set("Content-Type", "application/json")
	resp := httptest.NewRecorder()
	engine.ServeHTTP(resp, req)

	if resp.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", resp.Code, resp.Body.String())
	}

	time.Sleep(10 * time.Millisecond)

	bookReq := httptest.NewRequest(http.MethodGet, "/api/orderbook", nil)
	bookResp := httptest.NewRecorder()
	engine.ServeHTTP(bookResp, bookReq)
	if bookResp.Code != http.StatusOK {
		t.Fatalf("orderbook should be 200, got %d", bookResp.Code)
	}
}

func TestCancelOrderAPI(t *testing.T) {
	book := orderbook.New()
	hub := ws.NewHub()
	go hub.Run()

	engine := NewServer(book, hub)

	req := httptest.NewRequest(http.MethodPost, "/api/orders", strings.NewReader(`{"side":"buy","price":101,"quantity":2}`))
	req.Header.Set("Content-Type", "application/json")
	resp := httptest.NewRecorder()
	engine.ServeHTTP(resp, req)
	if resp.Code != http.StatusOK {
		t.Fatalf("expected order create 200, got %d: %s", resp.Code, resp.Body.String())
	}

	var created struct {
		Order struct {
			ID string `json:"id"`
		} `json:"order"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if created.Order.ID == "" {
		t.Fatal("expected created order id")
	}

	cancelReq := httptest.NewRequest(http.MethodDelete, "/api/orders/"+created.Order.ID, nil)
	cancelResp := httptest.NewRecorder()
	engine.ServeHTTP(cancelResp, cancelReq)
	if cancelResp.Code != http.StatusOK {
		t.Fatalf("expected cancel 200, got %d: %s", cancelResp.Code, cancelResp.Body.String())
	}

	var cancelBody map[string]any
	if err := json.Unmarshal(cancelResp.Body.Bytes(), &cancelBody); err != nil {
		t.Fatalf("decode cancel response: %v", err)
	}
	if cancelBody["order"] == nil {
		t.Fatal("expected canceled order payload")
	}

	bookReq := httptest.NewRequest(http.MethodGet, "/api/orderbook", nil)
	bookResp := httptest.NewRecorder()
	engine.ServeHTTP(bookResp, bookReq)
	if bookResp.Code != http.StatusOK {
		t.Fatalf("orderbook should be 200, got %d", bookResp.Code)
	}
	if !strings.Contains(bookResp.Body.String(), `"bids":[]`) {
		t.Fatalf("expected empty orderbook after cancel, got %s", bookResp.Body.String())
	}
}

func TestOptionsPreflight(t *testing.T) {
	book := orderbook.New()
	hub := ws.NewHub()
	go hub.Run()

	engine := NewServer(book, hub)
	req := httptest.NewRequest(http.MethodOptions, "/api/orders", nil)
	resp := httptest.NewRecorder()
	engine.ServeHTTP(resp, req)

	if resp.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", resp.Code)
	}
	if got := resp.Header().Get("Access-Control-Allow-Methods"); !strings.Contains(got, "DELETE") {
		t.Fatalf("expected DELETE in CORS methods, got %q", got)
	}
}
