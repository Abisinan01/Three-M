import { useEffect, useMemo, useState } from "react";
import { socketService } from "@/socket/socket";
import type { Stock } from "@shared/components/interfaces/IStockTable";

const withPrice = (stock: Stock, price?: number): Stock => {
  if (price === undefined) return stock;
  if (stock.price == null || stock.change == null) return { ...stock, price };

  const previousClose = stock.price - stock.change;
  const change = price - previousClose;
  return {
    ...stock,
    price,
    change,
    changePercent: previousClose > 0 ? (change / previousClose) * 100 : stock.changePercent,
  };
};

/** Returns the stocks with prices that follow the market while they are on screen. */
export const useLivePrices = (stocks: Stock[]): Stock[] => {
  const [prices, setPrices] = useState<Record<string, number>>({});
  const symbols = stocks.map((stock) => stock.symbol).join(",");

  useEffect(() => {
    if (!symbols) return;
    const visible = symbols.split(",");

    const handleUpdate = (raw: unknown) => {
      const { symbol, price } = raw as { symbol: string; price: number };
      if (visible.includes(symbol)) setPrices((old) => ({ ...old, [symbol]: price }));
    };

    socketService.on("stock_update", handleUpdate);
    visible.forEach((symbol) => socketService.subscribeToSymbol(symbol));

    return () => {
      socketService.off("stock_update", handleUpdate);
      visible.forEach((symbol) => socketService.unsubscribeFromSymbol(symbol));
      setPrices({});
    };
  }, [symbols]);

  return useMemo(
    () => stocks.map((stock) => withPrice(stock, prices[stock.symbol])),
    [stocks, prices],
  );
};
