import { metadataCorsOptionsRequestHandler, protectedResourceHandler } from 'mcp-handler';

// RFC 9728 metadata naming Supabase Auth as the authorization server for /mcp.
export function metadataGet(request: Request) {
  const supabase = process.env.SUPABASE_URL;
  if (!supabase) return Response.json({ error: 'not configured' }, { status: 503 });
  const origin = new URL(process.env.APP_ORIGIN || request.url).origin;
  return protectedResourceHandler({ authServerUrls: [`${new URL(supabase).origin}/auth/v1`], resourceUrl: `${origin}/mcp` })(request);
}

export const metadataOptions = metadataCorsOptionsRequestHandler();
