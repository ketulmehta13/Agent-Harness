"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { useState } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api";

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // Auth and not-found errors won't fix themselves on retry.
          queries: { staleTime: 5_000, retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2 },
        },
      }),
  );
  return (
    // next-themes sets the `dark` class from localStorage/system before first paint (no flash).
    <ThemeProvider attribute="class" defaultTheme="light" /* light for everyone by default; Dark/System via toggle or Settings */ enableSystem disableTransitionOnChange>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={300}>
          {children}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
