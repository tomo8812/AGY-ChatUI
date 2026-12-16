/** Minimal metadata returned by the authenticated, read-only library. */
export type ArtifactLibraryScope = 'all' | 'chat' | 'project';
export type ArtifactLibraryKind = 'all' | 'image';
export const ARTIFACT_LIBRARY_IMAGE_MAX_BYTES = 1024 * 1024;
export const ARTIFACT_LIBRARY_IMAGE_MAX_PIXELS = 4_000_000;
export const ARTIFACT_LIBRARY_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export interface ArtifactLibraryFile {
  id: string;
  filename: string;
  mimeType: string;
  previewKind: string;
  sizeBytes: number;
  scopeKind: Exclude<ArtifactLibraryScope, 'all'>;
  updatedAt: number;
  imagePreviewRevision?: number;
}

export interface ArtifactLibraryResponse {
  files: ArtifactLibraryFile[];
  nextCursor: string | null;
}
