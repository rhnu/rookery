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
import { AuthProvider, SessionGate } from "./session";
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
  notFoundComponent: () => (
    <main className="entry-screen">
      <a href="#/inbox">Open inbox</a>
    </main>
  ),
  errorComponent: () => (
    <main className="entry-screen">
      <section className="entry-content">
        <h1>Couldn’t open inbox</h1>
        <a href="/">Reload Rookery</a>
      </section>
    </main>
  ),
});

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
  const params = mailRoute.useParams();
  const filters = mailRoute.useSearch();
  return (
    <SessionGate resetLocation={resetLocation}>
      {(actions) => (
        <Suspense
          fallback={
            <main className="entry-screen" role="status">
              Opening inbox…
            </main>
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
