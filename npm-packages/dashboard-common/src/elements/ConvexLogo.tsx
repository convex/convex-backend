"use client";

import Image from "next/image";

type LogoProps = {
  width?: number;
  height?: number;
  /** Preload the logo when it's the page's largest element. */
  preload?: boolean;
};

export function ConvexLogo({ width, height, preload }: LogoProps) {
  const size = { height: height ?? 76, width: width ?? 228 };
  return (
    <>
      <Image
        src="/convex-light.svg"
        alt="Convex Logo"
        className="dark:hidden"
        preload={preload}
        {...size}
      />
      <Image
        src="/convex-dark.svg"
        alt="Convex Logo"
        className="hidden dark:inline"
        preload={preload}
        {...size}
      />
    </>
  );
}
