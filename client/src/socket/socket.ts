import { socket } from "./index";

type Listener = (...args: unknown[]) => void;

/** Live price subscriptions on the shared socket. */
class SocketService {
  /** How many components use each subscription, so that one leaving does not stop the others. */
  private subscriptions = new Map<string, { event: string; payload: unknown; users: number }>();

  constructor() {
    // The server forgets its subscribers when the connection drops.
    socket.on("connect", () => {
      for (const { event, payload } of this.subscriptions.values()) {
        socket.emit(event, payload);
      }
    });
  }

  subscribeToSymbol(symbol: string) {
    this.subscribe("subscribe", symbol);
  }

  unsubscribeFromSymbol(symbol: string) {
    this.unsubscribe("subscribe", symbol);
  }

  subscribeToCandle(symbol: string, timeframe: string) {
    this.subscribe("subscribe-candle", { symbol, timeframe });
  }

  unsubscribeFromCandle(symbol: string, timeframe: string) {
    this.unsubscribe("subscribe-candle", { symbol, timeframe });
  }

  on(event: string, callback: Listener) {
    socket.on(event, callback);
  }

  off(event: string, callback: Listener) {
    socket.off(event, callback);
  }

  private subscribe(event: string, payload: unknown) {
    const key = event + JSON.stringify(payload);
    const current = this.subscriptions.get(key);
    if (current) {
      current.users++;
      return;
    }
    this.subscriptions.set(key, { event, payload, users: 1 });
    if (socket.connected) socket.emit(event, payload);
  }

  private unsubscribe(event: string, payload: unknown) {
    const key = event + JSON.stringify(payload);
    const current = this.subscriptions.get(key);
    if (!current || --current.users > 0) return;
    this.subscriptions.delete(key);
    if (socket.connected) socket.emit(`un${event}`, payload);
  }
}

export const socketService = new SocketService();
