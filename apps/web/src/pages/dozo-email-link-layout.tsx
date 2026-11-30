// The frame every emailed-link screen shares, and its onward link.
import { buttonVariants } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { getActiveUiLocale } from "../lib/locale/i18n";
import type { UiLocale } from "../lib/locale/ui-locale";
import { AuthFrame } from "./auth/Auth";
import { AuthLocaleSelect } from "./dozo-auth-locale";

export function LinkResult({
  title,
  address = null,
  detail = null,
  onSubmit = (event) => event.preventDefault(),
  children,
}: {
  title: ReactNode;
  address?: string | null;
  detail?: string | null;
  onSubmit?: (event: React.FormEvent) => void;
  children: ReactNode;
}) {
  const [locale, setLocale] = useState<UiLocale>(getActiveUiLocale);
  return (
    <>
      <AuthFrame title={title} onSubmit={onSubmit}>
        {address ? (
          <p data-dozo-auth-address className="w-full text-center text-muted-foreground">
            {address}
          </p>
        ) : null}
        {detail ? (
          <p className="mb-6 w-full text-center text-body text-muted-foreground">{detail}</p>
        ) : null}
        {children}
      </AuthFrame>
      <AuthLocaleSelect locale={locale} onChange={setLocale} />
    </>
  );
}

export function OnwardLink({
  to,
  state,
  primary = false,
  children,
}: {
  to: string;
  state?: { email: string };
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      state={state}
      data-dozo-onward={primary || undefined}
      className={primary ? buttonVariants({ size: "lg", className: "px-10" }) : "font-medium"}
    >
      {children}
    </Link>
  );
}
