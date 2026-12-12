interface SimpleReq {
  headers?: Record<string, string | string[] | undefined>;
}

interface SimpleRes {
  status: (code: number) => SimpleRes;
  json: (body: unknown) => void;
}

export default function handler(req: SimpleReq, res: SimpleRes) {
  const hostHeader = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = req.headers?.['x-forwarded-proto'];
  const proto = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader) ?? 'https';
  const origin = host ? `${proto}://${host}` : '';

  res.status(200).json({
    ok: true,
    serverless: true,
    port: 443,
    lanUrls: origin ? [origin] : [],
    localUrl: origin || 'https://vercel.app',
  });
}
