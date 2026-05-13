package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"trading-system-backend/internal/orderbook"
	"trading-system-backend/internal/ws"
)

func setupTestServer() *Server {
	book := orderbook.New()
	hub := ws.NewHub()
	return NewServer(book, hub)
}

func TestHealthEndpoint(t *testing.T) {
	srv := setupTestServer()

	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()

	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", rec.Code)
	}

	var body map[string]bool
	json.NewDecoder(rec.Body).Decode(&body)
	if !body["ok"] {
		t.Error("expected ok: true")
	}
}

func TestOrderLifecycleAPI(t *testing.T) {
	srv := setupTestServer()

	// POST an order
	body := `{"side":"sell","price":100.5,"quantity":10}`
	req := httptest.NewRequest(http.MethodPost, "/api/orders", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp map[string]interface{}
	json.NewDecoder(rec.Body).Decode(&resp)

	if resp["order"] == nil {
		t.Error("expected order in response")
	}

	// GET orderbook
	req = httptest.NewRequest(http.MethodGet, "/api/orderbook", nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("expected 200 for orderbook, got %d", rec.Code)
	}

	var snap orderbook.Snapshot
	json.NewDecoder(rec.Body).Decode(&snap)
	if len(snap.Asks) != 1 {
		t.Errorf("expected 1 ask level, got %d", len(snap.Asks))
	}
}

func TestCancelOrderAPI(t *testing.T) {
	srv := setupTestServer()

	// Create an order first
	body := `{"side":"buy","price":99,"quantity":5}`
	req := httptest.NewRequest(http.MethodPost, "/api/orders", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	var createResp map[string]interface{}
	json.NewDecoder(rec.Body).Decode(&createResp)
	orderMap := createResp["order"].(map[string]interface{})
	orderID := orderMap["id"].(string)

	// Cancel it
	req = httptest.NewRequest(http.MethodDelete, "/api/orders/"+orderID, nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for cancel, got %d: %s", rec.Code, rec.Body.String())
	}

	// Orderbook should be empty
	req = httptest.NewRequest(http.MethodGet, "/api/orderbook", nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	var snap orderbook.Snapshot
	json.NewDecoder(rec.Body).Decode(&snap)
	if len(snap.Bids) != 0 {
		t.Errorf("expected empty bids after cancel, got %d", len(snap.Bids))
	}
}

func TestCancelNonexistentOrder(t *testing.T) {
	srv := setupTestServer()

	req := httptest.NewRequest(http.MethodDelete, "/api/orders/nonexistent", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d", rec.Code)
	}
}

func TestInvalidOrderValidation(t *testing.T) {
	srv := setupTestServer()

	tests := []struct {
		name string
		body string
	}{
		{"missing side", `{"price":100,"quantity":10}`},
		{"invalid side", `{"side":"foo","price":100,"quantity":10}`},
		{"zero price", `{"side":"buy","price":0,"quantity":10}`},
		{"negative price", `{"side":"buy","price":-5,"quantity":10}`},
		{"zero quantity", `{"side":"buy","price":100,"quantity":0}`},
		{"negative quantity", `{"side":"buy","price":100,"quantity":-5}`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/orders", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)

			if rec.Code != http.StatusBadRequest {
				t.Errorf("expected 400 for '%s', got %d", tt.name, rec.Code)
			}
		})
	}
}

func TestMethodNotAllowed(t *testing.T) {
	srv := setupTestServer()

	req := httptest.NewRequest(http.MethodPost, "/api/orderbook", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("expected 405, got %d", rec.Code)
	}
}

func TestOptionsPreflight(t *testing.T) {
	srv := setupTestServer()

	req := httptest.NewRequest(http.MethodOptions, "/api/orders", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Errorf("expected 204, got %d", rec.Code)
	}

	if rec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Error("expected CORS allow-origin header")
	}
}

func TestTradesEndpoint(t *testing.T) {
	srv := setupTestServer()

	// Create matching orders to generate a trade
	srv.book.AddLimitOrder(orderbook.Sell, 100, 5)
	srv.book.AddLimitOrder(orderbook.Buy, 100, 5)

	req := httptest.NewRequest(http.MethodGet, "/api/trades", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	var resp map[string]interface{}
	json.NewDecoder(rec.Body).Decode(&resp)
	trades := resp["trades"].([]interface{})
	if len(trades) == 0 {
		t.Error("expected at least 1 trade")
	}
}
