import React, { ReactNode } from "react";
import { useRouter } from "next/router";
import { GoogleAnalytics } from "elements/GoogleAnalytics";

type LayoutProps = {
  children: ReactNode;
};

export function DashboardLayout({ children }: LayoutProps) {
  const { pathname } = useRouter();
  return (
    <>
      {/* Google Analytics reports each page view's full URL, and the claim
          page's URL carries the agent's claim attempt token. */}
      {pathname !== "/agents/claim" && <GoogleAnalytics />}
      <div className="scrollbar flex h-screen flex-col overflow-y-auto">
        {children}
      </div>
    </>
  );
}
