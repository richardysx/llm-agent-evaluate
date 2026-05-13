package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"trading-system-backend/internal/orderbook"
	"trading-system-backend/internal/ws"
)

type Server struct {
	mux  *http.ServeMux
	book *orderbook.Book
	hub  *ws.Hub
}

type orderRequest struct {
	Side     string  `json:"side"`
	Price    float64 `json:"price"`
	Quantity float64 `json:"quantity"`
}

type orderResponse struct {
	Order    *orderbook.Order   `json:"order"`
	Trades   []orderbook.Trade  `json:"trades"`
	Snapshot orderbook.Snapshot `json:"snapshot"`
}

func NewServer(book *orderbook.Book, hub *ws.Hub) *Server {
	s := &Server{
		mux:  http.NewServeMux(),
		book: book,
		hub:  hub,
	}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s
}

func (s *Server) Run(addr string) error {
	return http.ListenAndServe(addr, s.Handler())
}

func (s *Server) routes() {
	s.mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		s.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	s.mux.HandleFunc("/api/orderbook", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			s.methodNotAllowed(w)
			return
		}
		s.writeJSON(w, http.StatusOK, s.book.Snapshot())
	})
	s.mux.HandleFunc("/api/trades", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			s.methodNotAllowed(w)
			return
		}
		s.writeJSON(w, http.StatusOK, s.book.Snapshot().Trades)
	})
	s.mux.HandleFunc("/api/orders", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPost:
			s.createOrder(w, r)
		default:
			s.methodNotAllowed(w)
		}
	})
	s.mux.HandleFunc("/api/orders/", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodDelete:
			s.cancelOrder(w, r)
		default:
			s.methodNotAllowed(w)
		}
	})
	s.mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		conn, err := s.hub.ServeWS(w, r)
		if err != nil {
			return
		}
		_ = conn.WriteJSON(orderbook.Event{
			Type:      "orderbook_snapshot",
			Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
			Payload:   s.book.Snapshot(),
		})
		go func() {
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					s.hub.Unregister(conn)
					return
				}
			}
		}()
	})
}

func (s *Server) createOrder(w http.ResponseWriter, r *http.Request) {
	defer r.Body.Close()
	var req orderRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		s.writeError(w, http.StatusBadRequest, errors.New("invalid request"))
		return
	}
	order, trades, events, err := s.book.AddLimitOrder(orderbook.Side(req.Side), req.Price, req.Quantity)
	if err != nil {
		s.writeError(w, http.StatusBadRequest, err)
		return
	}
	s.broadcast(events)
	s.writeJSON(w, http.StatusOK, orderResponse{
		Order:    order,
		Trades:   trades,
		Snapshot: s.book.Snapshot(),
	})
}

func (s *Server) cancelOrder(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Path[len("/api/orders/"):]
	if id == "" {
		s.writeError(w, http.StatusBadRequest, errors.New("missing order id"))
		return
	}
	order, err := s.book.CancelOrder(id)
	if err != nil {
		s.writeError(w, http.StatusNotFound, err)
		return
	}
	s.hub.SendJSON(orderbook.Event{
		Type:      "order_cancelled",
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		Payload:   order,
	})
	s.hub.SendJSON(orderbook.Event{
		Type:      "orderbook_snapshot",
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		Payload:   s.book.Snapshot(),
	})
	s.writeJSON(w, http.StatusOK, map[string]any{"order": order})
}

func (s *Server) broadcast(events []orderbook.Event) {
	for _, event := range events {
		s.hub.SendJSON(event)
	}
	s.hub.SendJSON(orderbook.Event{
		Type:      "orderbook_snapshot",
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		Payload:   s.book.Snapshot(),
	})
}

func (s *Server) writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
	w.Header().Set("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (s *Server) writeError(w http.ResponseWriter, status int, err error) {
	s.writeJSON(w, status, map[string]any{"error": err.Error()})
}

func (s *Server) methodNotAllowed(w http.ResponseWriter) {
	s.writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
	w.Header().Set("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.mux.ServeHTTP(w, r)
}
