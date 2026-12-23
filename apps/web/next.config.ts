import type { NextConfig } from "next";
// A Vercel build without a public API URL is the browser-only portfolio demo (src/demo).
// Docker and local builds keep talking to the FastAPI backend unless this is set explicitly.
const demoMode =
  process.env.NEXT_PUBLIC_DEMO_MODE ??
  (process.env.VERCEL && !process.env.NEXT_PUBLIC_API_URL ? "1" : "0");
const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const apiOrigin = demoMode === "1" || !/^https?:/.test(api) ? "" : ` ${new URL(api).origin}`;
const dev = process.env.NODE_ENV === "development";
const policy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${apiOrigin}${dev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
const config: NextConfig = {
  output: "standalone",
  env: { NEXT_PUBLIC_DEMO_MODE: demoMode },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: policy },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};
export default config;
