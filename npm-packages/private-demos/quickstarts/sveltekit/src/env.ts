import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	// `npx convex dev` writes this to .env.local.
	PUBLIC_CONVEX_URL: { public: true, static: true }
});
