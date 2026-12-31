import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { getApiBearerToken } from "./auth";
import "../theme.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
});

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  let url: URL;
  try {
    url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  } catch {
    return nativeFetch(input, init);
  }

  if (url.origin !== window.location.origin || !url.pathname.startsWith("/app-api/")) {
    return nativeFetch(input, init);
  }

  const token = await getApiBearerToken();
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  if (token) headers.set("Authorization", "Bearer " + token);
  return nativeFetch(input, { ...init, headers });
};

class AppErrorBoundary extends React.Component<{children: React.ReactNode},{error: Error | null}> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("Capital Rider render failure:", error, info.componentStack);
  }
  render() {
    if (this.state.error) {
      return <main style={{minHeight:"100vh",padding:"24px",fontFamily:"system-ui,sans-serif",color:"#172033",background:"#fff"}}>
        <h1 style={{fontSize:"22px",fontWeight:700}}>Capital Rider could not load</h1>
        <p style={{marginTop:"12px"}}>A screen error occurred. Please refresh the page. If it continues, share this error with support:</p>
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",marginTop:"12px",padding:"12px",background:"#f1f5f9",borderRadius:"8px"}}>{this.state.error.message}</pre>
      </main>;
    }
    return this.props.children;
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Root element #root was not found.");

createRoot(rootElement).render(
  <QueryClientProvider client={queryClient}>
    <AppErrorBoundary>
      <React.StrictMode>
        <App />
      </React.StrictMode>
    </AppErrorBoundary>
  </QueryClientProvider>,
);
