/** @type {import('next').NextConfig} */
const nextConfig = {
  // Product photos come from the API's /uploads, S3/MinIO, or anywhere an admin pasted a link.
  images: { unoptimized: true },
  poweredByHeader: false,
};
export default nextConfig;
