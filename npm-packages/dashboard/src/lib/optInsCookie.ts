import type { OptInToAccept } from "generatedApi";

// Carries the opt-ins across the redirect to /accept, so /accept doesn't fetch
// `member_data` again. The `__Host-` prefix stops other subdomains from
// setting it; browsers only accept it with `Secure`, so local HTTP
// development uses the unprefixed name.
export function optInsCookieName(): string {
  return process.env.NODE_ENV === "production"
    ? "__Host-optins-to-accept"
    : "optins-to-accept";
}

export function createOptInsCookie(optInsToAccept: OptInToAccept[]): string {
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  return `${optInsCookieName()}=${encodeURIComponent(JSON.stringify(optInsToAccept))}; Path=/; HttpOnly;${secure} SameSite=Lax; Max-Age=60`;
}

export function deleteOptInsCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  return `${optInsCookieName()}=deleted; Path=/; HttpOnly;${secure} SameSite=Lax; Max-Age=-1`;
}
