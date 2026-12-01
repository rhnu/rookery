import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { ArrowRight, RotateCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./api";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";

const sessionKey = ["session"] as const;
const authClient = new QueryClient();
type Session = { authenticated: boolean };
type SessionActions = { onLogout: () => void; signingOut: boolean };

function setSession(authenticated: boolean) {
  void authClient.cancelQueries({ queryKey: sessionKey });
  authClient.setQueryData<Session>(sessionKey, { authenticated });
}

function Entry({ children }: { children: ReactNode }) {
  return (
    <main className="entry-screen">
      <section className="entry-content">
        <div className="entry-brand">
          <img src="/icons/rookery.svg" width="28" height="28" alt="" />
          Rookery
        </div>
        {children}
      </section>
    </main>
  );
}

function SignIn() {
  const password = useRef<HTMLInputElement>(null);
  const login = useMutation(
    {
      mutationFn: (value: string) => request<void>("/api/login", { body: { password: value } }),
      gcTime: 0,
      networkMode: "always",
      onSuccess: () => setSession(true),
      onError: () => {
        password.current?.focus();
        password.current?.select();
      },
    },
    authClient,
  );
  return (
    <Entry>
      <h1>Sign in</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (password.current && !login.isPending) login.mutate(password.current.value);
        }}
      >
        <label htmlFor="password">Password</label>
        <Input
          ref={password}
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          autoFocus
          readOnly={login.isPending}
          aria-invalid={login.isError || undefined}
          aria-describedby={login.isError ? "login-error" : undefined}
          onChange={() => {
            if (login.isError) login.reset();
          }}
        />
        {login.error && (
          <p className="entry-error" id="login-error" role="alert">
            {login.error.message}
          </p>
        )}
        <Button type="submit" disabled={login.isPending}>
          {login.isPending ? "Signing in…" : "Sign in"}
          <ArrowRight />
        </Button>
      </form>
    </Entry>
  );
}

/** Each authenticated session owns its query cache, including any in-flight mutations. */
function PrivateSession({
  children,
  onEnd,
}: {
  children: (actions: SessionActions) => ReactNode;
  onEnd: () => void;
}) {
  const active = useRef(true);
  const end = useRef(onEnd);
  end.current = onEnd;
  const [client] = useState(() => {
    const handleError = (error: Error) => {
      if (active.current && error instanceof ApiError && error.status === 401) end.current();
    };
    return new QueryClient({
      queryCache: new QueryCache({ onError: handleError }),
      mutationCache: new MutationCache({ onError: handleError }),
      defaultOptions: {
        queries: { retry: false, staleTime: 15_000 },
        mutations: { retry: false, networkMode: "always" },
      },
    });
  });
  const logout = useMutation(
    {
      mutationFn: () => request<void>("/api/logout", { body: {} }),
      onSuccess: () => {
        if (active.current) onEnd();
      },
    },
    client,
  );
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      client.clear();
    };
  }, [client]);
  return (
    <QueryClientProvider client={client}>
      {children({ onLogout: () => logout.mutate(), signingOut: logout.isPending })}
      {logout.isError && (
        <div className="session-notice" role="alert">
          Couldn’t sign out. {logout.error.message}
          <Button variant="outline" size="sm" onClick={() => logout.reset()}>
            Dismiss
          </Button>
        </div>
      )}
    </QueryClientProvider>
  );
}

export function SessionGate({
  children,
  resetLocation,
}: {
  children: (actions: SessionActions) => ReactNode;
  resetLocation: () => void;
}) {
  const channel = useRef<BroadcastChannel | null>(null);
  const session = useQuery(
    {
      queryKey: sessionKey,
      queryFn: ({ signal }) => request<Session>("/api/session", { signal }),
      retry: false,
      networkMode: "always",
      refetchInterval: (query) => (query.state.data?.authenticated ? 60_000 : false),
    },
    authClient,
  );
  useEffect(() => {
    if (!("BroadcastChannel" in window)) return;
    const listener = new BroadcastChannel("rookery-session");
    channel.current = listener;
    listener.onmessage = (event) => {
      if (event.data === "signed-out") {
        setSession(false);
        resetLocation();
      }
    };
    return () => {
      listener.close();
      channel.current = null;
    };
  }, [resetLocation]);
  if (!session.data) {
    return (
      <Entry>
        <h1>Open inbox</h1>
        {session.isError ? (
          <>
            <p className="entry-error" role="alert">
              {session.error.message}
            </p>
            <Button variant="outline" onClick={() => void session.refetch()}>
              <RotateCw />
              Try again
            </Button>
          </>
        ) : (
          <p role="status">Checking session…</p>
        )}
      </Entry>
    );
  }
  if (!session.data.authenticated) return <SignIn />;
  return (
    <PrivateSession
      onEnd={() => {
        setSession(false);
        resetLocation();
        channel.current?.postMessage("signed-out");
      }}
    >
      {children}
    </PrivateSession>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={authClient}>{children}</QueryClientProvider>;
}
