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
import { useTranslation } from "react-i18next";
import { ApiError, request } from "./api";
import { LanguageSelect } from "./components/language-select";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { requestError } from "./request-error";

const sessionKey = ["session"] as const;
const authClient = new QueryClient();
type Session = { authenticated: boolean };
type SessionActions = { onLogout: () => void; signingOut: boolean };

function setSession(authenticated: boolean) {
  void authClient.cancelQueries({ queryKey: sessionKey });
  authClient.setQueryData<Session>(sessionKey, { authenticated });
}

export function Entry({ children }: { children: ReactNode }) {
  return (
    <main className="entry-screen">
      <section className="entry-content">
        <header className="entry-toolbar">
          <div className="entry-brand">
            <img src="/icons/rookery.svg" width="29" height="29" alt="" />
            Rookery
          </div>
          <LanguageSelect />
        </header>
        <div className="entry-panel">{children}</div>
      </section>
    </main>
  );
}

function SignIn() {
  const { t } = useTranslation();
  const password = useRef<HTMLInputElement>(null);
  const [missingPassword, setMissingPassword] = useState(false);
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
  const error = missingPassword
    ? t("session.requiredPassword")
    : login.error && requestError(t, login.error);
  return (
    <Entry>
      <h1>{t("session.signIn")}</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (password.current && !login.isPending) login.mutate(password.current.value);
        }}
      >
        <label htmlFor="password">{t("session.password")}</label>
        <Input
          ref={password}
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          autoFocus
          readOnly={login.isPending}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? "login-error" : undefined}
          onInvalid={(event) => {
            event.preventDefault();
            setMissingPassword(true);
            password.current?.focus();
          }}
          onChange={() => {
            setMissingPassword(false);
            if (login.isError) login.reset();
          }}
        />
        {error && (
          <p className="entry-error" id="login-error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={login.isPending}>
          {login.isPending ? t("session.signingIn") : t("session.signIn")}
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
  const { t } = useTranslation();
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
          <p>
            {t("session.logoutFailed")} {requestError(t, logout.error)}
          </p>
          <Button variant="outline" size="sm" onClick={() => logout.reset()}>
            {t("common.dismiss")}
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
  const { t } = useTranslation();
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
        <h1>{t("session.open")}</h1>
        {session.isError ? (
          <>
            <p className="entry-error" role="alert">
              {requestError(t, session.error)}
            </p>
            <Button variant="outline" onClick={() => void session.refetch()}>
              <RotateCw />
              {t("common.retry")}
            </Button>
          </>
        ) : (
          <p role="status">{t("session.checking")}</p>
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
