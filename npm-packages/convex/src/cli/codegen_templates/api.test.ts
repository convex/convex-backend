import { format } from "prettier";
import { expect, test } from "vitest";
import { apiCodegen } from "./api.js";

test.each([false, true])(
  "generates valid imports for digit-leading module paths (useTypeScript: %s)",
  async (useTypeScript) => {
    const { DTS, TS } = apiCodegen(
      ["2fa.ts", "_2fa.ts", "auth/2fa.ts", "12/auth.ts"],
      { useTypeScript },
    );
    const source = await format((useTypeScript ? TS : DTS)!, {
      parser: "typescript",
    });

    expect(source).toContain('import type * as $2fa from "../2fa.js"');
    expect(source).toContain('import type * as _2fa from "../_2fa.js"');
    expect(source).toContain('import type * as auth_2fa from "../auth/2fa.js"');
    expect(source).toContain('import type * as $12_auth from "../12/auth.js"');
    expect(source).toContain('"2fa": typeof $2fa');
  },
);
