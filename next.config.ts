import type { NextConfig } from 'next'
import { securityHeaderRules } from './lib/config/security-headers'

const nextConfig: NextConfig = {
  experimental: {
    serverActions: {
      // Allow up to 6 MB for multipart/form-data overhead so the upload service
      // can enforce the 5 MB business limit cleanly without a framework crash.
      bodySizeLimit: '6mb',
    },
  },
  // P5-05: no framework fingerprint; baseline security headers on every route.
  poweredByHeader: false,
  async headers() {
    return securityHeaderRules()
  },
}

export default nextConfig
