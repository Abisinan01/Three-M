import type { QueryClient } from "@tanstack/react-query";

const ACCOUNT_QUERIES = [
  "user-wallet-data",
  "profile", // holds the balance shown in the header
  "portfolio",
  "pendingOrders",
  "user-orders",
  "recent-trades",
  "user-dashboard",
];

/** Reloads everything that shows the balance, holdings or orders. */
export const refreshAccount = (queryClient: QueryClient) => {
  for (const key of ACCOUNT_QUERIES) {
    queryClient.invalidateQueries({ queryKey: [key] });
  }
};
