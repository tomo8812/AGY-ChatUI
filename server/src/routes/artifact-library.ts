import { constants, promises as fs } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ARTIFACT_LIBRARY_IMAGE_MAX_BYTES, ARTIFACT_LIBRARY_IMAGE_MAX_PIXELS,
  type ArtifactLibraryKind, type ArtifactLibraryResponse, type ArtifactLibraryScope,
} from '../../../shared/artifact-library.js';
import { readImageDimensions } from '../artifacts/adapters/image-target.js';
import { authenticateRequest } from '../auth/session.js';
import { requireAuth, type RouteDeps } from './auth-routes.js';

const PAGE_SIZE = 30;
const MAX_SEARCH_BYTES = 256;
const MAX_CURSOR_CHARS = 512;
const querySchema = z.object({
  search: z.string().max(MAX_SEARCH_BYTES).default(''),
  scope: z.enum(['all', 'chat', 'project']).default('all'),
  kind: z.enum(['all', 'image']).default('all'),
  cursor: z.string().min(1).max(MAX_CURSOR_CHARS).optional(),
}).strict();
const tupleSchema = z.tuple([z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), z.string().min(1).max(128)]);

type Cursor = { updatedAt: number; id: string };
type Query = { userId: string; scope: ArtifactLibraryScope; kind: ArtifactLibraryKind; search: string };

function sign(secret: string, query: Query, payload: string): Buffer {
  // Preserve prior ordinary-list cursors. A gallery cursor never crosses
  // into that list (or into another search, scope, or user).
  return createHmac('sha256', secret)
    .update(JSON.stringify([query.kind === 'image' ? 'artifact-library/image/v1' : 'artifact-library/v1',
      query.userId, query.scope, query.search, payload]))
    .digest();
}

function encodeCursor(secret: string, query: Query, row: Cursor) {
  const payload = Buffer.from(JSON.stringify([row.updatedAt, row.id])).toString('base64url');
  return payload + '.' + sign(secret, query, payload).toString('base64url');
}

function decodeCursor(secret: string, query: Query, cursor: string): Cursor | null {
  const parsed = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(cursor);
  if (!parsed) return null;
  const [, payload, encodedSignature] = parsed;
  const signature = Buffer.from(encodedSignature, 'base64url');
  const expected = sign(secret, query, payload);
  if (signature.length !== expected.length || signature.toString('base64url') !== encodedSignature ||
    !timingSafeEqual(signature, expected)) return null;
  try {
    const pair = tupleSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    return pair.success ? { updatedAt: pair.data[0], id: pair.data[1] } : null;
  } catch {
    return null;
  }
}

// Bound actual disk reads independently of the database metadata. The
// content-addressed snapshot must match its recorded hash before it is served.
async function readLibraryImage(path: string, length: number, blobSha: string): Promise<Buffer | null> {
  if (!Number.isSafeInteger(length) || length < 1 || length > ARTIFACT_LIBRARY_IMAGE_MAX_BYTES) return null;
  const file = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== length) return null;
    const bytes = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await file.read(bytes, offset, length - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    return createHash('sha256').update(bytes).digest('hex') === blobSha ? bytes : null;
  } finally {
    await file.close();
  }
}

function isBoundedStaticRaster(bytes: Buffer, mime: string) {
  const image = readImageDimensions(bytes);
  if (!image || image.widthPx * image.heightPx > ARTIFACT_LIBRARY_IMAGE_MAX_PIXELS) return false;
  if (mime === 'image/jpeg') return image.imageType === 'jpg';
  if (mime === 'image/webp') {
    // Animated VP8X and malformed containers must not auto-play in the grid.
    if (image.imageType !== 'webp') return false;
    return bytes.toString('ascii', 12, 16) !== 'VP8X' || (bytes.length > 20 && (bytes[20] & 0x02) === 0);
  }
  if (mime !== 'image/png' || image.imageType !== 'png') return false;
  // An APNG must carry its animation control chunk before IDAT.
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    if (size > bytes.length - offset - 12) return false;
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    if (kind === 'acTL') return false;
    if (kind === 'IDAT') return true;
    offset += 12 + size;
  }
  return false;
}

export function registerArtifactLibraryRoute(app: FastifyInstance, { config, db, artifactService }: RouteDeps) {
  app.get('/api/files/:artifactId/library-image/:revision', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie');
    reply.header('X-Content-Type-Options', 'nosniff');
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { artifactId, revision } = req.params as { artifactId: string; revision: string };
    const requestedRevision = Number(revision);
    const missing = () => reply.code(404).send({ error: 'IMAGE_PREVIEW_UNAVAILABLE' });
    if (!/^[1-9][0-9]{0,14}$/.test(revision) || !Number.isSafeInteger(requestedRevision)) return missing();
    const owner = session.user.id;
    const image = db.getArtifactLibraryImage(owner, artifactId, requestedRevision);
    if (!image) return missing();
    try {
      const bytes = await readLibraryImage(artifactService.blobManager.getBlobPath(owner, image.blobSha),
        image.sizeBytes, image.blobSha);
      if (!bytes || !isBoundedStaticRaster(bytes, image.mime)) return missing();
      // While the snapshot read was running, the login or visibility could change.
      const live = db.getArtifactLibraryImage(owner, artifactId, requestedRevision);
      if (!live || authenticateRequest(req, db)?.user.id !== owner || live.blobSha !== image.blobSha ||
          live.mime !== image.mime) return missing();
      return reply.type(image.mime).send(bytes);
    } catch {
      return missing();
    }
  });

  app.get('/api/files', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Vary', 'Cookie');
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const input = querySchema.safeParse(req.query ?? {});
    if (!input.success || Buffer.byteLength(input.data.search, 'utf8') > MAX_SEARCH_BYTES) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '名前検索は256バイトまでです。範囲・ページ指定も確認してください。' });
    }
    const query: Query = { userId: session.user.id, scope: input.data.scope, kind: input.data.kind, search: input.data.search.trim() };
    const before = input.data.cursor ? decodeCursor(config.sessionSecret, query, input.data.cursor) : null;
    if (input.data.cursor && !before) {
      return reply.code(400).send({ error: 'INVALID_CURSOR', message: 'ページ指定が無効です。検索結果の先頭から開き直してください。' });
    }
    const rows = db.listArtifactLibrary({ ...query, before, limit: PAGE_SIZE + 1 });
    const files = rows.slice(0, PAGE_SIZE);
    const last = files.at(-1);
    return {
      files,
      nextCursor: last && rows.length > PAGE_SIZE ? encodeCursor(config.sessionSecret, query, last) : null,
    } satisfies ArtifactLibraryResponse;
  });
}
