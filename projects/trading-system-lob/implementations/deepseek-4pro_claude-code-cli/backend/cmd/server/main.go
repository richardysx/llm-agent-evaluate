package main

import (
	"log"
	"net/http"
	"os"

	"trading-system-backend/internal/api"
	"trading-system-backend/internal/orderbook"
	"trading-system-backend/internal/ws"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	book := orderbook.New()
	hub := ws.NewHub()
	server := api.NewServer(book, hub)

	log.Printf("trading system backend starting on :%s", port)
	if err := http.ListenAndServe(":"+port, server); err != nil {
		log.Fatalf("server error: %v", err)
	}
}
