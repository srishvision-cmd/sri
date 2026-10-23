import { QueryClient } from "@tanstack/react-query";

// Exported so lib/session can wipe it at session boundaries — cached data outlives logout.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Reuse recently loaded data when navigating between pages instead of refetching every mount.
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});
