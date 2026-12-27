import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import { verifyZeitSafeToken } from '../../lib/mcp/auth.ts';
import { instructions, registerZeitSafeTools } from '../../lib/mcp/tools.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createMcpHandler((server) => registerZeitSafeTools(server), {
  serverInfo: { name: 'zeitsafe', version: '0.1.0' },
  instructions,
});

// Resource URL from APP_ORIGIN, not request headers, so the challenge can't be pointed elsewhere.
async function authed(request: Request) {
  const origin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : undefined;
  return withMcpAuth(handler, verifyZeitSafeToken, {
    required: true, resourceUrl: origin, resourceMetadataPath: '/.well-known/oauth-protected-resource/mcp',
  })(request);
}

export { authed as DELETE, authed as GET, authed as POST };
