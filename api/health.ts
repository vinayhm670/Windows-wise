interface SimpleReq {
  headers?: Record<string, string | string[] | undefined>;
}

interface SimpleRes {
  status: (code: number) => SimpleRes;
  json: (body: unknown) => void;
}

export default function handler(_req: SimpleReq, res: SimpleRes) {
  res.status(200).json({
    ok: true,
    runtime: 'vercel-serverless',
    timestamp: Date.now(),
  });
}
