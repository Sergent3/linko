/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // L'anteprima di un sito con verifica anti-bot può durare più dei 30 s predefiniti del proxy
  experimental: { proxyTimeout: 120_000 },

  async rewrites() {
    const internalApiUrl = process.env.INTERNAL_API_URL ?? 'http://localhost:3001';
    return [
      {
        source: '/api/:path*',
        destination: `${internalApiUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
