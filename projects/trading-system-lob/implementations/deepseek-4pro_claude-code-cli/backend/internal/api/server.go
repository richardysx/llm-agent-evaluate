package api

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"

	"trading-system-backend/internal/orderbook"
	"trading-system-backend/internal/ws"
)

// Server holds the HTTP server dependencies.
type Server struct {
	mux  *http.ServeMux
	book *orderbook.Book
	hub  *ws.Hub
}

// NewServer creates a new API server.
func NewServer(book *orderbook.Book, hub *ws.Hub) *Server {
	s := &Server{
		mux:  http.NewServeMux(),
		book: book,
		hub:  hub,
	}
	s.routes()
	return s
}

func (s *Server) routes() {
	s.mux.HandleFunc("/health", s.handleHealth)
	s.mux.HandleFunc("/api/orderbook", s.handleOrderBook)
	s.mux.HandleFunc("/api/trades", s.handleTrades)
	s.mux.HandleFunc("/api/orders", s.handleOrders)
	s.mux.HandleFunc("/api/orders/", s.handleOrderByID)
	s.mux.HandleFunc("/ws", s.hub.ServeWS)
}

// ServeHTTP implements http.Handler.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	s.mux.ServeHTTP(w, r)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleOrderBook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	snapshot := s.book.Snapshot()
	writeJSON(w, http.StatusOK, snapshot)
}

func (s *Server) handleTrades(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	snapshot := s.book.Snapshot()
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"trades": snapshot.Trades,
	})
}

func (s *Server) handleOrders(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		Side     string  `json:"side"`
		Price    float64 `json:"price"`
		Quantity float64 `json:"quantity"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.Side != "buy" && req.Side != "sell" {
		writeError(w, http.StatusBadRequest, "side must be 'buy' or 'sell'")
		return
	}
	if req.Price <= 0 {
		writeError(w, http.StatusBadRequest, "price must be positive")
		return
	}
	if req.Quantity <= 0 {
		writeError(w, http.StatusBadRequest, "quantity must be positive")
		return
	}

	side := orderbook.Buy
	if req.Side == "sell" {
		side = orderbook.Sell
	}

	order, trades, events := s.book.AddLimitOrder(side, req.Price, req.Quantity)
	if order == nil {
		writeError(w, http.StatusInternalServerError, "failed to create order")
		return
	}

	// Broadcast all events
	for _, event := range events {
		s.hub.SendJSON(event)
	}

	// Broadcast updated snapshot
	snapshot := s.book.Snapshot()
	s.hub.SendJSON(orderbook.Event{
		Type:      orderbook.EventOrderSnapshot,
		Timestamp: order.CreatedAt,
		Payload:   snapshot,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"order":    order,
		"trades":   trades,
		"snapshot": snapshot,
	})
}

func (s *Server) handleOrderByID(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	id := strings.TrimPrefix(r.URL.Path, "/api/orders/")
	if id == "" {
		writeError(w, http.StatusBadRequest, "order id is required")
		return
	}

	order, events := s.book.CancelOrder(id)
	if order == nil {
		writeError(w, http.StatusNotFound, "order not found or already final")
		return
	}

	for _, event := range events {
		s.hub.SendJSON(event)
	}

	snapshot := s.book.Snapshot()
	s.hub.SendJSON(orderbook.Event{
		Type:      orderbook.EventOrderSnapshot,
		Timestamp: order.CreatedAt,
		Payload:   snapshot,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"order":    order,
		"snapshot": snapshot,
	})
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("api: write json error: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
