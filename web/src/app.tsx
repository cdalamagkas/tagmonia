import { useEffect, useState } from "preact/hooks";
import type { ActivityStatus, AuthState } from "../../shared/types.ts";
import { api, setUnauthorizedHandler } from "./api.ts";
import { AuthPage } from "./pages/AuthPage.tsx";
import { LibraryPage } from "./pages/LibraryPage.tsx";
import { ReleasePage } from "./pages/ReleasePage.tsx";
import { libraryHref, navigate, onLinkClick, useRoute } from "./router.ts";
import { MbCallbackPage } from "./pages/MbCallbackPage.tsx";
import { SettingsPage } from "./pages/settings/SettingsLayout.tsx";
import { ActivityPage } from "./pages/ActivityPage.tsx";
import { hasNewFailure, onFailuresSeen, seenFailure } from "./activity.ts";

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const route = useRoute();

  const refresh = () => api.session().then((s) => (setAuth(s), setError(null)), (e: Error) => setError(e.message));

  useEffect(() => {
    setUnauthorizedHandler(refresh);
    refresh();
  }, []);

  const logout = async () => {
    await api.logout().catch(() => {});
    navigate("/");
    refresh();
  };

  let body;
  if (error && !auth) {
    body = (
      <main class="tm-narrow">
        <p class="tm-error">Cannot reach the server: {error}</p>
      </main>
    );
  } else if (!auth) {
    body = (
      <main class="tm-narrow">
        <p class="tm-muted">Loading…</p>
      </main>
    );
  } else if (auth.setupRequired) body = <AuthPage mode="setup" onDone={setAuth} />;
  else if (!auth.user) {
    body = <AuthPage mode="login" sso={auth.sso} proxyRefused={auth.proxyRefused} onDone={setAuth} />;
  } else if (route.page === "library") body = <LibraryPage />;
  else if (route.page === "release") body = <ReleasePage id={route.id} />;
  else if (route.page === "settings") body = <SettingsPage section={route.section} />;
  else if (route.page === "activity") body = <ActivityPage />;
  else if (route.page === "mbCallback") body = <MbCallbackPage submission={route.submission} />;
  else {body = (
      <main>
        <p>
          Page not found. <a href="/" onClick={onLinkClick}>Back to the library</a>
        </p>
      </main>
    );}

  return (
    <>
      <header class="tm-header">
        <a href={libraryHref()} onClick={onLinkClick} class="tm-home">
          <img src="/tagmonia-logo-horizontal-white.svg" alt="Tagmonia" />
        </a>
        {auth?.user && (
          <nav class="tm-nav">
            <ActivityLink current={route.page === "activity"} />
            <a
              href="/settings"
              onClick={onLinkClick}
              class="tm-nav-link"
              aria-current={route.page === "settings" ? "page" : undefined}
            >
              Settings
            </a>
            <span>{auth.user.username}</span>
            {/* Signed in by the proxy (D70): signing out happens there; here it would sign straight back in. */}
            {auth.user.signedInBy !== "proxy" && (
              <button type="button" class="tm-button tm-on-navy" onClick={logout}>Sign out</button>
            )}
          </nav>
        )}
      </header>
      {body}
    </>
  );
}

/**
 * Activity in the nav (D91): how many jobs are running or queued, and a dot when a job failed since the user last
 * looked at the failures. Polled while signed in: often while work goes on, rarely otherwise.
 */
function ActivityLink({ current }: { current: boolean }) {
  const [status, setStatus] = useState<ActivityStatus | null>(null);
  const [seen, setSeen] = useState(seenFailure);
  const [tick, setTick] = useState(0);

  useEffect(() => onFailuresSeen(() => setSeen(seenFailure())), []);
  useEffect(() => {
    let stop = false;
    api.activityStatus().then((s) => !stop && setStatus(s), () => {});
    return () => {
      stop = true;
    };
  }, [tick]);
  useEffect(() => {
    const busy = !!status && status.running + status.queued > 0;
    const t = setTimeout(() => setTick((n) => n + 1), busy ? 5000 : 30_000);
    return () => clearTimeout(t);
  }, [status]);

  const live = status ? status.running + status.queued : 0;
  const failed = hasNewFailure(status, seen);
  return (
    <a href="/activity" onClick={onLinkClick} class="tm-nav-link" aria-current={current ? "page" : undefined}>
      Activity
      {live > 0 && (
        <span class="tm-nav-count">
          {live}
          <span class="tm-sr">&nbsp;jobs running or queued</span>
        </span>
      )}
      {failed && (
        <span class="tm-nav-dot" title="A job failed">
          <span class="tm-sr">a job failed</span>
        </span>
      )}
    </a>
  );
}
