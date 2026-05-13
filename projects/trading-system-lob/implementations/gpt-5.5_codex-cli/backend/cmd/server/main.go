package main

import (
	"log"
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

	ob := orderbook.New()
	hub := ws.NewHub()
	go hub.Run()

	server := api.NewServer(ob, hub)

	log.Printf("trading_system backend listening on :%s", port)
	if err := server.Run(":" + port); err != nil {
		log.Fatal(err)
	}
}
