import { Trans, useLingui } from "@lingui/react/macro";
import { buttonVariants } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { Suspense } from "react";
import { Link, Navigate, NavLink, Route, Routes } from "react-router-dom";
import { PageLoading } from "../components/PageLoading";
import { WindowChrome } from "../components/WindowChrome";
import { useSpaceQueries } from "../lib/query/query";
import { DozoAdminAccount } from "./dozo-admin-account";
import { DOZO_ADMIN_NAV } from "./dozo-admin-nav";
import { AdminPanel, Loading } from "./dozo-admin-panel";
import { NotFoundPage } from "./dozo-not-found";

/**
 * The hosted deployment's admin page, at `/admin` and every address under it that has no route
 * of its own: its sections' navigation, and the section the address names. Anyone else sees the
 * page an unknown address shows.
 */
export function DozoAdminPage() {
  const { t, i18n } = useLingui();
  const me = useQuery(useSpaceQueries().me.queryOptions());
  if (me.isPending) return <PageLoading />;
  if (!me.data?.isAdmin) return <NotFoundPage />;
  const ownId = me.data.userId;
  const billingEnabled = me.data.billingEnabled;
  const sections = DOZO_ADMIN_NAV.filter((section) => billingEnabled || !section.billing);
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <WindowChrome />
      <header className="flex items-center gap-1 border-b px-4 py-3">
        <Link
          to="/app"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          aria-label={t`Back`}
        >
          <ChevronLeft />
        </Link>
        <h1 className="px-2 font-medium">
          <Trans>Admin</Trans>
        </h1>
        <nav aria-label={t`Admin`} className="flex min-w-0 flex-1 flex-wrap gap-1">
          {sections.map((section) => (
            <NavLink
              key={section.path}
              to={section.path ? `/admin/${section.path}` : "/admin"}
              end
              className={({ isActive }) =>
                buttonVariants({ variant: isActive ? "secondary" : "ghost", size: "sm" })
              }
            >
              {i18n._(section.label)}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-8 px-4 py-6">
          <Suspense fallback={<Loading />}>
            <Routes>
              <Route index element={<AdminPanel ownId={ownId} />} />
              <Route path="users/:userId" element={<DozoAdminAccount ownId={ownId} />} />
              {sections.map(({ path, page: Page }) =>
                Page && path ? <Route key={path} path={path} element={<Page />} /> : null,
              )}
              <Route path="*" element={<Navigate to="/admin" replace />} />
            </Routes>
          </Suspense>
        </div>
      </main>
    </div>
  );
}
