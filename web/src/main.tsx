import { CSPProvider } from "@base-ui/react/csp-provider";
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  RouterProvider,
} from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import "./i18n";
import { AuthProvider, Entry, SessionGate } from "./session";
import type { MailLocation } from "./mail-data";
import {
  initialHash,
  isFolder,
  mailFilters,
  messageNumber,
  parseSearch,
  stringifySearch,
} from "./navigation";
import "./theme.css";

const Mailbox = lazy(() => import("./mailbox"));
const inboxPath = "/$folder/{-$messageId}";
const home = { to: inboxPath, params: { folder: "inbox" }, search: {}, replace: true } as const;
const rootRoute = createRootRoute({
  notFoundComponent: NotFound,
  errorComponent: InboxError,
});

function NotFound() {
  const { t } = useTranslation();
  return (
    <Entry>
      <a href="#/inbox">{t("session.open")}</a>
    </Entry>
  );
}

function InboxError() {
  const { t } = useTranslation();
  return (
    <Entry>
      <h1>{t("session.openFailed")}</h1>
      <a href="/">{t("session.reload")}</a>
    </Entry>
  );
}

const mailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: inboxPath,
  validateSearch: mailFilters,
  beforeLoad: ({ params }) => {
    if (!isFolder(params.folder) || (params.messageId && !messageNumber(params.messageId)))
      throw redirect(home);
  },
  component: MailRoute,
});

const canonical = initialHash(window.location.hash);
if (canonical !== window.location.hash)
  window.history.replaceState(window.history.state, "", canonical);
const router = createRouter({
  routeTree: rootRoute.addChildren([mailRoute]),
  history: createHashHistory(),
  parseSearch,
  stringifySearch,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function resetLocation() {
  void router.navigate(home);
}
function navigate({ folder, messageId, filters }: MailLocation, replace = false) {
  void router.navigate({
    to: inboxPath,
    params: { folder, messageId: messageId?.toString() },
    search: filters ?? {},
    replace,
    resetScroll: false,
  });
}

function MailRoute() {
  const { t } = useTranslation();
  const params = mailRoute.useParams();
  const filters = mailRoute.useSearch();
  return (
    <SessionGate resetLocation={resetLocation}>
      {(actions) => (
        <Suspense
          fallback={
            <Entry>
              <p role="status">{t("session.opening")}</p>
            </Entry>
          }
        >
          <Mailbox
            folder={params.folder}
            messageId={messageNumber(params.messageId)}
            filters={filters}
            navigate={navigate}
            {...actions}
          />
        </Suspense>
      )}
    </SessionGate>
  );
}

createRoot(document.getElementById("root")!).render(
  <CSPProvider disableStyleElements>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </CSPProvider>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
    console.error("Could not register the offline page", error);
  });
}
